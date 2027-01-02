import { spawn } from "node:child_process";
import { startTree, type ProgramTree } from "../program-tree.ts";
import { programs } from "../program.ts";
import type { SessionClock } from "../timeline.ts";
import { setupVariable, SetupTree } from "./tree.ts";

type Tree = Pick<SetupTree, "leaderEnded" | "pids" | "signal" | "written"> & { release?(): void };

/**
 * What an install started on Windows, where a job holds all of it. How much it wrote is not known
 * there, so an install that prints nothing is not taken for one that stands still.
 */
class WindowsSetupTree implements Tree {
  #tree: ProgramTree;
  #looks = 0;

  constructor(tree: ProgramTree) {
    this.#tree = tree;
  }

  leaderEnded() {}

  pids() {
    return this.#tree.members().map(({ pid }) => pid);
  }

  signal(signal: NodeJS.Signals) {
    if (signal === "SIGKILL") this.#tree.force();
    else this.#tree.requestStop();
  }

  written() {
    return this.#tree.alive() ? ++this.#looks : this.#looks;
  }

  release() {
    this.#tree.force();
  }
}

const stopGraceMs = 5000;
const pollMs = 100;
const lookMs = 15_000;
const idleLimitMs = 3 * 60_000;
const limitMs = 30 * 60_000;

export type InstallOutcome = "stopped" | "stalled" | "timed-out";

interface Options {
  id: string;
  command: string;
  args: readonly string[];
  env: Record<string, string>;
  cwd: string;
  clock: SessionClock;
  onText: (text: string) => void;
  /** Called once, when nothing it started runs any more. Not called after `close`. */
  onEnd: (exitCode: number | null) => void;
}

/**
 * An install in a session of its own with no terminal and no input, so nothing in it can ask a
 * person. It ends by itself when it neither prints nor writes for three minutes.
 */
export class InstallProcess {
  #options: Options;
  #child: ProgramTree["child"];
  #tree?: Tree;
  #outcome?: InstallOutcome;
  #code: number | null = null;
  #exited = false;
  #piped = true;
  #done = false;
  #killAt?: number;
  #killed = false;
  #progressAt: number;
  #written = 0;
  #limit: unknown;
  #look: unknown;
  #poll: unknown;

  constructor(options: Options, system = programs) {
    const { command, args, env, cwd, clock, id, onText } = options;
    this.#options = options;
    this.#progressAt = clock.now();
    const own = { ...env, [setupVariable]: id };
    const stdio = ["ignore", "pipe", "pipe"] as const;
    if (system.windows) {
      const tree = startTree(system, system.start(command, args, own), {
        cwd,
        env: own,
        stdio: [...stdio],
      });
      this.#child = tree.child;
      this.#tree = new WindowsSetupTree(tree);
    } else {
      const child = spawn(command, args, { cwd, env: own, detached: true, stdio: [...stdio] });
      this.#child = child;
      if (child.pid !== undefined) this.#tree = new SetupTree(id, child.pid);
    }
    for (const stream of [this.#child.stdout!, this.#child.stderr!]) {
      stream.setEncoding("utf8").on("data", (text: string) => {
        this.#progressAt = clock.now();
        onText(text);
      });
      stream.on("error", () => {});
    }
    this.#child.once("error", () => {
      this.#piped = false;
      this.#leaderEnded(null);
    });
    this.#child.once("exit", (code) => this.#leaderEnded(code));
    this.#child.once("close", () => {
      this.#piped = false;
      this.#settle();
    });
    this.#limit = clock.setTimeout(() => this.#end("timed-out"), limitMs);
    this.#look = clock.setTimeout(this.#watch, lookMs);
  }

  /** Why it ended, or is about to end, when the command did not end by itself. */
  get outcome() {
    return this.#outcome;
  }

  stop() {
    this.#end("stopped");
  }

  close() {
    this.#finish();
    this.#tree?.signal("SIGKILL");
  }

  #watch = () => {
    const { clock } = this.#options;
    const written = this.#tree?.written() ?? 0;
    if (written !== this.#written) this.#progressAt = clock.now();
    this.#written = written;
    if (clock.now() - this.#progressAt >= idleLimitMs) this.#end("stalled");
    else this.#look = clock.setTimeout(this.#watch, lookMs);
  };

  #end(outcome: InstallOutcome) {
    if (this.#outcome || this.#exited) return;
    this.#outcome = outcome;
    this.#terminate();
    this.#poll = this.#options.clock.setTimeout(this.#settle, pollMs);
  }

  #leaderEnded(code: number | null) {
    if (this.#exited) return;
    this.#exited = true;
    this.#code = code;
    this.#tree?.leaderEnded();
    this.#settle();
  }

  #terminate() {
    const { clock } = this.#options;
    this.#killAt = clock.now() + stopGraceMs;
    clock.clearTimeout(this.#look);
    this.#tree?.signal("SIGTERM");
  }

  #settle = () => {
    if (this.#done) return;
    const { clock, onEnd } = this.#options;
    clock.clearTimeout(this.#poll);
    const running = !this.#exited || (this.#tree?.pids().length ?? 0) > 0;
    if ((!running && !this.#piped) || this.#killed) {
      this.#finish();
      onEnd(this.#code);
      return;
    }
    if (this.#killAt === undefined) {
      if (running) this.#terminate();
      else this.#killAt = clock.now() + stopGraceMs;
    } else if (clock.now() >= this.#killAt) {
      this.#tree?.signal("SIGKILL");
      this.#killed = true;
    }
    this.#poll = clock.setTimeout(this.#settle, pollMs);
  };

  #finish() {
    const { clock } = this.#options;
    this.#done = true;
    for (const timer of [this.#limit, this.#look, this.#poll]) clock.clearTimeout(timer);
    this.#child.stdout?.destroy();
    this.#child.stderr?.destroy();
    this.#tree?.release?.();
  }
}

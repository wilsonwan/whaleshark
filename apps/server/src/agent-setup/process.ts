import { programs } from "../program.ts";
import { startPty } from "../terminals/pty.ts";
import { PtyInput } from "../terminals/pty-input.ts";
import type { SessionClock } from "../timeline.ts";
import { SetupGroup } from "./group.ts";

const stopGraceMs = 5000;

interface Options {
  command: string;
  args: readonly string[];
  env: Record<string, string>;
  cwd: string;
  clock: SessionClock;
  limitMs: number;
  onText: (text: string) => void;
  /** Called once, after the whole process group has ended. Not called after `close`. */
  onEnd: (exitCode: number | null) => void;
}

/** A set-up command in a pseudo-terminal of its own. The constructor throws when it cannot start. */
export class SetupProcess {
  #clock: SessionClock;
  #group: SetupGroup;
  #input?: PtyInput;
  #timer: unknown;
  #killAt?: number;
  #outcome?: "stopped" | "timed-out";
  #closed = false;
  #onEnd: Options["onEnd"];

  constructor(
    { command, args, env, cwd, clock, limitMs, onText, onEnd }: Options,
    system = programs,
  ) {
    const pty = startPty(command, args, { name: env.TERM, cols: 100, rows: 30, env, cwd }, system);
    this.#clock = clock;
    this.#onEnd = onEnd;
    this.#group = new SetupGroup(pty.pid);
    // node-pty hides its input queue.
    this.#input = new PtyInput((pty as unknown as { _fd: number })._fd, clock);
    this.#timer = clock.setTimeout(() => {
      this.#outcome = "timed-out";
      this.#group.kill();
    }, limitMs);
    pty.onData(onText);
    pty.onExit(({ exitCode, signal }) => this.#exited(signal ? null : exitCode));
  }

  /** Why it ended, or is about to end, when the command did not end by itself. */
  get outcome() {
    return this.#outcome;
  }

  /** Undefined once the command takes no more input. */
  get input() {
    return this.#outcome ? undefined : this.#input;
  }

  stop() {
    if (!this.input) return;
    this.#clock.clearTimeout(this.#timer);
    this.#outcome = "stopped";
    this.#group.terminate();
    this.#killAt = this.#clock.now() + stopGraceMs;
    this.#timer = this.#clock.setTimeout(() => this.#group.kill(), stopGraceMs);
  }

  close() {
    this.#closed = true;
    this.#clock.clearTimeout(this.#timer);
    this.#input?.close();
    this.#group.kill();
  }

  #exited(code: number | null) {
    this.#input?.close();
    this.#input = undefined;
    this.#clock.clearTimeout(this.#timer);
    if (this.#closed) return;
    const remaining = this.#killAt === undefined ? stopGraceMs : this.#killAt - this.#clock.now();
    if (
      this.#outcome !== "timed-out" &&
      remaining > 0 &&
      this.#group.afterExit() &&
      (this.#outcome === "stopped" || this.#group.terminate())
    ) {
      this.#timer = this.#clock.setTimeout(() => {
        this.#group.kill();
        this.#onEnd(code);
      }, remaining);
    } else this.#onEnd(code);
  }
}

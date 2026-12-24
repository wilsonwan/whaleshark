import type { AwakeProblem } from "@whaleshark/protocol";
import type { Directory } from "../directory.ts";
import type { SessionClock } from "../timeline.ts";
import type { SleepBlock } from "./sleep-block.ts";

/** How often a held block is checked, for a person who signs in or a desktop that starts again. */
export const checkMs = 60_000;

const problemTexts: Record<AwakeProblem, string> = {
  unavailable:
    "This computer does not let the server keep it awake, so it may go to sleep while an agent works",
  "sign-in-screen":
    "The sign-in screen has its own power settings, so it may put this computer to sleep while an agent works",
};

export interface AwakeOptions {
  /** Blocks sleep from its first check on. */
  block: () => SleepBlock;
  enabled: () => boolean;
  /** What was in the way at the last check, and undefined when nothing was. */
  report: (problem: AwakeProblem | undefined) => void;
  clock: SessionClock;
  log: (line: string) => void;
}

/** Keeps the computer awake while a session works or something of an agent runs in the background. */
export class Awake {
  #options: AwakeOptions;
  #working = new Set<string>();
  #jobs = false;
  #block: SleepBlock | undefined;
  #timer: unknown;
  #logged = new Set<AwakeProblem>();
  #stopped = false;

  constructor(options: AwakeOptions) {
    this.#options = options;
  }

  observe(directory: Directory): void {
    directory.observeSessions({
      log: this.#options.log,
      changed: (_previous, { id, data }) => {
        const runs = data.background?.some(({ end }) => !end);
        if (data.state === "working" || runs) this.#working.add(id);
        else this.#working.delete(id);
        this.update();
      },
      removed: (id) => {
        this.#working.delete(id);
        this.update();
      },
    });
  }

  setJobs(running: boolean): void {
    this.#jobs = running;
    this.update();
  }

  /** Call it when the setting changed. */
  update(): void {
    const enabled = this.#options.enabled();
    const wanted = !this.#stopped && enabled && (this.#jobs || this.#working.size > 0);
    if (!enabled) this.#options.report(undefined);
    if (!wanted) return this.#release();
    if (this.#block) return;
    this.#block = this.#options.block();
    void this.#check(this.#block);
  }

  stop(): void {
    this.#stopped = true;
    this.#release();
  }

  #release(): void {
    this.#options.clock.clearTimeout(this.#timer);
    this.#block?.release();
    this.#block = undefined;
  }

  async #check(block: SleepBlock): Promise<void> {
    const { clock, log, report } = this.#options;
    const problem = await block.check();
    if (this.#block !== block) return;
    report(problem);
    if (problem && !this.#logged.has(problem)) {
      this.#logged.add(problem);
      log(problemTexts[problem]);
    }
    this.#timer = clock.setTimeout(() => void this.#check(block), checkMs);
  }
}

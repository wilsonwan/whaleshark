import type { SessionClock } from "./timeline.ts";

export const contextCallMs = 5000;

export interface ContextUsage {
  totalTokens: unknown;
  rawMaxTokens: unknown;
}

export interface ContextReaderOptions {
  /** Called only while `alive` holds, and only once the call before has settled. */
  read: () => Promise<ContextUsage>;
  alive: () => boolean;
  report: (used: number, limit: number) => void;
  /** The start of Claude Code's own text, for a log line. */
  quote: (text: string) => string;
  log: (line: string) => void;
  clock: SessionClock;
}

/**
 * Reads how full the context is, one call at a time: a read asked for during a call runs once
 * after it. A call that passes its time is not cancelled, so it still holds back the next one.
 */
export class ContextReader {
  #options: ContextReaderOptions;
  #running = false;
  #again = false;

  constructor(options: ContextReaderOptions) {
    this.#options = options;
  }

  ask(): void {
    if (this.#running) {
      this.#again = true;
      return;
    }
    if (!this.#options.alive()) return;
    this.#running = true;
    const call = this.#options.read();
    void this.#run(call);
  }

  async #run(call: Promise<ContextUsage>) {
    try {
      await this.#read(call);
    } finally {
      await call.catch(() => {});
      this.#running = false;
      if (this.#again) {
        this.#again = false;
        this.ask();
      }
    }
  }

  async #read(call: Promise<ContextUsage>): Promise<void> {
    const { clock, log } = this.#options;
    let timer: unknown;
    const timedOut = new Promise<"timed-out">((resolve) => {
      timer = clock.setTimeout(() => resolve("timed-out"), contextCallMs);
    });
    try {
      const usage = await Promise.race([call, timedOut]);
      if (usage === "timed-out") {
        log(`Claude Code did not report its context usage within ${contextCallMs / 1000} seconds`);
        return;
      }
      const { totalTokens: used, rawMaxTokens: limit } = usage;
      if (!isCount(used) || !isCount(limit)) {
        log("Claude Code reported a context usage that cannot be read");
        return;
      }
      this.#options.report(used, limit);
    } catch (error) {
      if (!this.#options.alive()) return;
      const reason = error instanceof Error ? error.message : String(error);
      log(`Claude Code could not report its context usage: ${this.#options.quote(reason)}`);
    } finally {
      clock.clearTimeout(timer);
    }
  }
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

import { errorCode } from "@whaleshark/protocol";
import { MethodError } from "./method-error.ts";
import type { SessionClock } from "./timeline.ts";

export function cleanupTimeout() {
  return new MethodError(errorCode.timedOut, "Worktree cleanup ran out of time.");
}

export class CleanupWindow {
  readonly end: number;
  readonly signal: AbortSignal;
  #clock: SessionClock;
  #timer: unknown;

  constructor(clock: SessionClock, duration: number, stop: AbortSignal, outerEnd = Infinity) {
    this.#clock = clock;
    this.end = Math.min(clock.now() + duration, outerEnd);
    const controller = new AbortController();
    this.signal = AbortSignal.any([stop, controller.signal]);
    this.#timer = clock.setTimeout(
      () => controller.abort(cleanupTimeout()),
      Math.max(0, this.end - clock.now()),
    );
  }

  get expired() {
    return this.signal.aborted || this.#clock.now() >= this.end;
  }

  check() {
    if (this.expired) throw cleanupTimeout();
  }

  async read<T>(work: Promise<T>): Promise<T> {
    let abort = () => {};
    const promise = new Promise<never>((_, reject) => {
      abort = () => reject(cleanupTimeout());
    });
    this.signal.addEventListener("abort", abort, { once: true });
    if (this.expired) abort();
    try {
      const value = await Promise.race([work, promise]);
      this.check();
      return value;
    } finally {
      this.signal.removeEventListener("abort", abort);
    }
  }

  close() {
    this.#clock.clearTimeout(this.#timer);
  }
}

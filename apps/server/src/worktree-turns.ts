import { errorCode, hostPathKey } from "@whaleshark/protocol";
import { MethodError } from "./method-error.ts";
import type { SessionClock } from "./timeline.ts";

export const maxWaitingWorktreeChanges = 16;

export const worktreeBusyMessage = "Too many worktree changes are waiting. Try again in a moment.";

interface Waiter {
  wake(): void;
}

/**
 * One worktree change at a time per repository, in arrival order. At most 16 changes wait across
 * every repository.
 */
export class WorktreeTurns {
  #clock: SessionClock;
  #queues = new Map<string, Waiter[]>();
  #waiting = 0;

  constructor(clock: SessionClock) {
    this.#clock = clock;
  }

  /**
   * Runs `work` in the turn of `repository`, once the changes that arrived before it ended. It
   * fails at once with `git_busy` when 16 changes wait, and with `timedOut()` when the clock passes
   * `deadline` before the turn comes; then `work` never runs.
   */
  async take<T>(
    repository: string,
    deadline: number,
    timedOut: () => Error,
    work: () => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    const key = hostPathKey(repository);
    const queue = this.#queues.get(key);
    if (queue === undefined) this.#queues.set(key, []);
    else await this.#wait(queue, deadline, timedOut, signal);
    try {
      return await work();
    } finally {
      this.#pass(key);
    }
  }

  #wait(
    queue: Waiter[],
    deadline: number,
    timedOut: () => Error,
    signal?: AbortSignal,
  ): Promise<void> {
    if (this.#waiting >= maxWaitingWorktreeChanges) {
      return Promise.reject(new MethodError(errorCode.gitBusy, worktreeBusyMessage));
    }
    const remaining = deadline - this.#clock.now();
    if (remaining <= 0) return Promise.reject(timedOut());
    this.#waiting++;
    return new Promise<void>((resolve, reject) => {
      const waiter: Waiter = {
        wake: () => {
          this.#clock.clearTimeout(timer);
          signal?.removeEventListener("abort", cancel);
          this.#waiting--;
          resolve();
        },
      };
      const cancel = () => {
        this.#clock.clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        queue.splice(queue.indexOf(waiter), 1);
        this.#waiting--;
        reject(timedOut());
      };
      const timer = this.#clock.setTimeout(cancel, remaining);
      queue.push(waiter);
      signal?.addEventListener("abort", cancel, { once: true });
      if (signal?.aborted) cancel();
    });
  }

  #pass(repository: string): void {
    const queue = this.#queues.get(repository);
    const next = queue?.shift();
    if (next === undefined) this.#queues.delete(repository);
    else next.wake();
  }
}

import type { RequestOutcome } from "../desktop/server";

type Reply = RequestOutcome<"timeline.subscribe">;

export class FollowSlots {
  #running = new Set<() => void>();
  #waiting = new Set<() => void>();

  close() {
    for (const release of this.#running) release();
  }

  start(run: () => Promise<Reply>) {
    let resolve!: (reply: Reply) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<Reply>((accept, fail) => {
      resolve = accept;
      reject = fail;
    });
    let released = false;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    const release = () => {
      if (released) return;
      released = true;
      clearTimeout(expiry);
      if (this.#waiting.delete(begin)) return;
      this.#running.delete(release);
      this.#waiting.values().next().value?.();
    };
    const begin = () => {
      this.#waiting.delete(begin);
      this.#running.add(release);
      void run().then(resolve, reject).finally(release);
    };
    if (this.#running.size < 4) begin();
    else this.#waiting.add(begin);
    return {
      result: promise,
      cancel: () => {
        if (released || expiry !== undefined) return;
        if (this.#waiting.has(begin)) release();
        else expiry = setTimeout(release, 30_000);
        resolve({ outcome: "failure", reason: "connection_lost" });
      },
    };
  }
}

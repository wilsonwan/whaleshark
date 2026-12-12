import type { RequestOutcome } from "../desktop/server";

type Reply = RequestOutcome<"timeline.subscribe">;

export class FollowSlots {
  #running = 0;
  #waiting = new Set<() => void>();

  start(run: () => Promise<Reply>) {
    let resolve!: (reply: Reply) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<Reply>((accept, fail) => {
      resolve = accept;
      reject = fail;
    });
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      if (this.#waiting.delete(begin)) return;
      this.#running--;
      this.#waiting.values().next().value?.();
    };
    const begin = () => {
      this.#waiting.delete(begin);
      this.#running++;
      void run().then(resolve, reject).finally(release);
    };
    if (this.#running < 4) begin();
    else this.#waiting.add(begin);
    return {
      result: promise,
      cancel: () => {
        release();
        resolve({ outcome: "failure", reason: "connection_lost" });
      },
    };
  }
}

import { errorCode } from "@whaleshark/protocol";
import { MethodError } from "./method-error.ts";

export class ForgeSlots {
  #running = 0;
  #downloads = 0;
  #waiting = new Set<{ download: boolean; wake: () => void; fail: (reason: unknown) => void }>();

  async acquire(signal: AbortSignal, download = false) {
    signal.throwIfAborted();
    if (this.#running < 4 && (!download || this.#downloads < 2)) {
      this.#running++;
      if (download) this.#downloads++;
      return;
    }
    if (this.#waiting.size >= 32)
      throw new MethodError(
        errorCode.forgeBusy,
        "The server is making too many GitHub calls. Try again in a moment.",
      );
    await new Promise<void>((resolve, reject) => {
      const leave = () => entry.fail(signal.reason);
      const remove = () => {
        this.#waiting.delete(entry);
        signal.removeEventListener("abort", leave);
      };
      const entry = {
        download,
        wake: () => {
          remove();
          resolve();
        },
        fail: (reason: unknown) => {
          remove();
          reject(reason);
        },
      };
      this.#waiting.add(entry);
      signal.addEventListener("abort", leave, { once: true });
    });
  }

  release(download = false) {
    if (download) this.#downloads--;
    for (const entry of this.#waiting) {
      if (entry.download && this.#downloads === 2) continue;
      if (entry.download) this.#downloads++;
      entry.wake();
      return;
    }
    this.#running--;
  }

  refuseWaiting(reason: unknown) {
    for (const entry of this.#waiting) entry.fail(reason);
  }
}

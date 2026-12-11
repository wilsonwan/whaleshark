import { maxSessionQueue } from "@whaleshark/protocol";

/** Claude Code lists at most this many consumed messages on one message. */
export const maxEchoedUuids = 64;

export class HandedSteers {
  #steers = new Map<string, { key: string; written: boolean }>();

  get untaken(): number {
    return this.#steers.size;
  }

  /** Returns false when the turn holds `maxSessionQueue` steers. */
  add(uuid: string, key: string): boolean {
    if (this.#steers.size >= maxSessionQueue) return false;
    this.#steers.set(uuid, { key, written: false });
    return true;
  }

  /** Returns false when the steer was let go before. */
  write(uuid: string): boolean {
    const steer = this.#steers.get(uuid);
    if (steer === undefined) return false;
    steer.written = true;
    return true;
  }

  dropUnwritten(): void {
    for (const [uuid, steer] of this.#steers) if (!steer.written) this.#steers.delete(uuid);
  }

  /** Ignores UUIDs that are not of a steer, and gives each steer once. */
  taken(uuids: readonly unknown[]): string[] {
    const keys: string[] = [];
    for (const uuid of uuids.slice(0, maxEchoedUuids)) {
      if (typeof uuid !== "string") continue;
      const steer = this.#steers.get(uuid);
      if (steer === undefined) continue;
      this.#steers.delete(uuid);
      keys.push(steer.key);
    }
    return keys;
  }

  delete(uuid: string): void {
    this.#steers.delete(uuid);
  }

  clear(): void {
    this.#steers.clear();
  }
}

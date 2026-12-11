import { maxSessionQueue } from "@whaleshark/protocol";

/** Claude Code lists at most this many consumed messages on one message. */
export const maxEchoedUuids = 64;

/** The steered messages of a turn that were handed to Claude Code and not yet seen taken. */
export class HandedSteers {
  #steers = new Map<string, { key: string; written: boolean }>();

  get untaken(): number {
    return this.#steers.size;
  }

  /** Records a steer by the UUID it is written with. It returns false when the turn holds too many. */
  add(uuid: string, key: string): boolean {
    if (this.#steers.size >= maxSessionQueue) return false;
    this.#steers.set(uuid, { key, written: false });
    return true;
  }

  /** Marks a steer as written to Claude Code. It returns false when the steer was let go before. */
  write(uuid: string): boolean {
    const steer = this.#steers.get(uuid);
    if (steer === undefined) return false;
    steer.written = true;
    return true;
  }

  dropUnwritten(): void {
    for (const [uuid, steer] of this.#steers) if (!steer.written) this.#steers.delete(uuid);
  }

  /** The keys of the steers among the UUIDs Claude Code echoed, each once. */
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

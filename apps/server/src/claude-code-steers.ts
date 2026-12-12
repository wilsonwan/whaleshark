import { maxSessionQueue } from "@whaleshark/protocol";

/** Claude Code lists at most this many consumed messages on one message. */
export const maxEchoedUuids = 64;

export interface HandedSteer {
  key: string;
  /** Its text is the command that compacts the conversation. */
  compacts: boolean;
}

export class HandedSteers {
  #steers = new Map<string, HandedSteer & { written: boolean }>();

  get untaken(): number {
    return this.#steers.size;
  }

  /** Returns false when the turn holds `maxSessionQueue` steers. */
  add(uuid: string, key: string, compacts = false): boolean {
    if (this.#steers.size >= maxSessionQueue) return false;
    this.#steers.set(uuid, { key, compacts, written: false });
    return true;
  }

  get uuids(): ReadonlySet<string> {
    return new Set(this.#steers.keys());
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
  taken(uuids: readonly unknown[]): HandedSteer[] {
    const taken: HandedSteer[] = [];
    for (const uuid of uuids.slice(0, maxEchoedUuids)) {
      if (typeof uuid !== "string") continue;
      const steer = this.#steers.get(uuid);
      if (steer === undefined) continue;
      this.#steers.delete(uuid);
      taken.push({ key: steer.key, compacts: steer.compacts });
    }
    return taken;
  }

  /** Takes the steer written first, if it compacts. */
  takeCompaction(): HandedSteer | undefined {
    const first = [...this.#steers].find(([, steer]) => steer.written);
    return first?.[1].compacts ? this.taken([first[0]])[0] : undefined;
  }

  delete(uuid: string): void {
    this.#steers.delete(uuid);
  }

  clear(): void {
    this.#steers.clear();
  }
}

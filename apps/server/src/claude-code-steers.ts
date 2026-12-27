import { maxSessionQueue } from "@whaleshark/protocol";

/** Claude Code lists at most this many consumed messages on one message. */
export const maxEchoedUuids = 64;

export interface HandedSteer {
  key: string;
  isCompactCommand: boolean;
}

export class HandedSteers {
  #steers = new Map<string, HandedSteer & { written: boolean }>();

  get untaken(): number {
    return this.#steers.size;
  }

  /** Returns false when the turn holds `maxSessionQueue` steers. */
  add(uuid: string, key: string, isCompactCommand = false): boolean {
    if (this.#steers.size >= maxSessionQueue) return false;
    this.#steers.set(uuid, { key, isCompactCommand, written: false });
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
      taken.push({ key: steer.key, isCompactCommand: steer.isCompactCommand });
    }
    return taken;
  }

  takeFirstWrittenIfCompact(): HandedSteer | undefined {
    const first = [...this.#steers].find(([, steer]) => steer.written);
    return first?.[1].isCompactCommand ? this.taken([first[0]])[0] : undefined;
  }

  delete(uuid: string): string | undefined {
    const key = this.#steers.get(uuid)?.key;
    this.#steers.delete(uuid);
    return key;
  }

  clear(): void {
    this.#steers.clear();
  }
}

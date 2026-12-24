import { queueRestoreMs } from "@whaleshark/protocol";
import type { QueuedEntry } from "./session-store.ts";

export interface RemovedEntry {
  entry: QueuedEntry & { text: string };
  attachments: readonly string[];
  /** The ids of the entries that stood after it, in their order. */
  after: readonly string[];
}

/**
 * The queue entries that were taken off a session since the server started. An entry can be put back
 * for `queueRestoreMs`; after that only its id is kept.
 */
export class RemovedEntries {
  #ids = new Set<string>();
  #entries = new Map<string, RemovedEntry & { at: number }>();

  add(removed: RemovedEntry, now: number): void {
    this.#forgetOld(now);
    this.#ids.add(removed.entry.id);
    this.#entries.set(removed.entry.id, { ...removed, at: now });
  }

  has(id: string): boolean {
    return this.#ids.has(id);
  }

  get(id: string, now: number): RemovedEntry | undefined {
    this.#forgetOld(now);
    return this.#entries.get(id);
  }

  delete(id: string): void {
    this.#ids.delete(id);
    this.#entries.delete(id);
  }

  #forgetOld(now: number) {
    for (const [id, { at }] of this.#entries)
      if (now - at > queueRestoreMs) this.#entries.delete(id);
  }
}

/** The order with `id` right before the first of `after` that is still there, or at the end. */
export function placedBefore(
  order: readonly string[],
  id: string,
  after: readonly string[],
): string[] {
  const others = order.filter((other) => other !== id);
  const next = after.find((other) => others.includes(other));
  const at = next === undefined ? others.length : others.indexOf(next);
  return others.toSpliced(at, 0, id);
}

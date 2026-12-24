import type { QueueEntry } from "./data";

export interface Removed {
  entry: QueueEntry;
  /** The ids of the messages that stood after it, in their order. */
  after: readonly string[];
}

export function removedFrom(entries: readonly QueueEntry[], entry: QueueEntry): Removed {
  return { entry, after: entries.slice(entries.indexOf(entry) + 1).map(({ id }) => id) };
}

/** The entries with those removed in their old places. `removed` holds the last removed last. */
export function putBack(
  entries: readonly QueueEntry[],
  removed: readonly Removed[],
): readonly QueueEntry[] {
  return removed.reduceRight<readonly QueueEntry[]>((order, { entry, after }) => {
    if (order.some(({ id }) => id === entry.id)) return order;
    return moved(order, entry, after.find((id) => order.some((other) => other.id === id)) ?? null);
  }, entries);
}

/** The entries with `entry` right before the one with the id, or at the end for null. */
export function moved(
  entries: readonly QueueEntry[],
  entry: QueueEntry,
  before: string | null,
): readonly QueueEntry[] {
  const others = entries.filter(({ id }) => id !== entry.id);
  const at = others.findIndex(({ id }) => id === before);
  return others.toSpliced(at === -1 ? others.length : at, 0, entry);
}

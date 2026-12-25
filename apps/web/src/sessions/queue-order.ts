import type { QueueEntry } from "./data";

export interface Removed {
  entry: QueueEntry;
  before: readonly string[];
  /** The ids of the messages that stood after it, in their order. */
  after: readonly string[];
}

export function removedFrom(entries: readonly QueueEntry[], entry: QueueEntry): Removed {
  const index = entries.indexOf(entry);
  const ids = entries.map(({ id }) => id);
  return { entry, before: ids.slice(0, index), after: ids.slice(index + 1) };
}

/** Rebuilds the queue from removals listed oldest first. With `restore`, only that entry returns. */
export function putBack(
  entries: readonly QueueEntry[],
  removed: readonly Removed[],
  restore?: string,
): readonly QueueEntry[] {
  const rows = removed.reduceRight<readonly QueueEntry[]>((order, { entry, before, after }) => {
    if (order.some(({ id }) => id === entry.id)) return order;
    for (const id of after) {
      const next = order.find((other) => other.id === id);
      if (!next) continue;
      const at = order.findIndex(
        (other) =>
          other === next ||
          (entry.at < other.at &&
            other.at < next.at &&
            !before.includes(other.id) &&
            !after.includes(other.id)),
      );
      return order.toSpliced(at, 0, entry);
    }
    const last = order.findLastIndex(({ id, at }) => before.includes(id) || at < entry.at);
    return order.toSpliced(last + 1, 0, entry);
  }, entries);
  if (restore === undefined) return rows;
  return rows.filter(({ id }) => id === restore || !removed.some(({ entry }) => entry.id === id));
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

import type { TimelineItem } from "./model";

/*
  How the UI holds a timeline it reads from pages and from the live stream. For each item it
  keeps the version with the highest `rev`. It shows the items placed at or after the oldest
  loaded page, in `seq` order. A version of an item older than that is held, and shows once
  its page loads.
*/

export interface HeldTimeline {
  /** The newest version received of every item, shown or held, by id. */
  versions: ReadonlyMap<string, TimelineItem>;
  /** The items shown, in `seq` order. */
  items: readonly TimelineItem[];
  /** Items placed at or after this `seq` are loaded. Infinity before the first page. */
  from: number;
  /** Whether items older than the loaded pages exist. */
  hasOlder: boolean;
  /** Whether the first page has arrived. */
  loaded: boolean;
}

export const emptyTimeline: HeldTimeline = {
  versions: new Map(),
  items: [],
  from: Infinity,
  hasOlder: true,
  loaded: false,
};

/** What a page says about the items before it. */
export interface PageBounds {
  hasOlder: boolean;
}

const bySeq = (a: TimelineItem, b: TimelineItem) => a.seq - b.seq;

/** The index of the first item placed at or after `seq`. */
function lowerBound(items: readonly TimelineItem[], seq: number) {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (items[middle]!.seq < seq) low = middle + 1;
    else high = middle;
  }
  return low;
}

/**
  Merges received versions into a held timeline, from the stream or, with its bounds, from a
  page. A version whose `rev` is not higher than the one held is ignored. Returns the same
  object when nothing changes.
*/
export function mergeTimeline(
  held: HeldTimeline,
  received: readonly TimelineItem[],
  page?: PageBounds,
): HeldTimeline {
  let versions: Map<string, TimelineItem> | null = null;
  const changed: TimelineItem[] = [];
  for (const item of received) {
    const current = (versions ?? held.versions).get(item.id);
    if (current && current.rev >= item.rev) continue;
    versions ??= new Map(held.versions);
    versions.set(item.id, item);
    changed.push(item);
  }
  let from = held.from;
  let hasOlder = held.hasOlder;
  if (page) {
    const oldest = received.reduce((low, item) => Math.min(low, item.seq), Infinity);
    from = Math.min(from, page.hasOlder ? oldest : 0);
    hasOlder = page.hasOlder && held.hasOlder;
  }
  const loaded = held.loaded || page !== undefined;
  if (!versions && from === held.from && hasOlder === held.hasOlder && loaded === held.loaded) {
    return held;
  }
  const all = versions ?? held.versions;
  let items: readonly TimelineItem[];
  if (from !== held.from) {
    items = [...all.values()].filter((item) => item.seq >= from).sort(bySeq);
  } else {
    const next = [...held.items];
    // The newest version of each changed item, once.
    const latest = new Map(changed.map((item) => [item.id, all.get(item.id)!]));
    for (const item of latest.values()) {
      if (item.seq < from) continue;
      const index = lowerBound(next, item.seq);
      if (next[index]?.id === item.id) next[index] = item;
      else next.splice(index, 0, item);
    }
    items = next;
  }
  return { versions: all, items, from, hasOlder, loaded };
}

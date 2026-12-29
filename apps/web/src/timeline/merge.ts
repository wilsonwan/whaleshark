import type { AgentSwitch, TimelineItem } from "./model";

/*
  For each item it keeps the version with the highest `rev`. It shows the items placed at or
  after the oldest loaded page, in `seq` order. A version of an item older than that is held,
  and shows once its page loads.
*/

interface LoadedRange {
  from: number;
  before: number;
}

export interface HeldTimeline {
  /** The newest version received of every item, shown or held, by id. */
  versions: ReadonlyMap<string, TimelineItem>;
  /** The items shown, in `seq` order. */
  items: readonly TimelineItem[];
  /** All held switches in `seq` order, including those on the live side of a gap. */
  switches: readonly AgentSwitch[];
  /** Continuous ranges [from, before) of loaded history, including pages left by a jump. */
  ranges: readonly LoadedRange[];
  /** The missing interval [before, tail) between the displayed history and the live page. */
  gap?: { before: number; tail: number };
  /** Start of the displayed history. Infinity before the first page. */
  from: number;
  hasOlder: boolean;
  /** Whether the first page has arrived. */
  loaded: boolean;
}

export const emptyTimeline: HeldTimeline = {
  versions: new Map(),
  items: [],
  switches: [],
  ranges: [],
  from: Infinity,
  hasOlder: true,
  loaded: false,
};

export interface PageBounds {
  hasOlder: boolean;
}

const bySeq = (a: TimelineItem, b: TimelineItem) => a.seq - b.seq;

function loadedRanges(held: readonly LoadedRange[], from: number, gap: HeldTimeline["gap"] | null) {
  const pages = [...held, { from, before: gap?.before ?? Infinity }];
  if (gap) pages.push({ from: gap.tail, before: Infinity });
  const ranges: LoadedRange[] = [];
  for (const page of pages.sort((a, b) => a.from - b.from)) {
    const last = ranges.at(-1);
    if (last && last.before >= page.from) last.before = Math.max(last.before, page.before);
    else ranges.push({ ...page });
  }
  return ranges;
}

/** The first index in a sorted timeline at or after `seq`, or its length. */
export function lowerBound(items: readonly TimelineItem[], seq: number) {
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
  gap: HeldTimeline["gap"] | null = held.gap ?? null,
): HeldTimeline {
  let versions: Map<string, TimelineItem> | null = null;
  const changed: TimelineItem[] = [];
  let switchesChanged = false;
  for (const item of received) {
    const current = (versions ?? held.versions).get(item.id);
    if (current && current.rev >= item.rev) continue;
    if (item.kind === "agent-switch" || current?.kind === "agent-switch") switchesChanged = true;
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
  if (
    !versions &&
    gap === (held.gap ?? null) &&
    from === held.from &&
    hasOlder === held.hasOlder &&
    loaded === held.loaded
  ) {
    return held;
  }
  const all = versions ?? held.versions;
  const switches = switchesChanged
    ? [...all.values()].filter((item) => item.kind === "agent-switch").sort(bySeq)
    : held.switches;
  let items: readonly TimelineItem[];
  let ranges = held.ranges;
  const before = gap?.before ?? Infinity;
  if (from !== held.from || gap !== (held.gap ?? null)) {
    ranges = loadedRanges(ranges, from, gap);
    items = [...all.values()].filter((item) => item.seq >= from && item.seq < before).sort(bySeq);
  } else {
    const next = [...held.items];
    const latest = new Map(changed.map((item) => [item.id, all.get(item.id)!]));
    for (const item of latest.values()) {
      if (item.seq < from || item.seq >= before) continue;
      const index = lowerBound(next, item.seq);
      if (next[index]?.id === item.id) next[index] = item;
      else next.splice(index, 0, item);
    }
    items = next;
  }
  return { versions: all, items, switches, ranges, from, hasOlder, loaded, ...(gap && { gap }) };
}

import { z } from "zod";
import { safeCount } from "./messages.ts";
import { timelineItemSchema, type TimelineItem } from "./timeline.ts";

/** Field names are binding, because the Kotlin parser reads the same bytes. */

/** The feature of a client that takes the grown items of a `timeline.changed` event. */
export const grownItemsFeature = "grown-items";

/** A new version of an item that the receiver holds in an earlier one, without the text it has. */
export const grownItemSchema = z.object({
  /** The new version, whole but for its growing text, which holds only what was added at its end. */
  item: timelineItemSchema,
  /** The `rev` of the version it grew from. */
  after: safeCount(),
  /** How many UTF-16 code units of the text it grew from are gone from its start. */
  dropped: safeCount(),
  /** The length of the whole new text, in UTF-16 code units. */
  length: safeCount(),
});

export type GrownItem = z.output<typeof grownItemSchema>;

/** Below this many UTF-16 code units a new version is sent whole, which takes no more bytes. */
const leastKept = 64;
const startLength = 64;
const mostStarts = 8;

/** An item's growing text: a message's, thinking's, or the output of a tool that has one. */
function textOf(item: TimelineItem): string | null {
  if (item.kind === "agent" || item.kind === "thinking") return item.text;
  return item.kind === "tool" && "output" in item.tool ? item.tool.output : null;
}

function withText(item: TimelineItem, text: string): TimelineItem {
  if (item.kind === "agent" || item.kind === "thinking") return { ...item, text };
  if (item.kind === "tool" && "output" in item.tool)
    return { ...item, tool: { ...item.tool, output: text } };
  return item;
}

/** Whether a later version of the item can come as one that grew from this one. */
export function canGrow(item: TimelineItem): boolean {
  if (textOf(item) === null) return false;
  return item.kind === "tool"
    ? item.status === "running"
    : (item.kind === "agent" || item.kind === "thinking") && item.streaming;
}

/** Where in `before` the text starts that `now` begins with and that goes on to its end. */
function keptFrom(before: string, now: string): number | undefined {
  if (now.startsWith(before)) return 0;
  const start = now.slice(0, startLength);
  let from = before.indexOf(start);
  for (let tries = 0; from !== -1 && tries < mostStarts; tries++) {
    if (now.startsWith(before.slice(from))) return from;
    from = before.indexOf(start, from + 1);
  }
  return undefined;
}

const endsInPair = (text: string) => /[\uD800-\uDBFF]$/.test(text);

/** What to send in place of `now` to a receiver that holds `before`. Nothing when that is `now`. */
export function growth(before: TimelineItem, now: TimelineItem): GrownItem | undefined {
  const held = textOf(before);
  const text = textOf(now);
  if (held === null || text === null || before.id !== now.id) return undefined;
  if (before.kind !== now.kind || held.length < leastKept || endsInPair(held)) return undefined;
  const dropped = keptFrom(held, text);
  if (dropped === undefined || held.length - dropped < leastKept) return undefined;
  const added = text.slice(held.length - dropped);
  return { item: withText(now, added), after: before.rev, dropped, length: text.length };
}

/**
 * The whole new version, from the one held. Nothing when it did not grow from that one: the
 * receiver then asks for what changed since its cursor.
 */
export function grown(
  held: TimelineItem | undefined,
  { item, after, dropped, length }: GrownItem,
): TimelineItem | undefined {
  if (item.kind === "unknown") return item;
  if (held?.id !== item.id || held.rev !== after) return undefined;
  const before = textOf(held);
  const added = textOf(item);
  if (before === null || added === null || dropped > before.length) return undefined;
  const text = before.slice(dropped) + added;
  return text.length === length ? withText(item, text) : undefined;
}

/** The items a client holds the text of, for one `timeline.subscribe`. */
export class GrowingItems {
  #held = new Map<string, TimelineItem>();

  /** Starts from the items of the reply. */
  constructor(items: readonly TimelineItem[] = []) {
    for (const item of items) this.#hold(item);
  }

  /**
   * The items of an event that follows on, each whole, in `rev` order. Nothing when one of them did
   * not grow from a version held here, and then nothing here has changed.
   */
  receive(change: {
    items: readonly TimelineItem[];
    grown?: readonly GrownItem[] | undefined;
  }): TimelineItem[] | undefined {
    const items = [...change.items];
    for (const more of change.grown ?? []) {
      const item = grown(this.#held.get(more.item.id), more);
      if (!item) return undefined;
      items.push(item);
    }
    items.sort((a, b) => a.rev - b.rev);
    for (const item of items) this.#hold(item);
    return items;
  }

  #hold(item: TimelineItem) {
    if (canGrow(item)) this.#held.set(item.id, item);
    else this.#held.delete(item.id);
  }
}

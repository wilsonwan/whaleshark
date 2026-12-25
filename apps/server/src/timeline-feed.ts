import {
  canGrow,
  growth,
  maxTimelineEventBytes,
  type Cursor,
  type GrownItem,
  type TimelineChanged,
  type TimelineItem,
  type TimelineSubscribeResult,
} from "@whaleshark/protocol";
import type { StoredItem, TimelineStore } from "./session-store.ts";
import type { CommittedBatch } from "./timeline.ts";

/** A part of a committed batch that fits in one event: its `previous`, its `seq` and its items. */
export interface BatchPart {
  previous: number;
  seq: number;
  /** The items' JSON, in `rev` order. */
  bodies: string[];
}

/**
 * Splits a committed batch into parts of at most 8 MiB of encoded items each, counted as a page
 * counts them. Each part follows on from the one before: its `previous` is the `seq` of the part
 * before, and its `seq` the `rev` of its last item, or the batch's `seq` for the last part. An item
 * appears once, in the latest version the batch holds.
 */
export function splitBatch(batch: CommittedBatch, limit = maxTimelineEventBytes): BatchPart[] {
  const latest = new Map<string, StoredItem>();
  for (const version of batch.versions) {
    const held = latest.get(version.id);
    if (held === undefined || held.rev < version.rev) latest.set(version.id, version);
  }
  const versions = [...latest.values()].sort((a, b) => a.rev - b.rev);
  const parts: BatchPart[] = [];
  let part: BatchPart = { previous: batch.previous, seq: batch.previous, bodies: [] };
  let bytes = 0;
  for (const version of versions) {
    const size = Buffer.byteLength(version.body) + 1;
    if (part.bodies.length > 0 && bytes + size > limit) {
      parts.push(part);
      part = { previous: part.seq, seq: part.seq, bodies: [] };
      bytes = 0;
    }
    part.bodies.push(version.body);
    part.seq = version.rev;
    bytes += size;
  }
  part.seq = batch.seq;
  if (part.bodies.length > 0 || parts.length === 0) parts.push(part);
  return parts;
}

function items(bodies: readonly string[]): TimelineItem[] {
  return bodies.map((body) => JSON.parse(body) as TimelineItem);
}

export type TimelineListener = (change: TimelineChanged) => void;

interface Subscriber {
  listener: TimelineListener;
  /** The items that can grow and the `rev` it was sent of each. Nothing when it takes them whole. */
  sent: Map<string, number> | undefined;
}

/**
 * Everything here is synchronous: a subscription's reply is built and its listener attached in
 * one step, and a committed batch reaches every listener in the turn of the event loop that
 * committed it, so no version falls between a reply and the first event after it.
 */
export class TimelineFeed {
  readonly #session: string;
  readonly #epoch: string;
  #listeners = new Set<Subscriber>();
  /** The latest version of each item that can grow, of those a subscriber was sent. */
  #growing = new Map<string, TimelineItem>();
  #seq = 0;

  constructor(session: string, epoch: string) {
    this.#session = session;
    this.#epoch = epoch;
  }

  get subscribers(): number {
    return this.#listeners.size;
  }

  /**
   * Builds the reply to `timeline.subscribe` and attaches the listener, in one step. Without a
   * cursor, with one from another epoch, with one ahead of the session or with one so far behind
   * that catching up would take more than 500 items or 8 MiB, the reply is a reset: the newest
   * page. Otherwise it holds every item changed after the cursor, in its latest version.
   */
  subscribe(
    store: Pick<TimelineStore, "changedSince" | "page">,
    seq: number,
    cursor: Cursor | undefined,
    listener: TimelineListener,
    takesGrown = false,
  ): { result: TimelineSubscribeResult; unsubscribe: () => void } {
    this.#seq = seq;
    const changed =
      cursor === undefined || cursor.epoch !== this.#epoch || cursor.seq > seq
        ? undefined
        : store.changedSince(this.#session, cursor.seq);
    let result: TimelineSubscribeResult;
    if (changed === undefined) {
      const page = store.page(this.#session);
      result = {
        epoch: this.#epoch,
        seq,
        reset: true,
        items: items(page.bodies),
        older: page.older,
      };
    } else {
      result = { epoch: this.#epoch, seq, reset: false, items: items(changed), older: false };
    }
    const entry: Subscriber = { listener, sent: takesGrown ? new Map() : undefined };
    this.#listeners.add(entry);
    for (const item of result.items) this.#note(entry, item);
    return {
      result,
      unsubscribe: () => {
        this.#listeners.delete(entry);
        if (this.#listeners.size === 0) this.#growing.clear();
      },
    };
  }

  /** Sends a committed batch to every subscriber, as one event, or as several of at most 8 MiB. */
  publish(batch: CommittedBatch): void {
    if (this.#listeners.size === 0) return;
    if (batch.previous !== this.#seq) this.#forgetSent();
    this.#seq = batch.seq;
    for (const part of splitBatch(batch)) {
      const changed = items(part.bodies);
      const change: TimelineChanged = {
        session: this.#session,
        epoch: this.#epoch,
        previous: part.previous,
        seq: part.seq,
        items: changed,
      };
      const growths = new Map<string, GrownItem>();
      for (const item of changed) {
        const before = this.#growing.get(item.id);
        const more = before && growth(before, item);
        if (more) growths.set(item.id, more);
      }
      // A listener may end its own or another subscription while it is called; a Set visits only
      // the entries still in it.
      for (const entry of this.#listeners) {
        const { sent } = entry;
        const grown = [...growths.values()].filter(
          ({ item, after }) => sent?.get(item.id) === after,
        );
        for (const item of changed) this.#note(entry, item);
        if (grown.length === 0) {
          entry.listener(change);
          continue;
        }
        const less = new Set(grown.map(({ item }) => item.id));
        entry.listener({ ...change, items: changed.filter(({ id }) => !less.has(id)), grown });
      }
    }
  }

  /** After a gap in the `seq` each subscriber loads the timeline anew. */
  #forgetSent(): void {
    this.#growing.clear();
    for (const { sent } of this.#listeners) sent?.clear();
  }

  #note({ sent }: Subscriber, item: TimelineItem): void {
    if (!sent) return;
    if (canGrow(item)) {
      sent.set(item.id, item.rev);
      this.#growing.set(item.id, item);
    } else {
      sent.delete(item.id);
      this.#growing.delete(item.id);
    }
  }
}

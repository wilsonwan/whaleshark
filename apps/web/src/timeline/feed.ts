import type { SessionSource } from "../sessions";
import { emptyTimeline, mergeTimeline, type HeldTimeline } from "./merge";
import {
  outcomeLabel,
  pageSize,
  type AgentMessage,
  type TimelineItem,
  type TimelinePage,
} from "./model";
import { replyNameFor, type AgentNames } from "./reply-name";

/*
  It subscribes to the live stream first and then fetches the newest page, unless the source still
  holds it, so nothing written in between is lost.
*/

export interface FeedView {
  timeline: HeldTimeline;
  catchingUp?: boolean;
  loadingOlder: boolean;
  retryNewer?: () => void;
  reloads: number;
}

interface ExpectedItem {
  id: string;
  rev: number;
  signal: AbortSignal;
}

export interface Feed {
  getView(): FeedView;
  isCurrent(timeline: HeldTimeline): boolean;
  /** Includes revisions waiting to be merged. */
  latest(id: string): TimelineItem | undefined;
  subscribe(listener: () => void): () => void;
  /** Fetches the page before the oldest loaded item, unless one is running or none is older. */
  loadOlder(from?: number): void;
  /**
    Fetches every older item, several pages at once, unless a fetch is running or none is older.
    A page that fails stops it with what arrived so far kept.
  */
  loadAll(): void;
  loadNewer(): void;
  returnToLatest(): void;
  /** Returns whether a fetch started. */
  loadTo(seq: number, expected?: ExpectedItem): boolean;
  loadRequest(seq: number): void;
  close(): void;
}

export interface FeedOptions {
  /** Called with the text to announce when a reply finishes, a turn ends early or a command fails. */
  announce?: (text: string) => void;
  /** Whether nothing is announced about the steps of the agent, asked each time. */
  hidesSteps?: () => boolean;
  agentNames?: () => AgentNames | undefined;
  /** Runs a callback on the next animation frame. Returns a way to cancel it. */
  frame?: (callback: () => void) => () => void;
}

const pagesAtOnce = 8;

function animationFrame(callback: () => void) {
  const cancel = () => {
    cancelAnimationFrame(id);
    clearTimeout(timer);
  };
  const run = () => {
    cancel();
    callback();
  };
  const id = requestAnimationFrame(run);
  const timer = setTimeout(run, 100);
  return cancel;
}

export const commandFailed = "Command failed";

function announcement(
  item: TimelineItem,
  previous?: TimelineItem,
  nameOf?: (reply: AgentMessage) => string,
) {
  if (
    item.kind === "agent" &&
    !item.streaming &&
    (!previous || previous.kind !== "agent" || previous.streaming)
  ) {
    return `${nameOf?.(item) ?? item.author} replied`;
  } else if (item.kind === "turn-end" && !previous) {
    return outcomeLabel(item);
  } else if (
    item.kind === "tool" &&
    item.tool.kind === "command" &&
    item.status === "failed" &&
    (!previous || previous.kind !== "tool" || previous.status !== "failed")
  ) {
    return commandFailed;
  }
  return null;
}

export function announcements(
  before: ReadonlyMap<string, TimelineItem>,
  received: readonly TimelineItem[],
  nameOf?: (reply: AgentMessage) => string,
): string[] {
  const said = new Set<string>();
  const texts: string[] = [];
  for (const item of received) {
    if (said.has(item.id)) continue;
    const previous = before.get(item.id);
    if (previous && previous.rev >= item.rev) continue;
    const text = announcement(item, previous, nameOf);
    if (text) {
      said.add(item.id);
      texts.push(text);
    }
  }
  return texts;
}

export function openFeed(
  source: Pick<SessionSource, "fetchTimeline" | "subscribeTimeline">,
  session: string,
  { announce, hidesSteps = () => false, agentNames, frame = animationFrame }: FeedOptions = {},
): Feed {
  let view: FeedView = { timeline: emptyTimeline, loadingOlder: false, reloads: 0 };
  let closed = false;
  let streamFrom = Infinity;
  let confirmOnFlush = false;
  const queue = new Map<string, TimelineItem>();
  const notices = new Map<string, TimelineItem>();
  let cancelFrame: (() => void) | null = null;
  const listeners = new Set<() => void>();

  function set(next: FeedView) {
    if (closed || next === view) return;
    view =
      next.retryNewer && next.timeline.gap?.before !== view.timeline.gap?.before
        ? { ...next, retryNewer: undefined }
        : next;
    for (const listener of listeners) listener();
  }

  function flush() {
    cancelFrame = null;
    const received = [...queue.values()];
    queue.clear();
    const heard = [...notices.values()].filter((item) => item.kind !== "tool" || !hidesSteps());
    const timeline = mergeTimeline(view.timeline, received);
    const catchingUp = view.catchingUp && !confirmOnFlush;
    const history = {
      switches: timeline.switches,
      ranges: timeline.loaded ? timeline.ranges : [{ from: streamFrom, before: Infinity }],
      catchingUp,
    };
    const names = notices.size ? agentNames?.() : undefined;
    const texts = announcements(
      view.timeline.versions,
      heard,
      names && replyNameFor(history, names),
    );
    notices.clear();
    if (timeline !== view.timeline || catchingUp !== view.catchingUp)
      set({ ...view, timeline, catchingUp });
    if (announce) for (const text of texts) announce(text);
  }

  function hold(page: TimelinePage, catchingUp = false) {
    if (closed || view.reloads > 0) return;
    set({ ...view, catchingUp, timeline: mergeTimeline(view.timeline, page.items, page) });
  }

  const unsubscribe = source.subscribeTimeline(session, {
    item(item) {
      if (closed) return;
      if (!view.timeline.loaded) streamFrom = Math.min(streamFrom, item.rev);
      const pending = queue.get(item.id);
      if (!pending || pending.rev < item.rev) queue.set(item.id, item);
      if (announce && announcement(item)) {
        const notice = notices.get(item.id);
        if (!notice || notice.rev < item.rev) notices.set(item.id, item);
      }
      cancelFrame ??= frame(flush);
    },
    held: (page) => hold(page, true),
    caughtUp() {
      if (!view.catchingUp) return;
      if (queue.size) confirmOnFlush = true;
      else set({ ...view, catchingUp: false });
    },
    reload(page) {
      if (closed) return;
      queue.clear();
      notices.clear();
      cancelFrame?.();
      cancelFrame = null;
      set({
        timeline: mergeTimeline(emptyTimeline, page.items, page),
        loadingOlder: false,
        reloads: view.reloads + 1,
      });
    },
  });

  function returnToLatest() {
    const { timeline } = view;
    if (!timeline.gap) {
      if (view.loadingOlder) set({ ...view, reloads: view.reloads + 1, loadingOlder: false });
      return;
    }
    set({
      ...view,
      reloads: view.reloads + 1,
      loadingOlder: false,
      timeline: mergeTimeline(
        { ...timeline, from: timeline.gap.tail, hasOlder: true },
        [],
        undefined,
        null,
      ),
    });
  }

  function loadTo(seq: number, expected?: ExpectedItem, extendTail = false) {
    const { timeline, loadingOlder, reloads } = view;
    if (closed || loadingOlder || !timeline.loaded) return false;
    const tail = timeline.gap?.tail ?? timeline.from;
    if (seq >= tail) {
      returnToLatest();
      return false;
    }
    if (seq >= timeline.from && seq < (timeline.gap?.before ?? Infinity)) return false;
    set({ ...view, loadingOlder: true });
    source.fetchTimeline(session, seq + 1).then(
      (page) => {
        if (closed || view.reloads !== reloads) return;
        if (
          expected &&
          (expected.signal.aborted ||
            !page.items.some(
              (item) => item.seq === seq && item.id === expected.id && item.rev === expected.rev,
            ))
        ) {
          set({ ...view, loadingOlder: false });
          return;
        }
        if (extendTail && timeline.gap) {
          const first = page.items[0]?.seq ?? 0;
          const next = first > timeline.gap.before ? { ...timeline.gap, tail: first } : null;
          set({
            ...view,
            loadingOlder: false,
            timeline: mergeTimeline(view.timeline, page.items, undefined, next),
          });
          return;
        }
        if (seq + 1 === timeline.from || page.items.length === 0) {
          const next =
            seq + 1 === timeline.from
              ? mergeTimeline(view.timeline, page.items, page)
              : view.timeline;
          set({ ...view, timeline: next, loadingOlder: false });
          return;
        }
        const { versions, switches, ranges } = view.timeline;
        const base = { ...emptyTimeline, versions, switches, ranges };
        const gap = seq + 1 < tail ? { before: seq + 1, tail } : null;
        set({ ...view, loadingOlder: false, timeline: mergeTimeline(base, page.items, page, gap) });
      },
      () => {
        if (view.reloads === reloads) set({ ...view, loadingOlder: false });
      },
    );
    return true;
  }

  function loadNewer() {
    const {
      timeline: { gap },
      loadingOlder,
      reloads,
    } = view;
    if (closed || !gap || loadingOlder) return;
    set({ ...view, loadingOlder: true, retryNewer: undefined });
    const current = () => !closed && view.reloads === reloads && view.timeline.gap === gap;
    void (async () => {
      let start = gap.before;
      let span = pageSize;
      while (current()) {
        const before = Math.min(start + span, gap.tail);
        const page = await source.fetchTimeline(session, before);
        if (!current()) return;
        const first = page.items[0]?.seq;
        if (page.hasOlder && first !== undefined && first > start) {
          span = Math.floor((before - start) / 2);
          continue;
        }
        if (before < gap.tail && !page.items.some((item) => item.seq >= start)) {
          start = before;
          span *= 2;
          continue;
        }
        const next = before < gap.tail ? { ...gap, before } : null;
        set({
          ...view,
          loadingOlder: false,
          timeline: mergeTimeline(view.timeline, page.items, undefined, next),
        });
        return;
      }
    })().catch(() => {
      if (current()) set({ ...view, loadingOlder: false, retryNewer: loadNewer });
    });
  }

  function loadAll() {
    const { timeline, loadingOlder, reloads } = view;
    if (closed || loadingOlder || !timeline.loaded || !timeline.hasOlder) return;
    set({ ...view, loadingOlder: true });
    const current = () => !closed && view.reloads === reloads;
    void (async () => {
      let covered = view.timeline.from;
      let older = true;
      while (older && covered > 0 && current()) {
        const befores: number[] = [];
        for (let before = covered; before > 1 && befores.length < pagesAtOnce; before -= pageSize)
          befores.push(before);
        if (befores.length === 0) befores.push(covered);
        const pages = await Promise.allSettled(
          befores.map((before) => source.fetchTimeline(session, before)),
        );
        if (!current()) return;
        const received: TimelineItem[] = [];
        let failed = false;
        for (const [index, result] of pages.entries()) {
          if (befores[index]! < covered) break;
          if (result.status === "rejected") {
            failed = true;
            break;
          }
          const page = result.value;
          received.push(...page.items);
          const oldest = page.items.reduce((low, item) => Math.min(low, item.seq), covered);
          older = page.hasOlder;
          covered = older ? oldest : 0;
          if (!older) break;
        }
        set({
          ...view,
          timeline: mergeTimeline(view.timeline, received, { hasOlder: older }),
        });
        if (failed) return;
      }
    })().then(
      () => {
        if (current()) set({ ...view, loadingOlder: false });
      },
      () => {
        if (current()) set({ ...view, loadingOlder: false });
      },
    );
  }

  if (!view.timeline.loaded) source.fetchTimeline(session).then(hold, () => {});

  return {
    getView: () => view,
    isCurrent(timeline) {
      if (closed || timeline !== view.timeline) return false;
      for (const item of queue.values()) {
        const held = timeline.versions.get(item.id);
        if (!held || held.rev < item.rev) return false;
      }
      return true;
    },
    latest(id) {
      const held = view.timeline.versions.get(id);
      const pending = queue.get(id);
      return pending && (!held || pending.rev > held.rev) ? pending : held;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    loadOlder(from = view.timeline.from) {
      if (from === view.timeline.gap?.tail) loadTo(from - 1, undefined, true);
      else if (view.timeline.hasOlder) loadTo(view.timeline.from - 1);
    },
    loadRequest(seq) {
      const { timeline, reloads } = view;
      if (closed || [...timeline.versions.values()].some((item) => item.seq === seq)) return;
      void (async () => {
        let before = timeline.gap?.tail ?? timeline.from;
        while (seq < before) {
          const page = await source.fetchTimeline(session, before);
          if (closed || view.reloads !== reloads) return;
          const current = view.timeline;
          const adjacent = seq + 1 === before && before === current.from;
          const items = adjacent
            ? page.items
            : page.items.filter((item) => item.kind === "request");
          if (items.length > 0)
            set({
              ...view,
              timeline: mergeTimeline(current, items, adjacent ? page : undefined),
            });
          const first = page.items[0]?.seq;
          if (!page.hasOlder || first === undefined || first >= before) return;
          before = first;
        }
      })().catch(() => {});
    },
    loadAll,
    loadTo,
    loadNewer,
    returnToLatest,
    close() {
      closed = true;
      unsubscribe();
      queue.clear();
      notices.clear();
      cancelFrame?.();
      listeners.clear();
    },
  };
}

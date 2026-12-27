import type { SessionSource } from "../sessions";
import { emptyTimeline, mergeTimeline, type HeldTimeline } from "./merge";
import { outcomeLabels, pageSize, type TimelineItem, type TimelinePage } from "./model";

/*
  It subscribes to the live stream first and then fetches the newest page, unless the source still
  holds it, so nothing written in between is lost.
*/

export interface FeedView {
  timeline: HeldTimeline;
  loadingOlder: boolean;
  reloads: number;
}

export interface Feed {
  getView(): FeedView;
  /** Includes revisions waiting to be merged. */
  latest(id: string): TimelineItem | undefined;
  subscribe(listener: () => void): () => void;
  /** Fetches the page before the oldest loaded item, unless one is running or none is older. */
  loadOlder(): void;
  /**
    Fetches every older item, several pages at once, unless a fetch is running or none is older.
    A page that fails stops it with what arrived so far kept.
  */
  loadAll(): void;
  /** As `loadAll`, until the item at `seq` is loaded. Returns whether a fetch started. */
  loadTo(seq: number): boolean;
  close(): void;
}

export interface FeedOptions {
  /** Called with the text to announce when a reply finishes, a turn ends early or a command fails. */
  announce?: (text: string) => void;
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

function announcement(item: TimelineItem, previous?: TimelineItem) {
  if (
    item.kind === "agent" &&
    !item.streaming &&
    (!previous || previous.kind !== "agent" || previous.streaming)
  ) {
    return `${item.author} replied`;
  } else if (item.kind === "turn-end" && !previous) {
    return outcomeLabels[item.outcome];
  } else if (
    item.kind === "tool" &&
    item.tool.kind === "command" &&
    item.status === "failed" &&
    (!previous || previous.kind !== "tool" || previous.status !== "failed")
  ) {
    return "Command failed";
  }
  return null;
}

export function announcements(
  before: ReadonlyMap<string, TimelineItem>,
  received: readonly TimelineItem[],
): string[] {
  const said = new Set<string>();
  const texts: string[] = [];
  for (const item of received) {
    if (said.has(item.id)) continue;
    const previous = before.get(item.id);
    if (previous && previous.rev >= item.rev) continue;
    const text = announcement(item, previous);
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
  { announce, frame = animationFrame }: FeedOptions = {},
): Feed {
  let view: FeedView = { timeline: emptyTimeline, loadingOlder: false, reloads: 0 };
  let closed = false;
  const queue = new Map<string, TimelineItem>();
  const notices = new Map<string, TimelineItem>();
  let cancelFrame: (() => void) | null = null;
  const listeners = new Set<() => void>();

  function set(next: FeedView) {
    if (closed || next === view) return;
    view = next;
    for (const listener of listeners) listener();
  }

  function flush() {
    cancelFrame = null;
    const received = [...queue.values()];
    queue.clear();
    const texts = announcements(view.timeline.versions, [...notices.values()]);
    notices.clear();
    const timeline = mergeTimeline(view.timeline, received);
    if (timeline !== view.timeline) set({ ...view, timeline });
    if (announce) for (const text of texts) announce(text);
  }

  function hold(page: TimelinePage) {
    if (closed || view.reloads > 0) return;
    set({ ...view, timeline: mergeTimeline(view.timeline, page.items, page) });
  }

  const unsubscribe = source.subscribeTimeline(session, {
    item(item) {
      if (closed) return;
      const pending = queue.get(item.id);
      if (!pending || pending.rev < item.rev) queue.set(item.id, item);
      if (announce && announcement(item)) {
        const notice = notices.get(item.id);
        if (!notice || notice.rev < item.rev) notices.set(item.id, item);
      }
      cancelFrame ??= frame(flush);
    },
    held: hold,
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

  function loadDown(to: number) {
    const { timeline, loadingOlder, reloads } = view;
    if (closed || loadingOlder || !timeline.loaded || !timeline.hasOlder || timeline.from <= to)
      return false;
    set({ ...view, loadingOlder: true });
    const current = () => !closed && view.reloads === reloads;
    void (async () => {
      let covered = view.timeline.from;
      let older = true;
      while (older && covered > to && current()) {
        const befores: number[] = [];
        for (
          let before = covered;
          before > Math.max(1, to) && befores.length < pagesAtOnce;
          before -= pageSize
        )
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
    return true;
  }

  if (!view.timeline.loaded) source.fetchTimeline(session).then(hold, () => {});

  return {
    getView: () => view,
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
    loadOlder() {
      const { timeline, loadingOlder } = view;
      if (closed || loadingOlder || !timeline.loaded || !timeline.hasOlder) return;
      set({ ...view, loadingOlder: true });
      const { reloads } = view;
      source.fetchTimeline(session, timeline.from).then(
        (page) => {
          if (view.reloads !== reloads) return;
          set({
            ...view,
            timeline: mergeTimeline(view.timeline, page.items, page),
            loadingOlder: false,
          });
        },
        () => {
          if (view.reloads === reloads) set({ ...view, loadingOlder: false });
        },
      );
    },
    loadAll: () => loadDown(0),
    loadTo: loadDown,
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

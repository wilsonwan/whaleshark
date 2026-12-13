import type { SessionSource } from "../sessions/data";
import { emptyTimeline, mergeTimeline, type HeldTimeline } from "./merge";
import { outcomeLabels, type TimelineItem } from "./model";

/*
  One open session's timeline, read through the data interface. It subscribes to the live
  stream first and then fetches the newest page, so nothing written in between is lost.
  Versions from the stream are merged at most once per animation frame.
*/

export interface FeedView {
  timeline: HeldTimeline;
  /** Whether a page of older items is being fetched. */
  loadingOlder: boolean;
  reloads: number;
}

export interface Feed {
  getView(): FeedView;
  /** Includes revisions waiting for the next animation frame. */
  latest(id: string): TimelineItem | undefined;
  subscribe(listener: () => void): () => void;
  /** Fetches the page before the oldest loaded item, unless one is running or none is older. */
  loadOlder(): void;
  close(): void;
}

export interface FeedOptions {
  /** Called with the text to announce when a reply finishes, a turn ends early or a command fails. */
  announce?: (text: string) => void;
  /** Runs a callback on the next animation frame. Returns a way to cancel it. */
  frame?: (callback: () => void) => () => void;
}

function animationFrame(callback: () => void) {
  const id = requestAnimationFrame(callback);
  return () => cancelAnimationFrame(id);
}

/** What the live region says about versions from the stream, given the versions held before. */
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
    let text: string | null = null;
    if (
      item.kind === "agent" &&
      !item.streaming &&
      (!previous || previous.kind !== "agent" || previous.streaming)
    ) {
      text = `${item.author} replied`;
    } else if (item.kind === "turn-end" && !previous) {
      text = outcomeLabels[item.outcome];
    } else if (
      item.kind === "tool" &&
      item.tool.kind === "command" &&
      item.status === "failed" &&
      (!previous || previous.kind !== "tool" || previous.status !== "failed")
    ) {
      text = "Command failed";
    }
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
  let queue: TimelineItem[] = [];
  let cancelFrame: (() => void) | null = null;
  const listeners = new Set<() => void>();

  function set(next: FeedView) {
    if (closed || next === view) return;
    view = next;
    for (const listener of listeners) listener();
  }

  function flush() {
    cancelFrame = null;
    const received = queue;
    queue = [];
    const before = view.timeline.versions;
    const timeline = mergeTimeline(view.timeline, received);
    if (timeline !== view.timeline) set({ ...view, timeline });
    if (announce) for (const text of announcements(before, received)) announce(text);
  }

  const unsubscribe = source.subscribeTimeline(session, {
    item(item) {
      if (closed) return;
      queue.push(item);
      cancelFrame ??= frame(flush);
    },
    reload(page) {
      if (closed) return;
      queue = [];
      cancelFrame?.();
      cancelFrame = null;
      set({
        timeline: mergeTimeline(emptyTimeline, page.items, page),
        loadingOlder: false,
        reloads: view.reloads + 1,
      });
    },
  });

  source.fetchTimeline(session).then(
    (page) => {
      if (closed || view.reloads > 0) return;
      set({ ...view, timeline: mergeTimeline(view.timeline, page.items, page) });
    },
    () => {},
  );

  return {
    getView: () => view,
    latest(id) {
      let latest = view.timeline.versions.get(id);
      for (const item of queue) {
        if (item.id === id && (!latest || item.rev > latest.rev)) latest = item;
      }
      return latest;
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
    close() {
      closed = true;
      unsubscribe();
      cancelFrame?.();
      listeners.clear();
    },
  };
}

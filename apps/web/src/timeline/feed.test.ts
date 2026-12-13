import { describe, expect, test, vi } from "vite-plus/test";
import type { SessionSource, TimelineListener } from "../sessions/data";
import { createMockSource } from "../sessions/mock";
import { session } from "../test/sessions";
import { agentItem, turnEndItem, userItem, version } from "../test/timeline";
import { announcements, openFeed } from "./feed";
import type { TimelineItem, TimelinePage } from "./model";

/** Frames that run only when the test says so. */
function manualFrames() {
  const pending: Array<() => void> = [];
  return {
    frame: (callback: () => void) => {
      pending.push(callback);
      return () => pending.splice(pending.indexOf(callback), 1);
    },
    run: () => {
      for (const callback of pending.splice(0)) callback();
    },
    get count() {
      return pending.length;
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("a feed", () => {
  test("subscribes before it fetches, so a version written in between is not lost", async () => {
    const source = createMockSource({ projects: [], sessions: [session("a")] });
    source.write("a", { id: "u1", kind: "user", text: "Hi", time: 0 });
    const order: string[] = [];
    let written: TimelineItem | undefined;
    const spying: Pick<SessionSource, "fetchTimeline" | "subscribeTimeline"> = {
      subscribeTimeline: (id, listener) => {
        order.push("subscribe");
        return source.subscribeTimeline(id, listener);
      },
      fetchTimeline: (id, before) => {
        order.push("fetch");
        // A row written after the subscription began, before the page is read.
        written = source.write("a", {
          id: "a1",
          kind: "agent",
          author: "Codex",
          model: null,
          text: "Hello",
          streaming: false,
          time: 0,
        });
        return source.fetchTimeline(id, before);
      },
    };
    const frames = manualFrames();
    const feed = openFeed(spying, "a", { frame: frames.frame });
    await settle();
    frames.run();
    expect(order).toEqual(["subscribe", "fetch"]);
    expect(feed.getView().timeline.items.map((item) => item.id)).toEqual(["u1", "a1"]);
    expect(feed.getView().timeline.items[1]).toEqual(written);
  });

  test("merges the versions that arrive in one frame once, keeping the newest", async () => {
    const source = createMockSource({ projects: [], sessions: [session("a")] });
    const frames = manualFrames();
    const feed = openFeed(source, "a", { frame: frames.frame });
    await settle();
    const changes = vi.fn();
    feed.subscribe(changes);
    const draft = {
      id: "a1",
      kind: "agent",
      author: "Codex",
      model: null,
      streaming: true,
      time: 0,
    } as const;
    for (const text of ["O", "On", "One", "One frame"]) source.write("a", { ...draft, text });
    expect(frames.count).toBe(1);
    expect(changes).not.toHaveBeenCalled();
    frames.run();
    expect(changes).toHaveBeenCalledOnce();
    expect(feed.getView().timeline.items).toEqual([
      expect.objectContaining({ text: "One frame", rev: 4 }),
    ]);
  });

  test("closing stops the stream and drops a pending frame", async () => {
    const source = createMockSource({ projects: [], sessions: [session("a")] });
    const frames = manualFrames();
    const feed = openFeed(source, "a", { frame: frames.frame });
    await settle();
    source.write("a", { id: "u1", kind: "user", text: "Hi", time: 0 });
    feed.close();
    expect(frames.count).toBe(0);
    source.write("a", { id: "u2", kind: "user", text: "Again", time: 0 });
    expect(frames.count).toBe(0);
    expect(feed.getView().timeline.items).toEqual([]);
  });
});

function heldSource() {
  const pages: Array<{
    before?: number;
    resolve: (page: TimelinePage) => void;
    reject: (error: Error) => void;
  }> = [];
  let listener: TimelineListener | undefined;
  const source: Pick<SessionSource, "fetchTimeline" | "subscribeTimeline"> = {
    subscribeTimeline: (_, next) => {
      listener = next;
      return () => {};
    },
    fetchTimeline: (_, before) =>
      new Promise((resolve, reject) => {
        pages.push({ before, resolve, reject });
      }),
  };
  return { source, pages, listener: () => listener! };
}

test("latest ignores an older revision queued after a newer one", () => {
  const { source, listener } = heldSource();
  const feed = openFeed(source, "a", { frame: manualFrames().frame });
  const original = agentItem(1);
  const newest = version(original, 3);
  listener().item(newest);
  listener().item(version(original, 2));
  expect(feed.latest(original.id)).toBe(newest);
  feed.close();
});

const ids = (feed: ReturnType<typeof openFeed>) =>
  feed.getView().timeline.items.map((item) => item.id);

describe("a reload", () => {
  test("replaces what the feed holds and drops the versions waiting for a frame", async () => {
    const { source, listener } = heldSource();
    const frames = manualFrames();
    const feed = openFeed(source, "a", { frame: frames.frame });
    listener().item(userItem(1));
    listener().reload({ items: [userItem(8), userItem(9)], hasOlder: true });
    expect(frames.count).toBe(0);
    expect(ids(feed)).toEqual(["i8", "i9"]);
    expect(feed.getView().timeline.hasOlder).toBe(true);
    expect(feed.getView().reloads).toBe(1);
  });

  test("wins over a first page or an older page that arrives after it", async () => {
    const { source, pages, listener } = heldSource();
    const feed = openFeed(source, "a", { frame: manualFrames().frame });
    pages[0]!.resolve({ items: [userItem(5)], hasOlder: true });
    await settle();
    feed.loadOlder();
    expect(feed.getView().loadingOlder).toBe(true);
    listener().reload({ items: [userItem(9)], hasOlder: false });
    pages[1]!.resolve({ items: [userItem(4)], hasOlder: false });
    await settle();
    expect(ids(feed)).toEqual(["i9"]);
    expect(feed.getView().loadingOlder).toBe(false);

    const late = heldSource();
    const lateFeed = openFeed(late.source, "a", { frame: manualFrames().frame });
    late.listener().reload({ items: [userItem(9)], hasOlder: false });
    late.pages[0]!.resolve({ items: [userItem(5)], hasOlder: true });
    await settle();
    expect(ids(lateFeed)).toEqual(["i9"]);
  });

  test("an older page that fails after it leaves a newer load of older items running", async () => {
    const { source, pages, listener } = heldSource();
    const feed = openFeed(source, "a", { frame: manualFrames().frame });
    pages[0]!.resolve({ items: [userItem(5)], hasOlder: true });
    await settle();
    feed.loadOlder();
    listener().reload({ items: [userItem(9)], hasOlder: true });
    feed.loadOlder();
    pages[1]!.reject(new Error("The connection was lost"));
    await settle();
    expect(feed.getView().loadingOlder).toBe(true);
    expect(pages.map((page) => page.before)).toEqual([undefined, 5, 9]);
  });
});

describe("announcements", () => {
  const streaming = agentItem(2, "Hel", { streaming: true, author: "Codex" });
  const before = new Map<string, TimelineItem>([["i2", streaming]]);

  test("say once that an agent replied when its message stops streaming", () => {
    expect(announcements(before, [version(streaming, 3, { text: "Hello" })])).toEqual([]);
    expect(
      announcements(before, [
        version(streaming, 3, { text: "Hello" }),
        version(streaming, 4, { text: "Hello there", streaming: false }),
      ]),
    ).toEqual(["Codex replied"]);
  });

  test("say the outcome when a turn ends early", () => {
    expect(
      announcements(new Map(), [
        turnEndItem(5, "stopped"),
        turnEndItem(6, "interrupted"),
        turnEndItem(7, "failed"),
      ]),
    ).toEqual(["Stopped", "Interrupted", "Failed"]);
  });

  test("say nothing for a user message, or for a version already held", () => {
    expect(announcements(new Map(), [userItem(1)])).toEqual([]);
    const done = version(streaming, 4, { streaming: false });
    expect(announcements(new Map([["i2", done]]), [done])).toEqual([]);
  });
});

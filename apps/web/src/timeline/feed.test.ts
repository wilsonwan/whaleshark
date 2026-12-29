import { describe, expect, test, vi } from "vite-plus/test";
import type { SessionSource, TimelineListener } from "../sessions";
import { createMockSource } from "../sessions/mock";
import { session } from "../test/sessions";
import { agentItem, turnEndItem, userItem, version } from "../test/timeline";
import { announcements, openFeed } from "./feed";
import { pageSize, type AgentSwitch, type TimelineItem, type TimelinePage } from "./model";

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
    const before = feed.getView().timeline;
    for (const text of ["O", "On", "One", "One frame"]) source.write("a", { ...draft, text });
    expect(frames.count).toBe(1);
    expect(changes).not.toHaveBeenCalled();
    expect(feed.isCurrent(before)).toBe(false);
    frames.run();
    expect(feed.isCurrent(before)).toBe(false);
    expect(feed.isCurrent(feed.getView().timeline)).toBe(true);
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

function heldSource(cached?: TimelinePage) {
  const pages: Array<{
    before?: number;
    resolve: (page: TimelinePage) => void;
    reject: (error: Error) => void;
  }> = [];
  let listener: TimelineListener | undefined;
  const source: Pick<SessionSource, "fetchTimeline" | "subscribeTimeline"> = {
    subscribeTimeline: (_, next) => {
      listener = next;
      if (cached) next.held?.(cached);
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

test("a conversation the source still holds shows at once and is not fetched", () => {
  const { source, pages } = heldSource({ items: [userItem(3)], hasOlder: true });
  const feed = openFeed(source, "a", { frame: manualFrames().frame });
  expect(ids(feed)).toEqual(["i3"]);
  expect(pages).toEqual([]);
  feed.loadOlder();
  expect(pages).toEqual([expect.objectContaining({ before: 3 })]);
});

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

describe("loading every older item", () => {
  function storedSource(seqs: readonly number[], short: ReadonlyMap<number, number> = new Map()) {
    const stored = seqs.map((seq) => userItem(seq));
    const asked: (number | undefined)[] = [];
    let waiting = 0;
    let most = 0;
    const source: Pick<SessionSource, "fetchTimeline" | "subscribeTimeline"> = {
      subscribeTimeline: () => () => {},
      fetchTimeline: async (_id, before = Infinity) => {
        asked.push(Number.isFinite(before) ? before : undefined);
        most = Math.max(most, ++waiting);
        await settle();
        waiting--;
        const below = stored.filter((item) => item.seq < before);
        const items = below.slice(-(short.get(before) ?? pageSize));
        return { items, hasOlder: items.length < below.length };
      },
    };
    return { source, asked, most: () => most };
  }

  const loadAll = async (feed: ReturnType<typeof openFeed>) => {
    await settle();
    feed.loadAll();
    while (feed.getView().loadingOlder) await settle();
  };

  test("fetches several pages at once and holds every item once, in order", async () => {
    const seqs = Array.from({ length: 1000 }, (_, index) => index + 1);
    const { source, most } = storedSource(seqs);
    const feed = openFeed(source, "a", { frame: manualFrames().frame });
    await loadAll(feed);
    expect(feed.getView().timeline.items.map((item) => item.seq)).toEqual(seqs);
    expect(feed.getView().timeline.hasOlder).toBe(false);
    expect(most()).toBe(8);
  });

  test("returning to latest cancels the first jump before history arrives", async () => {
    const { source, pages } = heldSource();
    const feed = openFeed(source, "a");
    pages[0]!.resolve({ items: [userItem(200)], hasOlder: true });
    await settle();
    feed.loadTo(40);
    expect(pages[1]!.before).toBe(41);
    feed.returnToLatest();
    pages[1]!.resolve({ items: [userItem(40)], hasOlder: true });
    await settle();
    expect(ids(feed)).toEqual(["i200"]);
    expect(feed.getView().loadingOlder).toBe(false);
  });

  test("loading older messages keeps a failed forward page available for retry", async () => {
    const { source, pages } = heldSource();
    const feed = openFeed(source, "a");
    pages[0]!.resolve({ items: [userItem(200)], hasOlder: true });
    await settle();
    feed.loadTo(60);
    pages[1]!.resolve({ items: [userItem(60)], hasOlder: true });
    await settle();
    feed.loadNewer();
    pages[2]!.reject(new Error("Offline"));
    await settle();
    expect(feed.getView().retryNewer).toBeDefined();
    feed.loadOlder();
    pages[3]!.resolve({ items: [userItem(59)], hasOlder: true });
    await settle();
    feed.getView().retryNewer?.();
    expect(pages.map((page) => page.before)).toEqual([undefined, 61, 111, 60, 111]);
    pages[4]!.resolve({ items: [userItem(61)], hasOlder: true });
    await settle();
    expect(feed.getView().retryNewer).toBeUndefined();
    expect(ids(feed)).toEqual(["i59", "i60", "i61"]);
  });

  test("opens a distant result directly and reads both ways across sparse history", async () => {
    const seqs = Array.from({ length: 3000 }, (_, index) => index * 3 + 1);
    const { source, asked } = storedSource(seqs, new Map([[232, 3]]));
    const feed = openFeed(source, "a");
    await settle();
    feed.loadTo(181);
    while (feed.getView().loadingOlder) await settle();
    expect(asked.length).toBeLessThanOrEqual(3);
    expect(feed.getView().timeline.items.some((item) => item.seq === 181)).toBe(true);
    feed.loadOlder();
    while (feed.getView().loadingOlder) await settle();
    expect(feed.getView().timeline.items[0]?.seq).toBe(1);
    for (let i = 0; feed.getView().timeline.gap && i < 300; i++) {
      feed.loadNewer();
      while (feed.getView().loadingOlder) await settle();
    }
    expect(feed.getView().timeline.items.map((item) => item.seq)).toEqual(seqs);
  });

  test("a nearby jump still reaches its item when pages are cut short", async () => {
    const seqs = Array.from({ length: 100 }, (_, index) => index + 1);
    const { source, asked } = storedSource(seqs, new Map(seqs.map((seq) => [seq, 1])));
    const feed = openFeed(source, "a");
    await settle();
    feed.loadTo(10);
    while (feed.getView().loadingOlder) await settle();
    expect(asked.length).toBeLessThanOrEqual(3);
    expect(feed.getView().timeline.items.some((item) => item.seq === 10)).toBe(true);
  });

  test("loads down to one item and no further", async () => {
    const seqs = Array.from({ length: 1000 }, (_, index) => index + 1);
    const { source, asked } = storedSource(seqs);
    const feed = openFeed(source, "a", { frame: manualFrames().frame });
    await settle();
    feed.loadTo(790);
    while (feed.getView().loadingOlder) await settle();
    expect(feed.getView().timeline.items[0]!.seq).toBe(741);
    expect(feed.getView().timeline.items.at(-1)!.seq).toBe(790);
    expect(feed.getView().timeline.hasOlder).toBe(true);
    expect(asked).toEqual([undefined, 791]);
  });

  test("a page cut short or a gap in the numbers leaves nothing out", async () => {
    const gaps = Array.from({ length: 600 }, (_, index) => index * 3 + 1);
    const gapped = openFeed(storedSource(gaps).source, "a", { frame: manualFrames().frame });
    await loadAll(gapped);
    expect(gapped.getView().timeline.items.map((item) => item.seq)).toEqual(gaps);

    const seqs = Array.from({ length: 600 }, (_, index) => index + 1);
    const { source, asked } = storedSource(seqs, new Map([[501, 7]]));
    const feed = openFeed(source, "a", { frame: manualFrames().frame });
    await loadAll(feed);
    expect(feed.getView().timeline.items.map((item) => item.seq)).toEqual(seqs);
    expect(asked.slice(0, 4)).toEqual([undefined, 551, 501, 451]);
    expect(asked).toContain(494);
  });

  test("a failed page stops it, keeps what arrived, and it can go on", async () => {
    const seqs = Array.from({ length: 500 }, (_, index) => index + 1);
    const stored = storedSource(seqs);
    let fail = true;
    const source: typeof stored.source = {
      ...stored.source,
      fetchTimeline: (id, before) =>
        before !== undefined && before < 300 && fail
          ? Promise.reject(new Error("The connection was lost"))
          : stored.source.fetchTimeline(id, before),
    };
    const feed = openFeed(source, "a", { frame: manualFrames().frame });
    await loadAll(feed);
    expect(feed.getView().timeline.hasOlder).toBe(true);
    expect(feed.getView().timeline.items[0]!.seq).toBe(251);
    fail = false;
    await loadAll(feed);
    expect(feed.getView().timeline.items.map((item) => item.seq)).toEqual(seqs);
  });
});

describe("announcements", () => {
  const streaming = agentItem(2, "Hel", { streaming: true, author: "Codex" });
  const before = new Map<string, TimelineItem>([["i2", streaming]]);

  const switched = (seq: number, from: string, to: string): AgentSwitch => ({
    kind: "agent-switch",
    id: "switch" + seq,
    seq,
    rev: seq,
    time: 0,
    from: { id: from, name: "Same name" },
    to: { id: to, name: "Same name" },
    handover: "Continue",
    leftOut: 0,
  });

  function speakingFeed(cached?: TimelinePage) {
    const { source, listener, pages } = heldSource(cached);
    const frames = manualFrames();
    const announce = vi.fn();
    const names = new Map([
      ["first", "Gardener"],
      ["second", "Keeper"],
    ]);
    const feed = openFeed(source, "a", {
      frame: frames.frame,
      announce,
      agentNames: () => ({ current: "second", look: (id) => ({ name: names.get(id) }) }),
    });
    return { feed, listener: listener(), pages, frames, announce };
  }

  test("a partial catch-up cannot identify the writer from the session alone", () => {
    const { feed, listener, frames, announce } = speakingFeed({
      items: [streaming],
      hasOlder: false,
    });
    listener.item(version(streaming, 3, { streaming: false }));
    frames.run();
    expect(announce.mock.calls).toEqual([[`${streaming.author} replied`]]);
    expect(feed.getView().catchingUp).toBe(true);
    listener.item(switched(4, "first", "second"));
    listener.item(agentItem(5));
    frames.run();
    expect(announce).toHaveBeenLastCalledWith("Keeper replied");
    listener.caughtUp?.();
    expect(feed.getView().catchingUp).toBe(false);
    expect(announce.mock.calls).toEqual([[`${streaming.author} replied`], ["Keeper replied"]]);
    feed.close();
  });

  test("use the original positions of replies and switches even when they arrive together", () => {
    const { feed, listener, frames, announce } = speakingFeed();
    listener.reload({ items: [streaming], hasOlder: false });
    const done = version(streaming, 7, { streaming: false });
    listener.item(done);
    listener.item(agentItem(4, "Next", { author: streaming.author }));
    listener.item(agentItem(6, "Last", { author: "Stored author" }));
    listener.item(switched(5, "second", "third"));
    listener.item(switched(3, "first", "second"));
    expect(announce).not.toHaveBeenCalled();
    frames.run();
    expect(announce.mock.calls).toEqual([
      ["Gardener replied"],
      ["Keeper replied"],
      ["Stored author replied"],
    ]);
    listener.item(done);
    listener.item(version(done, 8));
    frames.run();
    expect(announce).toHaveBeenCalledTimes(3);
    feed.close();
  });

  test("identify replies connected to the stream while the first page is still on its way", async () => {
    const { feed, listener, pages, frames, announce } = speakingFeed();
    const justBefore = agentItem(6, "Just before the stream", { streaming: true });
    listener.item(agentItem(7));
    listener.item(switched(8, "first", "second"));
    listener.item(agentItem(9));
    listener.item(version(streaming, 10, { streaming: false }));
    listener.item(version(justBefore, 11, { streaming: false }));
    frames.run();
    expect(announce.mock.calls).toEqual([
      ["Gardener replied"],
      ["Keeper replied"],
      [`${streaming.author} replied`],
      ["Gardener replied"],
    ]);
    pages[0]!.resolve({ items: [streaming, justBefore], hasOlder: false });
    await settle();
    expect(announce).toHaveBeenCalledTimes(4);
    feed.close();
  });

  test("use the stored author across a gap and still identify live replies on its far side", async () => {
    const { feed, listener, pages, frames, announce } = speakingFeed();
    listener.reload({ items: [switched(100, "second", "first")], hasOlder: true });
    feed.loadTo(2);
    pages[1]!.resolve({ items: [streaming], hasOlder: false });
    await settle();
    expect(announce).not.toHaveBeenCalled();
    listener.item(version(streaming, 101, { streaming: false }));
    listener.item(agentItem(50, "Held", { author: "Unknown", rev: 102 }));
    listener.item(agentItem(103));
    frames.run();
    expect(announce.mock.calls).toEqual([
      [`${streaming.author} replied`],
      ["Unknown replied"],
      ["Gardener replied"],
    ]);
    feed.close();
  });

  test("use a switch within an older page without carrying it across the gap", async () => {
    const { feed, listener, pages, frames, announce } = speakingFeed();
    listener.reload({ items: [userItem(100)], hasOlder: true });
    feed.loadTo(4);
    const later = agentItem(4, "Starting", { streaming: true });
    pages[1]!.resolve({
      items: [streaming, switched(3, "second", "first"), later],
      hasOlder: false,
    });
    await settle();
    listener.item(version(streaming, 101, { streaming: false }));
    listener.item(version(later, 102, { streaming: false }));
    listener.item(agentItem(103));
    frames.run();
    expect(announce.mock.calls).toEqual([
      ["Keeper replied"],
      ["Gardener replied"],
      ["Keeper replied"],
    ]);
    feed.close();
  });

  test.each([
    [90, "Gardener replied"],
    [93, "Original replied"],
  ] as const)(
    "use a remembered switch only if the page starting at %i reaches the reply",
    async (from, expected) => {
      const { feed, listener, pages, frames, announce } = speakingFeed();
      const reply = agentItem(90, "Earlier", { author: "Original", streaming: true });
      listener.reload({ items: [userItem(200)], hasOlder: true });
      feed.loadTo(95);
      pages[1]!.resolve({
        items: [from === reply.seq ? reply : userItem(from), switched(95, "first", "second")],
        hasOlder: true,
      });
      await settle();
      feed.returnToLatest();
      feed.loadTo(90);
      pages[2]!.resolve({ items: [reply], hasOlder: true });
      await settle();
      expect(announce).not.toHaveBeenCalled();
      listener.item(version(reply, 201, { streaming: false }));
      frames.run();
      expect(announce.mock.calls).toEqual([[expected]]);
      feed.close();
    },
  );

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

test("a suspended frame only has to read the newest revision per item", () => {
  const { source, listener } = heldSource();
  const frames = manualFrames();
  const announce = vi.fn();
  const feed = openFeed(source, "a", { frame: frames.frame, announce });
  const read = new Set<number>();
  for (let rev = 1; rev <= 2000; rev++) {
    listener().item({
      ...agentItem(1, "Reply", { rev, streaming: true }),
      get id() {
        read.add(rev);
        return "i1";
      },
    });
  }
  read.clear();
  expect(feed.latest("i1")?.rev).toBe(2000);
  frames.run();
  expect(read.size).toBeLessThanOrEqual(1);
  listener().item(agentItem(1, "Done", { rev: 2001 }));
  listener().item(agentItem(1, "Again", { rev: 2002, streaming: true }));
  frames.run();
  expect(announce.mock.calls).toEqual([["Claude Code replied"]]);
  expect(feed.latest("i1")?.rev).toBe(2002);
  feed.close();
});

test("a stalled animation frame still delivers the pending items", () => {
  vi.useFakeTimers();
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  try {
    const { source, listener } = heldSource();
    const feed = openFeed(source, "a");
    listener().item(userItem(1));
    vi.advanceTimersByTime(1000);
    expect(feed.getView().timeline.versions.get("i1")).toEqual(userItem(1));
    feed.close();
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

import { describe, expect, test } from "vite-plus/test";
import { agentItem, userItem, version } from "../test/timeline";
import { emptyTimeline, mergeTimeline } from "./merge";

const seqs = (timeline: { items: readonly { seq: number }[] }) =>
  timeline.items.map((item) => item.seq);

describe("merging a timeline", () => {
  test("shows a page's items in seq order, and knows whether older ones exist", () => {
    const timeline = mergeTimeline(emptyTimeline, [userItem(7), userItem(5), agentItem(6)], {
      hasOlder: true,
    });
    expect(seqs(timeline)).toEqual([5, 6, 7]);
    expect(timeline).toMatchObject({ from: 5, hasOlder: true, loaded: true });
  });

  test("items from the stream are placed by seq, wherever they arrive", () => {
    let timeline = mergeTimeline(emptyTimeline, [userItem(5), agentItem(6)], { hasOlder: false });
    timeline = mergeTimeline(timeline, [userItem(9)]);
    timeline = mergeTimeline(timeline, [agentItem(8), userItem(7)]);
    expect(seqs(timeline)).toEqual([5, 6, 7, 8, 9]);
  });

  test.each(["stream", "page"] as const)(
    "from the %s, a higher rev replaces a version, and a lower or equal rev is ignored",
    (from) => {
      const page = from === "page" ? { hasOlder: false } : undefined;
      const message = agentItem(2, "Hel", { streaming: true });
      let timeline = mergeTimeline(emptyTimeline, [userItem(1), version(message, 4)], {
        hasOlder: false,
      });
      timeline = mergeTimeline(timeline, [version(message, 6, { text: "Hello" })], page);
      expect(timeline.items[1]).toMatchObject({ rev: 6, text: "Hello" });
      const same = mergeTimeline(timeline, [version(message, 6, { text: "Other" })], page);
      const older = mergeTimeline(timeline, [version(message, 5, { text: "He" })], page);
      expect(same.items[1]).toMatchObject({ rev: 6, text: "Hello" });
      expect(older.items[1]).toMatchObject({ rev: 6, text: "Hello" });
    },
  );

  test("a page holding an older version of an item the stream updated keeps the stream's", () => {
    const message = agentItem(60, "Hel", { streaming: true });
    let timeline = mergeTimeline(emptyTimeline, [version(message, 70, { text: "Hello" })]);
    timeline = mergeTimeline(timeline, [userItem(59), version(message, 65)], { hasOlder: true });
    expect(timeline.items.map((item) => item.rev)).toEqual([59, 70]);
  });

  test("a version older than the loaded pages is held until its page loads", () => {
    let timeline = mergeTimeline(emptyTimeline, [userItem(50), agentItem(51)], { hasOlder: true });
    timeline = mergeTimeline(timeline, [version(agentItem(10, "Old"), 52, { text: "Edited" })]);
    expect(seqs(timeline)).toEqual([50, 51]);
    timeline = mergeTimeline(timeline, [userItem(9), agentItem(10, "Old"), userItem(11)], {
      hasOlder: false,
    });
    expect(seqs(timeline)).toEqual([9, 10, 11, 50, 51]);
    expect(timeline.items[1]).toMatchObject({ rev: 52, text: "Edited" });
    expect(timeline.hasOlder).toBe(false);
  });

  test("an item from the stream before the first page is shown once the page arrives", () => {
    let timeline = mergeTimeline(emptyTimeline, [userItem(12)]);
    expect(timeline.items).toEqual([]);
    timeline = mergeTimeline(timeline, [userItem(10), agentItem(11)], { hasOlder: false });
    expect(seqs(timeline)).toEqual([10, 11, 12]);
  });

  test("two versions of one item in one batch keep only the newest", () => {
    const message = agentItem(2, "A", { streaming: true });
    const timeline = mergeTimeline(mergeTimeline(emptyTimeline, [message], { hasOlder: false }), [
      version(message, 4, { text: "AB" }),
      version(message, 5, { text: "ABC" }),
    ]);
    expect(timeline.items).toEqual([version(message, 5, { text: "ABC" })]);
  });

  test("nothing new returns the same timeline, and unchanged items keep their identity", () => {
    const first = userItem(1);
    const timeline = mergeTimeline(emptyTimeline, [first, agentItem(2)], { hasOlder: false });
    expect(mergeTimeline(timeline, [first])).toBe(timeline);
    const next = mergeTimeline(timeline, [version(agentItem(2), 3, { text: "Changed" })]);
    expect(next.items[0]).toBe(first);
  });
});

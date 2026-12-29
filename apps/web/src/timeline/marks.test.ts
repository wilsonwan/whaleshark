import { expect, test } from "vite-plus/test";
import { agentItem, toolItem, userItem } from "../test/timeline";
import { conversationRows } from "./conversation-rows";
import type { TimelineItem } from "./model";
import { dayTime } from "./time";

const minute = 60 * 1000;
const at = (day: number, hours: number, minutes = 0) =>
  new Date(2026, 2, day, hours, minutes).getTime();

interface Given {
  earlier?: readonly TimelineItem[];
  hasOlder?: boolean;
  seen?: number | null;
}

/** The place of each marked row, with what stands above it. */
function marks(
  items: readonly TimelineItem[],
  { earlier = [], hasOlder = false, seen = null }: Given = {},
) {
  const rows = conversationRows({
    items,
    mode: "Balanced",
    active: false,
    moments: { earlier, hasOlder, seen },
  });
  return rows.flatMap((row) => {
    if ((row.kind !== "entry" && row.kind !== "news") || !row.mark) return [];
    const first = row.kind === "news" ? row.rows[0] : row;
    const seq = first?.kind === "entry" ? first.item.seq : null;
    return [[seq, row.mark.time ?? null, row.mark.isNew ?? false]];
  });
}

const line = (seq: number, time: number, act = "started") =>
  ({
    id: `i${seq}`,
    kind: "threads",
    seq,
    rev: seq,
    time,
    act,
    threads: [{ id: "a", session: null, title: "A" }],
  }) as TimelineItem;
const news = (seq: number, time: number) =>
  userItem(seq, "News", {
    time,
    turn: { model: null, effort: null },
    automatic: "mission",
    news: { reported: 1, merged: 0, decided: 0 },
  });

test("a pause of an hour brings the time, and one of 59 minutes does not", () => {
  const start = at(18, 9);
  const later = (pause: number) => [
    userItem(1, "One", { time: start }),
    agentItem(2, "Two", { time: start + pause * minute }),
  ];
  expect(marks(later(59))).toEqual([[1, start, false]]);
  expect(marks(later(60))).toEqual([
    [1, start, false],
    [2, start + 60 * minute, false],
  ]);
});

test("the first message of a day has its time, however short the pause is", () => {
  const items = [
    userItem(1, "One", { time: at(17, 23, 59) }),
    agentItem(2, "Two", { time: at(18, 0, 1) }),
    agentItem(3, "Three", { time: at(18, 0, 2) }),
  ];
  expect(marks(items)).toEqual([
    [1, at(17, 23, 59), false],
    [2, at(18, 0, 1), false],
  ]);
});

test("steps, lines of threads and empty messages are no messages", () => {
  const start = at(18, 9);
  const items = [
    userItem(1, "One", { time: start }),
    line(2, start + 70 * minute, "put-aside"),
    toolItem(3, { kind: "command", command: "ls" } as never, "done", {
      time: start + 75 * minute,
    }),
    agentItem(4, "", { time: start + 76 * minute }),
    news(5, start + 80 * minute),
    news(6, start + 170 * minute),
    agentItem(7, "Two", { time: start + 175 * minute }),
  ];
  expect(marks(items)).toEqual([
    [1, start, false],
    [5, start + 80 * minute, false],
  ]);
});

test("the first message has its time only when what is before it is known", () => {
  const items = [userItem(5, "One", { time: at(18, 9) })];
  expect(marks(items, { hasOlder: true })).toEqual([]);
  expect(marks(items)).toHaveLength(1);
  const before = (time: number) => ({ earlier: [agentItem(4, "Zero", { time })], hasOlder: true });
  expect(marks(items, before(at(18, 8, 30)))).toEqual([]);
  expect(marks(items, before(at(17, 23)))).toHaveLength(1);
});

test("New stands above the first thing that the person has not seen", () => {
  const time = at(18, 9);
  const items = [
    userItem(1, "One", { time }),
    agentItem(2, "Two", { time }),
    userItem(3, "Three", { time }),
    toolItem(4, { kind: "command", command: "ls" } as never, "done", { time }),
    agentItem(5, "Four", { time }),
  ];
  const isNew = (given: Given) => marks(items, given).flatMap(([seq, , New]) => (New ? [seq] : []));
  expect(isNew({ seen: null })).toEqual([]);
  expect(isNew({ seen: 1 })).toEqual([2]);
  expect(isNew({ seen: 2 })).toEqual([5]);
  expect(isNew({ seen: 5 })).toEqual([]);
  expect(marks([news(1, time), line(2, time, "put-aside")], { seen: 1 })).toEqual([
    [1, time, false],
    [2, null, true],
  ]);
  expect(marks([news(1, time)], { seen: 0 })).toEqual([[1, time, true]]);
});

test("a time says the day in the words of today", () => {
  const now = at(18, 0);
  expect(dayTime(at(18, 11, 39), now)).toBe("Today, 11:39");
  expect(dayTime(at(17, 18, 2), now)).toBe("Yesterday, 18:02");
  expect(dayTime(at(12, 9, 15), now)).toBe("12 March, 09:15");
  expect(dayTime(new Date(2025, 11, 31, 23, 5).getTime(), now)).toBe("31 December 2025, 23:05");
  expect(dayTime(new Date(2025, 11, 31, 23, 5).getTime(), new Date(2026, 0, 1).getTime())).toBe(
    "Yesterday, 23:05",
  );
});

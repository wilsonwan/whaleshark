import { expect, test } from "vite-plus/test";
import { listedProject } from "../test/listed-project";
import { countText, sidebarRows, signOf, withOrder } from "./sidebar-rows";
import type { ListedProject } from "./use";

type Fields = Parameters<typeof listedProject>[1];
const many = (count: number, fields: (index: number) => Fields = () => ({})) =>
  Array.from({ length: count }, (_, index) => listedProject(`p${index}`, fields(index)));
const names = (rows: readonly ListedProject[]) => rows.map(({ key }) => key).join(" ");

test.each<[string, ListedProject[], string[], string | undefined, string]>([
  ["ten projects give the eight made last", many(10), [], undefined, "p0 p1 p2 p3 p4 p5 p6 p7"],
  [
    "pinned ones stand first",
    many(10, (index) => ({ pinnedAt: index > 7 ? index : null })),
    [],
    undefined,
    "p9 p8 p0 p1 p2 p3 p4 p5",
  ],
  [
    "more than eight are pinned",
    many(12, (index) => ({ pinnedAt: index < 10 ? 1 : null })),
    [],
    undefined,
    "p0 p1 p2 p3 p4 p5 p6 p7 p8 p9",
  ],
  [
    "old ones that wait, are unread or open come after eight",
    many(14, (index) => ({ needsYou: index === 9 ? 1 : 0, unread: index === 11 })),
    [],
    "p13",
    "p0 p1 p2 p3 p4 p5 p6 p7 p9 p11 p13",
  ],
  [
    "archived ones have no row, also when open",
    many(2, () => ({ archivedAt: 1, needsYou: 1, unread: true })),
    [],
    "p1",
    "",
  ],
  [
    "the person's order counts for pinned ones, and a new pin is on top",
    many(5, (index) => ({ pinnedAt: index < 4 ? index + 1 : null })),
    ["p4", "p1", "gone", "p0"],
    undefined,
    "p3 p2 p1 p0 p4",
  ],
])("%s", (_, projects, order, open, expected) => {
  expect(names(sidebarRows(projects, order, open))).toBe(expected);
});

test.each([
  ["the first order", [], ["a", "b"], ["a", "b"]],
  ["a move to the top", ["a", "b", "c"], ["c", "a", "b"], ["c", "a", "b"]],
  ["a move to the end", ["a", "b", "c"], ["b", "c", "a"], ["b", "c", "a"]],
  ["a pin that had no place", ["a", "b"], ["a", "new", "b"], ["a", "new", "b"]],
  [
    "ids of a computer that is away",
    ["x", "a", "y", "z", "b"],
    ["b", "a"],
    ["x", "b", "a", "y", "z"],
  ],
])("the saved order after %s", (_, saved, pinned, expected) => {
  expect(withOrder(saved, pinned)).toEqual(expected);
});

test("of the signs the first that is true shows", () => {
  const all = { needsYou: 120, isWorking: true, unread: true };
  expect(signOf(all)).toEqual({ kind: "asks", count: 120 });
  expect(signOf({ ...all, needsYou: 0 })).toEqual({ kind: "working" });
  expect(signOf({ needsYou: 0, unread: true })).toEqual({ kind: "unread" });
  expect(signOf({ needsYou: 0, unread: false })).toBeUndefined();
  expect(signOf({ ...all, isPaused: true })).toEqual({ kind: "asks", count: 120 });
  expect(signOf({ ...all, needsYou: 0, isPaused: true })).toEqual({ kind: "unread" });
  expect(signOf({ needsYou: 0, isWorking: true, unread: false, isPaused: true })).toEqual({
    kind: "paused",
  });
  expect([99, 100].map(countText)).toEqual(["99", "99+"]);
});

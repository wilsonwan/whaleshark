import { expect, test } from "vite-plus/test";
import { agentItem, toolItem, userItem } from "../test/timeline";
import type { TimelineItem } from "./model";
import { readerRows } from "./reader";
import { createRowGrouper } from "./row-groups";
import { groupWork, type TimelineRow } from "./work";
import { rowKey } from "./keep-rows";

const items = (from: number, to: number): TimelineItem[] =>
  Array.from({ length: to - from + 1 }, (_, index) => {
    const seq = from + index;
    if (seq % 4 === 1) return userItem(seq);
    if (seq % 4 === 2)
      return toolItem(seq, { kind: "command", command: "ls", output: "", exitCode: 0 });
    return agentItem(seq);
  });

const groupOf = (groups: ReturnType<ReturnType<typeof createRowGrouper>>) =>
  new Map(groups.flatMap(({ key, rows }) => rows.map((row) => [rowKey(row), key])));

const rowsOf = (list: readonly TimelineItem[]): TimelineRow[] =>
  groupWork(readerRows(list, "Balanced", false));

test("a row keeps its group when older and newer ones come, and an unchanged group is the same object", () => {
  const group = createRowGrouper();
  const middle = rowsOf(items(101, 300));
  const before = group(middle);
  expect(before.flatMap(({ rows }) => rows)).toEqual(middle);
  const all = [...rowsOf(items(1, 100)), ...middle, ...rowsOf(items(301, 400))];
  const after = group(all);
  expect(after.flatMap(({ rows }) => rows)).toEqual(all);
  const now = groupOf(after);
  for (const [key, place] of groupOf(before)) expect(now.get(key)).toBe(place);
  const inner = before.slice(1, -1);
  expect(inner.length).toBeGreaterThan(3);
  for (const one of inner) expect(after).toContain(one);
});

test("the changes of a turn stay with the row before them, whatever they came from", () => {
  const change = { change: "added", path: "a.ts", binary: false, hunks: [] } as const;
  const list = [
    userItem(1),
    toolItem(2, { kind: "edit", changes: [change] }),
    ...Array.from({ length: 80 }, (_, index) => agentItem(index + 3)),
  ];
  const groups = createRowGrouper()(rowsOf(list));
  expect(groups.map(({ key }) => key)).toEqual([0, 1, 2]);
  expect(groups.at(-1)!.rows.at(-1)!.kind).toBe("changes");
});

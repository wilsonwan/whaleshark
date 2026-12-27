import { expect, test } from "vite-plus/test";
import type { SessionBackground } from "@whaleshark/protocol";
import type { SubagentItem } from "../timeline";
import { session } from "../test/sessions";
import { backgroundRows, isRunning, ranFor, shownRows } from "./rows";

const command: SessionBackground = {
  id: "dev",
  kind: "command",
  text: "pnpm dev",
  since: 10,
  canStop: true,
};
const task = (id: string, over: Partial<SubagentItem> = {}) =>
  ({
    kind: "subagent",
    id,
    seq: 1,
    rev: 1,
    time: 20,
    name: "Reviewer",
    description: "Read the change",
    status: "running",
    progress: { tokens: 1, toolUses: 1, lastTool: "Read", summary: null },
    result: null,
    resultCut: false,
    duration: null,
    depth: null,
    ...over,
  }) as SubagentItem;

test("each thing is there once, the oldest first, with what it does", () => {
  const rows = backgroundRows(
    [command, { ...command, id: "agent", kind: "subagent", text: "Review", since: 5, item: "t1" }],
    [session("child", { state: "working", title: "Writer", workingSince: 7 })],
    [
      task("t1"),
      task("t2", { status: "failed", duration: 30 }),
      task("first", { child: "child", status: "done" }),
      task("second", { child: "child" }),
    ],
  );
  expect(rows).toMatchObject([
    { key: "agent", name: "Review", doing: "Read", state: "running" },
    { key: "child", name: "Writer", state: "running", since: 7 },
    { key: "dev", name: "pnpm dev", state: "running", endedAt: null },
    { key: "t2", name: "Read the change", state: "failed", endedAt: 50 },
  ]);
});

test("an open list keeps what ended in it, with how, and takes no end from before", () => {
  const old = { ...command, id: "old", end: { at: 12, how: "done" } };
  const other = { ...command, id: "other", text: "pnpm test" };
  const first = shownRows([], backgroundRows([old, command, other], [], []));
  expect(first.map(({ key }) => key)).toEqual(["dev", "other"]);
  const failed = { ...command, end: { at: 40, how: "failed" } };
  const newer = { ...command, id: "newer", since: 1 };
  const second = shownRows(first, backgroundRows([failed, newer], [], []));
  expect(second.map(({ key, state }) => [key, state])).toEqual([
    ["dev", "failed"],
    ["other", "stopped"],
    ["newer", "running"],
  ]);
  expect(second.filter(isRunning)).toHaveLength(1);
});

test("an end that this version does not know is an end", () => {
  const end = { at: 12, how: "vanished" };
  expect(backgroundRows([{ ...command, end }], [], [])).toMatchObject([{ state: "done" }]);
});

test("what runs says how long from ten seconds on, and what ended always does", () => {
  const [row] = backgroundRows([{ ...command, since: 0 }], [], []);
  expect([9_999, 10_000, 185_000, 7_500_000].map((now) => ranFor(row!, now))).toEqual([
    null,
    "10s",
    "3m 05s",
    "2h 05m",
  ]);
  expect(ranFor({ ...row!, state: "failed", endedAt: 4_000 }, 99_000)).toBe("4s");
  expect(ranFor({ ...row!, state: "stopped" }, 99_000)).toBeNull();
});

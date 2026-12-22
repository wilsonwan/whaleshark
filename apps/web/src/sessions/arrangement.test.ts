import { expect, test } from "vite-plus/test";
import { day, hour, minute, needing, session, T0 } from "../test/sessions";
import { arrangeList, type Grouping } from "./arrangement";
import { orders, type Session } from "./model";
import { families, treeLines } from "./subagents";

function arranged(
  sessions: readonly Session[],
  {
    grouping = "none",
    openId = null,
    unfolded = [],
    expanded = [],
  }: {
    grouping?: Grouping;
    openId?: string | null;
    unfolded?: string[];
    expanded?: string[];
  } = {},
) {
  const tree = families(sessions);
  const lines = treeLines([...sessions].sort(orders.sessions), tree, new Set(expanded), openId);
  return arrangeList(lines, tree, { grouping, now: T0, openId, unfolded: new Set(unfolded) }).map(
    (entry) => {
      if (entry.kind === "row") return entry.line.row?.id ?? entry.line.label;
      return entry.kind === "heading" ? `[${entry.group}]` : `${entry.group} +${entry.count}`;
    },
  );
}

const old = { lastActivity: T0 - 3 * day };

test("what waits for the person comes first in time order, pinned ones before, whatever the groups", () => {
  const sessions = [
    session("calm", { lastActivity: T0 }),
    needing("late", "approval", T0 - minute, { project: "p2" }),
    needing("early", "question", T0 - hour, old),
    needing("pinned", "trust", T0, { pinnedAt: T0 }),
  ];
  const first = ["[needs-you]", "pinned", "early", "late"];
  expect(arranged(sessions)).toEqual([...first, "[recent]", "calm"]);
  expect(arranged(sessions, { grouping: "project" })).toEqual([...first, "[p1]", "calm"]);
});

test("a session goes to the top with a subagent that waits, even while that is folded", () => {
  const sessions = [
    session("other", { lastActivity: T0 }),
    session("parent", old),
    needing("child", "approval", T0, { parent: "parent" }),
  ];
  expect(arranged(sessions)).toEqual(["[needs-you]", "parent", "[recent]", "other"]);
  expect(arranged(sessions, { expanded: ["parent"] })).toEqual([
    "[needs-you]",
    "parent",
    "child",
    "[recent]",
    "other",
  ]);
});

test("each group folds what was quiet for a day, and keeps what works, is new, pinned or open", () => {
  const sessions = [
    session("fresh", { lastActivity: T0 - day + minute }),
    session("quiet", { lastActivity: T0 - day }),
    session("failed", { ...old, state: "error" }),
    session("working", { ...old, state: "working" }),
    session("held", { ...old, hold: { reason: "Building", until: T0 + hour } }),
    session("new", { ...old, unread: true }),
    session("pinned", { ...old, pinnedAt: T0 }),
    session("open", old),
    session("away", { ...old, project: "p2" }),
  ];
  const shown = ["pinned", "fresh", "held", "new", "open", "working"];
  expect(arranged(sessions, { openId: "open" })).toEqual(["[recent]", ...shown, "recent +3"]);
  expect(arranged(sessions, { openId: "open", grouping: "project", unfolded: ["p1"] })).toEqual([
    "[p1]",
    ...shown,
    "p1 +2",
    "quiet",
    "failed",
    "[p2]",
    "p2 +1",
  ]);
});

test("a quiet session stays while a subagent of it works or is open", () => {
  const sessions = [
    session("parent", old),
    session("child", { ...old, parent: "parent", state: "working" }),
  ];
  expect(arranged(sessions)).toEqual(["[recent]", "parent"]);
  const done = [session("parent", old), session("child", { ...old, parent: "parent" })];
  expect(arranged(done)).toEqual(["recent +1"]);
  expect(arranged(done, { openId: "child" })).toEqual(["[recent]", "parent", "child"]);
});

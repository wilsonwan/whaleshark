import { expect, test } from "vite-plus/test";
import { day, hour, minute, needing, session, T0 } from "../test/sessions";
import { arrangeList, foldTime, type Grouping } from "./arrangement";
import { sessionOrder, type Session, type SortBy } from "./model";
import { families, treeLines } from "./subagents";

function arranged(
  sessions: readonly Session[],
  {
    grouping = "none",
    orderedPins = false,
    folderRanks = new Map<string, number>(),
    openId = null,
    unfolded = [],
    expanded = [],
    sort = "active",
    needsYouFirst = true,
    foldDays = 1,
  }: {
    grouping?: Grouping;
    orderedPins?: boolean;
    folderRanks?: Map<string, number>;
    openId?: string | null;
    unfolded?: string[];
    expanded?: string[];
    sort?: SortBy;
    needsYouFirst?: boolean;
    foldDays?: number | "never";
  } = {},
) {
  const tree = families(sessions);
  const lines = treeLines([...sessions].sort(sessionOrder(sort)), tree, new Set(expanded), openId);
  const { entries, earlier } = arrangeList(lines, tree, {
    grouping,
    orderedPins,
    folderRanks,
    needsYouFirst,
    foldAfter: foldTime(foldDays),
    now: T0,
    openId,
    unfolded: new Set(unfolded),
  });
  const says = entries.map((entry) => {
    if (entry.kind === "row") return entry.line.row?.id ?? entry.line.label;
    return entry.kind === "heading" ? `[${entry.group}]` : `${entry.group} +${entry.count}`;
  });
  return earlier.count ? [...says, `earlier +${earlier.count}`] : says;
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

test("ordered pins stay together above other requests without changing older lists", () => {
  const rows = [
    needing("first", "trust", T0, { pinnedAt: T0 }),
    needing("second", "approval", T0 - hour, { pinnedAt: T0 - minute }),
    needing("older", "approval", T0 - day),
  ];
  expect(arranged(rows)).toEqual(["[needs-you]", "second", "first", "older"]);
  expect(arranged(rows, { orderedPins: true })).toEqual([
    "[needs-you]",
    "first",
    "second",
    "older",
  ]);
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

test("what was quiet for a day folds away, in its own group where there are projects, and what works, is new, pinned or open stays", () => {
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
  expect(arranged(sessions, { openId: "open" })).toEqual(["[recent]", ...shown, "earlier +3"]);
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
  expect(arranged(done)).toEqual(["earlier +1"]);
  expect(arranged(done, { openId: "child" })).toEqual(["[recent]", "parent", "child"]);
});

test("grouped by state, what waits is first, then what works, is new, and the rest", () => {
  const sessions = [
    session("read", { lastActivity: T0 }),
    session("quiet", old),
    session("new", { lastActivity: T0 - minute, unread: true }),
    session("held", { ...old, hold: { reason: "Building", until: T0 + hour } }),
    session("working", { lastActivity: T0, state: "working" }),
    needing("asks", "approval", T0, old),
  ];
  const groups = [
    "[needs-you]",
    "asks",
    "[working]",
    "working",
    "held",
    "[new]",
    "new",
    "[recent]",
    "read",
    "earlier +1",
  ];
  expect(arranged(sessions, { grouping: "state" })).toEqual(groups);
  expect(arranged(sessions, { grouping: "state", needsYouFirst: false })).toEqual(groups);
});

test("what waits stays in its place, and in view, when it is not to come first", () => {
  const sessions = [
    session("calm", { lastActivity: T0 }),
    needing("asks", "approval", T0, old),
    session("quiet", old),
  ];
  expect(arranged(sessions, { needsYouFirst: false })).toEqual([
    "[recent]",
    "calm",
    "asks",
    "earlier +1",
  ]);
});

test("the time to fold is a choice, and can be never", () => {
  const sessions = [
    session("two", { lastActivity: T0 - 2 * day }),
    session("five", { lastActivity: T0 - 5 * day }),
  ];
  expect(arranged(sessions, { foldDays: 3 })).toEqual(["[recent]", "two", "earlier +1"]);
  expect(arranged(sessions, { foldDays: "never" })).toEqual(["[recent]", "two", "five"]);
});

test.each(["active", "newest", "name"] as const)(
  "pinned folders precede the %s order without moving Needs you or other groups",
  (sort) => {
    const sessions = [
      needing("ask", "question", T0),
      session("a", { project: "alpha", created: 3, lastActivity: T0, title: "Z" }),
      session("b", { project: "beta", created: 1, lastActivity: T0 - 1, title: "A" }),
      session("c", { project: "gamma", created: 2, lastActivity: T0 - 2, title: "C" }),
      session("d", { project: "delta", created: 4, lastActivity: T0 - 3, title: "D" }),
    ];
    const folderRanks = new Map([
      ["gamma", 0],
      ["delta", 1],
    ]);
    expect(arranged(sessions, { grouping: "project", sort, folderRanks })).toEqual([
      "[needs-you]",
      "ask",
      "[gamma]",
      "c",
      "[delta]",
      "d",
      ...(sort === "name" ? ["[beta]", "b", "[alpha]", "a"] : ["[alpha]", "a", "[beta]", "b"]),
    ]);
    expect(arranged(sessions, { grouping: "state", sort, folderRanks })).toEqual(
      arranged(sessions, { grouping: "state", sort }),
    );
  },
);

test("manual ranks keep a newly active folder last and preserve session sorting inside its group", () => {
  const folderRanks = new Map([
    ["one", 0],
    ["hidden", 1],
    ["two", 2],
  ]);
  const sessions = [
    session("c", { project: "two", lastActivity: T0 }),
    session("b", { project: "one", lastActivity: T0 - minute }),
    session("a", { project: "one", lastActivity: T0 - hour, pinnedAt: T0 }),
    needing("ask", "approval", T0, { project: "two" }),
    session("private", { project: "without-folder" }),
  ];
  const expected = [
    "[needs-you]",
    "ask",
    "[one]",
    "a",
    "b",
    "[two]",
    "c",
    "[without-folder]",
    "private",
  ];
  expect(arranged(sessions, { grouping: "project", folderRanks })).toEqual(expected);
  const started = [session("d", { project: "two", lastActivity: T0 + 1 }), ...sessions];
  expect(arranged(started, { grouping: "project", folderRanks })).toEqual(
    expected.toSpliced(6, 0, "d"),
  );
  for (const grouping of ["none", "state", "machine"] as const)
    expect(arranged(started, { grouping, folderRanks })).toEqual(arranged(started, { grouping }));
});

test("the list sorts by activity, age or name, with pinned sessions first", () => {
  const at = (created: number, lastActivity: number, title: string) => ({
    created,
    lastActivity: T0 - lastActivity,
    title,
  });
  const sessions = [
    session("a", at(1, 1, "Step 10")),
    session("b", at(3, 3, "step 2")),
    session("c", at(2, 2, "Alpha")),
    session("pinned", { ...at(0, 4, "Zeta"), pinnedAt: T0 }),
  ];
  const sorted = (sort: SortBy) => arranged(sessions, { sort }).slice(1);
  expect(sorted("active")).toEqual(["pinned", "a", "c", "b"]);
  expect(sorted("newest")).toEqual(["pinned", "b", "c", "a"]);
  expect(sorted("name")).toEqual(["pinned", "c", "b", "a"]);
});

test("sessions without a folder come after folders and fold like them", () => {
  const project = "without-folder";
  expect(
    arranged(
      [
        session("new", { project, lastActivity: T0 }),
        session("other", { lastActivity: T0 - minute }),
        session("old", { project, ...old }),
      ],
      { grouping: "project" },
    ),
  ).toEqual(["[p1]", "other", "[without-folder]", "new", "without-folder +1"]);
});

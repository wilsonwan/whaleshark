import { expect, test } from "vite-plus/test";
import type { Project } from "../sessions";
import { distinctRows, endedShown, groupRows, withAround, withRead } from "./groups";
import type { Row, Tab } from "./navigation";
import type { Show } from "./show";

const project = { id: "p", machine: "m", name: "P" } as Project;
const pull = (number: number, login: string) =>
  ({ number, author: { login }, title: "t" }) as unknown as Row;
const items = [pull(1, "ann"), pull(2, "me"), pull(3, "bob")].map((row) => ({ row, project }));
const people = { needs: new Set(["p#1"]), me: new Map([["m", "me"]]) };
const prs = { tab: "pullRequests", show: "everything", people } as const;

test("everything open splits into needs your review, yours and other open", () => {
  const groups = groupRows(items, { ...prs, people });
  expect(groups.map((g) => [g.title, g.items.map((i) => i.row.number)])).toEqual([
    ["Needs your review", [1]],
    ["Yours", [2]],
    ["Other open", [3]],
  ]);
});

test("without anyone to tell apart the rows stay one group, and a chosen show names it", () => {
  const nobody = { needs: new Set<string>(), me: new Map<string, string>() };
  expect(groupRows(items, { ...prs, people: nobody }).map((g) => g.title)).toEqual(["PRs"]);
  expect(groupRows(items, { ...prs, show: "mine" }).map((g) => g.title)).toEqual(["Yours"]);
  expect(groupRows(items, { ...prs, tab: "issues", show: "assigned" }).map((g) => g.title)).toEqual(
    ["Assigned to you"],
  );
});

test("group counts give the real total, or a plus when only part is read", () => {
  expect(groupRows(items, { ...prs, show: "needs-review", total: 72 })[0]?.count).toBe("72");
  const partial = groupRows(items, {
    ...prs,
    people: { ...people, needsTotal: 40 },
    total: 90,
  });
  expect(partial.map((g) => g.count)).toEqual(["40", "1+", "1+"]);
  expect(groupRows(items, { ...prs, total: 3 }).map((g) => g.count)).toEqual([
    undefined,
    undefined,
    undefined,
  ]);
});

test("what is merged or closed comes last, whatever the list shows", () => {
  const closed = (number: number, state: string) => ({
    row: { ...pull(number, "me"), state } as Row,
    project,
  });
  const all = [closed(9, "merged"), ...items, closed(8, "closed")];
  const shown = (tab: Tab, show: Show) =>
    groupRows(all, { ...prs, tab, show }).map((g) => [g.title, g.items.length]);
  expect(shown("pullRequests", "everything").at(-1)).toEqual(["Merged and closed", 2]);
  expect(shown("pullRequests", "mine")).toEqual([
    ["Yours", 3],
    ["Merged and closed", 2],
  ]);
  expect(shown("issues", "assigned").at(-1)).toEqual(["Closed", 2]);
});

test("runs that go on come before those that ended", () => {
  const runs = ["completed", "running", "queued"].map((status, number) => ({
    row: { number, status } as unknown as Row,
    project,
  }));
  const groups = groupRows(runs, { tab: "runs", show: undefined, people });
  expect(groups.map((g) => [g.title, g.items.length])).toEqual([
    ["Running", 2],
    ["Earlier", 1],
  ]);
});

test("an older detail cannot replace a newer row", () => {
  const row = { ...pull(1, "ann"), updatedAt: 2 };
  const older = { ...row, title: "Old title", updatedAt: 1 };
  expect(withRead([row], { repository: "o/r", row: older })).toEqual([row]);
});

test("what is read beside an open list joins it once, and only the last ended ones", () => {
  const found = (number: number, state: string, updatedAt = number) => ({
    row: { number, state, title: "t", author: { login: "me" }, updatedAt } as unknown as Row,
    project,
    repository: "o/r",
  });
  const ended = Array.from({ length: 15 }, (_, i) => found(100 + i, "merged"));
  const rows = withAround(
    [found(5, "open"), found(3, "open")],
    { ...people, asked: [found(5, "open"), found(4, "open")], known: true },
    { mine: [found(2, "open")], ended: [found(3, "closed"), ...ended], known: true },
    "updated",
    { repository: "o/r", row: found(4, "merged", 200).row },
  );
  expect(rows.map(({ row }) => row.number)).toEqual([
    5,
    3,
    2,
    4,
    ...Array.from({ length: endedShown - 1 }, (_, i) => 114 - i),
  ]);
  const groups = groupRows(rows, { ...prs, total: 40, around: { mineTotal: 12, endedTotal: 90 } });
  expect(groups.map((g) => [g.title, g.count])).toEqual([
    ["Yours", "12"],
    ["Merged and closed", "90"],
  ]);
});

test("overlapping pages and folders keep each item once and distinguish workflow run ids", () => {
  const found = (row: Row, repository = "team/widget") => ({ project, row, repository });
  const first = found(pull(1, "ann"));
  const other = found(pull(1, "ann"), "other/widget");
  expect(
    distinctRows([first, first, { ...first, project: { ...project, machine: "b" } }, other]),
  ).toEqual([first, other]);
  const run = (id: string) => found({ id, number: 1 } as Row);
  expect(distinctRows([run("1"), run("1"), run("2")])).toEqual([run("1"), run("2")]);
});

import { expect, test } from "vite-plus/test";
import type { Project } from "../sessions";
import { groupRows } from "./groups";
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

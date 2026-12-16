import { expect, test } from "vite-plus/test";
import type { Project } from "../sessions/model";
import { groupRows, type People } from "./groups";
import type { Row } from "./navigation";

const project = { id: "p", machine: "m", name: "P" } as Project;
const pull = (number: number, login: string) =>
  ({ number, author: { login }, title: "t" }) as unknown as Row;
const items = [pull(1, "ann"), pull(2, "me"), pull(3, "bob")].map((row) => ({ row, project }));
const people: People = { needs: new Set(["p#1"]), me: new Map([["m", "me"]]) };

test("everything open splits into needs your review, yours and other open", () => {
  const groups = groupRows(items, "pullRequests", "everything", people);
  expect(groups.map((g) => [g.title, g.items.map((i) => i.row.number)])).toEqual([
    ["Needs your review", [1]],
    ["Yours", [2]],
    ["Other open", [3]],
  ]);
});

test("without anyone to tell apart the rows stay one group, and a chosen show names it", () => {
  const nobody: People = { needs: new Set(), me: new Map() };
  expect(groupRows(items, "pullRequests", "everything", nobody).map((g) => g.title)).toEqual([
    "Pull requests",
  ]);
  expect(groupRows(items, "pullRequests", "mine", people).map((g) => g.title)).toEqual(["Yours"]);
  expect(groupRows(items, "issues", "assigned", people).map((g) => g.title)).toEqual([
    "Assigned to you",
  ]);
});

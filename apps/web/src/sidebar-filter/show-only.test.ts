import { expect, test } from "vite-plus/test";
import { families, type Session } from "../sessions";
import { needing, session } from "../test/sessions";
import { limited, matching, type ShowOnly } from "./show-only";

const projects = new Map([
  ["here/p1", "harbor"],
  ["there/p1", "harbor"],
  ["here/p2", "lantern"],
]);
const nothing: ShowOnly = {
  projects: new Set(),
  computers: new Set(),
  agents: new Set(),
  waiting: false,
};

const rows: readonly Session[] = [
  session("one", { project: "here/p1", machine: "here", agentName: "Codex" }),
  session("two", { project: "there/p1", machine: "there", agentName: "OpenCode", unread: true }),
  session("three", { project: "here/p2", machine: "here", agentName: "OpenCode" }),
  session("child", {
    project: "here/p2",
    machine: "here",
    agentName: "Codex",
    parent: "three",
    unread: true,
  }),
];

function shown(only: Partial<ShowOnly>, sessions = rows, openId: string | null = null) {
  const tree = families(sessions);
  return matching(sessions, { ...nothing, ...only }, { tree, projects, openId }).map(
    ({ id }) => id,
  );
}

test("without a limit every row stays", () => {
  expect(limited(nothing)).toBe(false);
  expect(shown({})).toEqual(["one", "two", "three", "child"]);
});

test("a project is chosen by name on every computer, and each kind of choice narrows the other", () => {
  expect(shown({ projects: new Set(["harbor"]) })).toEqual(["one", "two"]);
  expect(shown({ projects: new Set(["harbor"]), computers: new Set(["there"]) })).toEqual(["two"]);
  expect(
    shown({ projects: new Set(["harbor", "lantern"]), agents: new Set(["OpenCode"]) }),
  ).toEqual(["two", "three", "child"]);
});

test("a session stays with its subagents when one of them matches", () => {
  expect(shown({ agents: new Set(["Codex"]) })).toEqual(["one", "three", "child"]);
  expect(shown({ waiting: true })).toEqual(["two", "three", "child"]);
});

test("one that needs the person and the open one always stay", () => {
  const sessions = [...rows, needing("asks", "approval", 1, { project: "here/p2" })];
  expect(shown({ projects: new Set(["harbor"]) }, sessions)).toEqual(["one", "two", "asks"]);
  expect(shown({ waiting: true }, sessions, "one")).toEqual([
    "one",
    "two",
    "three",
    "child",
    "asks",
  ]);
});

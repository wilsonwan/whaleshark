import { expect, test } from "vite-plus/test";
import {
  inOrder,
  linksSummary,
  mainPull,
  ofBranch,
  stacksOf,
  urgencyOf,
  type PullPlace,
} from "./link-state.ts";

const repository = { host: "github.com", owner: "acme", name: "widget" };
const checkout = { branch: "topic", forge: "github", repository };

function place(number: number, fields: Partial<PullPlace> = {}): PullPlace {
  return {
    id: number,
    forge: "github",
    repository,
    linkedAt: number,
    linkedBy: "tool",
    number,
    state: "open",
    checks: "none",
    head: "h" + number,
    base: "main",
    checkedAt: 0,
    details: {},
    ...fields,
  };
}

function layered(pulls: readonly PullPlace[]) {
  return stacksOf(pulls).map(({ base, size, layers }) => ({
    base,
    size,
    layers: layers.map(({ pull, position }) => [pull.number, position]),
  }));
}

test("the urgency follows the state, checks, conflicts and reviews", () => {
  const cases: [string, Partial<PullPlace>][] = [
    ["attention", { checks: "failed", waiting: true }],
    ["failed", { checks: "failed", details: { mergeable: "clean" } }],
    ["failed", { checks: "pending", details: { mergeable: "conflicting" } }],
    ["attention", { checks: "passed", details: { mergeable: "clean" } }],
    ["attention", { checks: "pending", details: { review: "changes-requested" } }],
    ["attention", { state: "draft", details: { reviewRequested: true } }],
    ["running", { checks: "pending" }],
    ["open", { checks: "passed" }],
    ["open", { state: "draft", details: { mergeable: "clean" } }],
    ["done", { state: "merged", checks: "failed" }],
    ["done", { state: "closed", details: { mergeable: "conflicting" } }],
  ];
  for (const [urgency, fields] of cases) expect(urgencyOf(place(1, fields)), urgency).toBe(urgency);
});

test("the summary has the most urgent state, null without pull requests, and nothing without links", () => {
  expect(linksSummary([], 0)).toBeUndefined();
  expect(linksSummary([], 2)).toEqual({ pulls: 0, issues: 2, state: null });
  const pulls = [place(1, { state: "merged" }), place(2, { checks: "pending" }), place(3)];
  expect(linksSummary(pulls, 1)).toEqual({ pulls: 3, issues: 1, state: "running" });
  expect(linksSummary([...pulls, place(4, { checks: "failed" })], 0)?.state).toBe("failed");
});

test("the summary is ready when a pull request can be merged and none needs something first", () => {
  const ready = place(1, { checks: "passed", details: { mergeable: "clean" } });
  const summary = (...others: PullPlace[]) => linksSummary([ready, ...others], 0);
  expect(summary()).toEqual({ pulls: 1, issues: 0, state: "attention", ready: true });
  expect(summary(place(2, { checks: "pending" }), place(3, { state: "merged" }))?.ready).toBe(true);
  expect(summary(place(2, { checks: "failed" }))).not.toHaveProperty("ready");
  for (const details of [{ review: "changes-requested" }, { reviewRequested: true }] as const) {
    expect(summary(place(2, { details }))).not.toHaveProperty("ready");
    expect(summary(place(2, { state: "merged", details }))?.ready).toBe(true);
  }
  expect(linksSummary([place(1, { checks: "passed" })], 0)).not.toHaveProperty("ready");
});

test("the main pull request is the open one of the branch, then the newest open one, then the newest", () => {
  const merged = place(9, { state: "merged", head: "topic" });
  const own = place(1, { head: "topic" });
  const newer = place(5);
  expect(mainPull([merged, own, newer], checkout)?.number).toBe(1);
  expect(mainPull([merged, own, newer], { branch: null })?.number).toBe(5);
  expect(mainPull([merged, place(2, { state: "closed" })], checkout)?.number).toBe(9);
  expect(mainPull([], checkout)).toBeUndefined();
});

test("a head with the branch's name in another repository or a fork is not of the branch", () => {
  const other = { ...repository, name: "other" };
  expect(ofBranch(place(1, { head: "topic" }), checkout)).toBe(true);
  expect(ofBranch(place(1, { head: "topic", repository: other }), checkout)).toBe(false);
  expect(ofBranch(place(1, { head: "topic", details: { fromFork: true } }), checkout)).toBe(false);
  expect(ofBranch(place(1, { head: "topic", linkedBy: "branch" }), { branch: "topic" })).toBe(true);
});

test("bases and heads make a stack over open and merged layers, never closed ones, forks or other repositories", () => {
  const stack = [
    place(3, { head: "c", base: "b" }),
    place(1, { head: "a", state: "merged" }),
    place(2, { head: "b", base: "a" }),
  ];
  const whole = {
    base: "main",
    size: 3,
    layers: [
      [1, 1],
      [2, 2],
      [3, 3],
    ],
  };
  expect(layered([...stack, place(4)])).toEqual([whole]);
  expect(layered([place(1, { head: "a", state: "closed" }), stack[2]!])).toEqual([]);
  expect(layered([place(1, { head: "a", details: { fromFork: true } }), stack[2]!])).toEqual([]);
  expect(
    layered([place(1, { head: "a", repository: { ...repository, name: "other" } }), stack[2]!]),
  ).toEqual([]);
});

test("loops and two layers on one head leave every pull request in the list once", () => {
  const loop = [place(1, { head: "a", base: "b" }), place(2, { head: "b", base: "a" })];
  const self = place(3, { head: "c", base: "c" });
  expect(layered([...loop, self])).toEqual([]);
  const fork = [
    place(4, { head: "d" }),
    place(5, { head: "e", base: "d", state: "merged" }),
    place(7, { head: "g", base: "d" }),
    place(6, { head: "f", base: "d" }),
  ];
  expect(layered(fork)).toEqual([
    {
      base: "main",
      size: 2,
      layers: [
        [4, 1],
        [6, 2],
      ],
    },
  ]);
  const twins = [place(8, { head: "x" }), place(9, { head: "x" }), place(10, { base: "x" })];
  expect(layered(twins)).toEqual([
    {
      base: "main",
      size: 2,
      layers: [
        [8, 1],
        [10, 2],
      ],
    },
  ]);
  const all = [...loop, self, ...fork, ...twins];
  const numbers = inOrder(all, stacksOf(all)).map(({ number }) => number);
  expect(numbers.toSorted((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

test("the forge's stack wins over the bases, with places that count layers which are not linked", () => {
  const stack = (numbers: number[]) => ({
    number: 7,
    size: numbers.length,
    base: "main",
    entries: numbers.map((number) => ({ number, open: true })),
  });
  const pulls = [
    place(3, { checkedAt: 2, details: { stack: stack([1, 2, 3]) } }),
    place(1, { checkedAt: 1, details: { stack: stack([3, 1]) } }),
    place(4, { base: "h3" }),
  ];
  expect(layered(pulls)).toEqual([
    {
      base: "main",
      size: 3,
      layers: [
        [1, 1],
        [3, 3],
      ],
    },
  ]);
});

test("the most urgent comes first and keeps its stack together, bottom first", () => {
  const pulls = [
    place(1, { head: "a" }),
    place(2, { head: "b", base: "a", checks: "failed" }),
    place(3, { checks: "pending" }),
    place(4, { state: "merged" }),
    place(5, { details: { mergeable: "clean" } }),
    place(6),
    place(7),
  ];
  expect(inOrder(pulls, stacksOf(pulls)).map(({ number }) => number)).toEqual([
    1, 2, 5, 3, 7, 6, 4,
  ]);
});

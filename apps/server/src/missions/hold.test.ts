import { expect, test } from "vite-plus/test";
import { goesOn, tellable, type HoldFacts } from "./hold.ts";
import type { News, NewsKind } from "./store.ts";
import type { ThreadSession } from "./thread-state.ts";

const entry = (id: number, kind: NewsKind, session: string | null = "s" + id): News => ({
  id,
  kind,
  session,
  text: "",
  at: id,
});
const facts: HoldFacts = {
  news: [entry(1, "done"), entry(2, "stopped"), entry(3, "failed"), entry(4, "waits")],
  works: true,
  reportsEach: false,
  hasWorkToStart: false,
  wasRefused: false,
  wakes: new Set(),
};
const told = (changes: Partial<HoldFacts>) =>
  tellable({ ...facts, ...changes }).map(({ id }) => id);

test("only that a thread ended waits for the others", () => {
  expect(told({})).toEqual([3, 4]);
  const others = (["failed", "waits", "told", "merged", "reopened", "pull"] as NewsKind[]).map(
    (kind, id) => entry(id, kind),
  );
  expect(told({ news: others })).toEqual(others.map(({ id }) => id));
});

test.each([
  { works: false },
  { reportsEach: true },
  { hasWorkToStart: true },
  { wasRefused: true },
] satisfies Partial<HoldFacts>[])("with %o every end is told at once", (changes) => {
  expect(told(changes)).toEqual([1, 2, 3, 4]);
});

test("an end that other work waits for is told without the others", () => {
  expect(told({ wakes: new Set(["s2"]) })).toEqual([2, 3, 4]);
});

const working: ThreadSession = {
  state: "working",
  lastActivity: 0,
  workingSince: 0,
  archivedAt: null,
  hasRunningChildren: false,
  sendsQueue: false,
  waitsForLimit: false,
  requestedAt: undefined,
  hasFailureNews: false,
};
const resting = { ...working, state: "done" };

test.each([
  [working, true],
  [resting, false],
  [{ ...resting, hasRunningChildren: true }, true],
  [{ ...resting, sendsQueue: true }, true],
  [{ ...working, state: "needs-you", requestedAt: 1 }, false],
  [{ ...working, waitsForLimit: true }, false],
  [{ ...resting, state: "error", sendsQueue: true }, false],
  [{ ...working, archivedAt: 1 }, false],
])("a session with %o goes on by itself: %s", (session, expected) => {
  expect(goesOn(session)).toBe(expected);
});

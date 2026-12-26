import { untilWoken, type SessionEntity, type SessionState } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { notificationFor } from "./rules.ts";

const now = 500;
const request = { id: "first", kind: "approval", at: 100, seq: 1 };
const next = { ...request, id: "second", kind: "question" };
type Data = SessionEntity["data"];

function session(state: SessionState, changes: Partial<Data> = {}): SessionEntity {
  return {
    kind: "session",
    id: "one",
    seq: 1,
    data: {
      agent: "fake",
      project: "test",
      title: "",
      created: 1,
      lastActivity: 1,
      state,
      unread: true,
      request: state === "needs-you" ? request : null,
      ...changes,
    },
  };
}

const needs = { cause: "needs-you", request: { id: "first", kind: "approval" } };
const finished = { cause: "finished", request: null };
const failed = { cause: "failed", request: null };
const none = undefined;
const states = ["idle", "working", "needs-you", "done", "stopped", "error"] as const;

test.each([
  ["idle", [none, none, needs, none, none, none]],
  ["working", [none, none, needs, finished, none, failed]],
  ["needs-you", [none, none, none, finished, none, failed]],
  ["done", [none, none, needs, none, none, none]],
  ["stopped", [none, none, needs, none, none, none]],
  ["error", [none, none, needs, none, none, none]],
] as const)("from %s to each state", (from, expected) => {
  for (const [index, to] of states.entries()) {
    expect(notificationFor(session(from), session(to), now), to).toEqual(expected[index]);
  }
});

const working = session("working");
const waiting = session("needs-you");
const done = session("done");
const hold = { reason: "building", until: 900 };

test.each([
  [
    "another request",
    waiting,
    session("needs-you", { request: next }),
    { cause: "needs-you", request: { id: "second", kind: "question" } },
  ],
  [
    "the same request with a new seq",
    waiting,
    session("needs-you", { request: { ...request, seq: 2 } }),
    none,
  ],
  [
    "read before replacement",
    waiting,
    session("needs-you", { request: next, unread: false }),
    none,
  ],
  ["entering needs-you with the same id", session("working", { request }), waiting, needs],
  ["null request", working, session("needs-you", { request: null }), none],
  ["previously archived", session("working", { archivedAt: 0 }), done, none],
  ["now archived", working, session("done", { archivedAt: 0 }), none],
  ["already read", working, session("error", { unread: false }), none],
  ["wakes now", session("working", { snoozedUntil: now }), done, finished],
  ["manual wake", session("working", { snoozedUntil: untilWoken }), done, none],
  ["wakes after now", session("working", { snoozedUntil: now + 1 }), done, none],
  ["a hold ends", session("working", { hold }), done, finished],
] as const)("%s", (_, before, after, expected) => {
  expect(notificationFor(before, after, now)).toEqual(expected);
});

test.each([
  ["reading a finished session", done, session("done", { unread: false }), finished, "end"],
  ["archiving a session", done, session("done", { archivedAt: 0 }), finished, "end"],
  ["snoozing a session", done, session("done", { snoozedUntil: now + 1 }), finished, "end"],
  ["a snooze expiring now", done, session("done", { snoozedUntil: now }), finished, none],
  ["starting another turn", done, working, finished, none],
  ["answering the request", waiting, working, needs, "end"],
  ["keeping the same request", waiting, waiting, needs, none],
] as const)("%s with a standing notification", (_, before, after, standing, expected) => {
  expect(notificationFor(before, after, now, standing)).toEqual(expected);
});

test("a turn the agent began by itself wakes nobody who has not seen the last one's end", () => {
  expect(notificationFor(working, done, now, undefined, true)).toEqual(finished);
  expect(notificationFor(working, done, now, finished, true)).toBeUndefined();
  expect(notificationFor(working, session("error"), now, finished, true)).toEqual(failed);
  expect(notificationFor(working, waiting, now, finished, true)).toEqual(needs);
});

test("a subagent that ends stops its standing request without a completion notification", () => {
  const child = session("done", { parent: "parent" });
  expect(notificationFor(waiting, child, now, needs)).toBe("end");
  expect(notificationFor(session("working", { hold }), child, now)).toBeUndefined();
  expect(notificationFor(working, session("done", { startedBy: "launcher" }), now)).toEqual(
    finished,
  );
});

test("a subagent's question follows read and snooze rules", () => {
  const child = session("needs-you", { parent: "parent", request: next });
  expect(notificationFor(working, child, now)).toEqual({
    cause: "needs-you",
    request: { id: next.id, kind: next.kind },
  });
  expect(
    notificationFor(session("working", { snoozedUntil: now + 1 }), child, now),
  ).toBeUndefined();
  expect(
    notificationFor(working, session("needs-you", { ...child.data, unread: false }), now),
  ).toBeUndefined();
});

import {
  defaultMissionNotices,
  missionNoticeLevels,
  untilWoken,
  type MissionNoticeLevel,
  type SessionEntity,
  type SessionState,
} from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { noticeLevel, notificationFor, tells, type MissionMoment } from "./rules.ts";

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

const levels: [MissionMoment, Record<MissionNoticeLevel, boolean>][] = (
  [
    ["thread-asks", true, true, false, true, false],
    ["thread-question", true, true, false, true, false],
    ["thread-failed", true, true, false, true, false],
    ["thread-ended", true, false, false, false, false],
    ["coordinator-asks", true, true, true, true, false],
    ["ask-blocks", true, true, true, true, false],
    ["coordinator-failed", true, true, true, true, false],
    ["goal-reached", true, true, true, true, false],
    ["message", true, true, true, false, false],
  ] as const
).map(([moment, all, both, coordinator, needsYou, nothing]) => [
  moment,
  {
    all,
    "coordinator-and-needs-you": both,
    coordinator,
    "needs-you": needsYou,
    nothing,
  },
]);

test.each(levels)("%s is told at these levels", (moment, expected) => {
  for (const level of missionNoticeLevels) expect(tells(level, moment)).toBe(expected[level]);
  for (const stored of [undefined, "at-night"])
    expect(tells(stored, moment)).toBe(expected[defaultMissionNotices]);
});

test("a level that is missing or not known works as the default", () => {
  expect(noticeLevel(undefined)).toBe("coordinator-and-needs-you");
  expect(noticeLevel("at-night")).toBe("coordinator-and-needs-you");
  expect(noticeLevel("nothing")).toBe("nothing");
});

const thread = { id: "m", part: "p" };
const coordinator = { id: "m" };
const child = { parent: "parent" };
const asksQuestion = { request: next };
type Told = "always" | "threads" | "coordinator" | "ended" | "never";
const levelsOf: Record<Told, readonly MissionNoticeLevel[]> = {
  always: missionNoticeLevels,
  threads: ["all", "coordinator-and-needs-you", "needs-you"],
  coordinator: ["all", "coordinator-and-needs-you", "coordinator", "needs-you"],
  ended: ["all"],
  never: [],
};

test.each<[string, SessionState, Partial<Data>, Told, boolean?]>([
  ["a session outside of missions asks", "needs-you", {}, "always"],
  ["a session outside of missions ends", "done", {}, "always"],
  ["a thread asks for a permission", "needs-you", { mission: thread }, "threads"],
  ["a subagent of a thread asks", "needs-you", { mission: thread, ...child }, "threads"],
  ["a thread asks a question", "needs-you", { mission: thread, ...asksQuestion }, "never"],
  [
    "a subagent asks the thread",
    "needs-you",
    { mission: thread, ...child, ...asksQuestion },
    "never",
  ],
  [
    "a subagent of a thread asks the person",
    "needs-you",
    { mission: thread, ...child, ...asksQuestion },
    "threads",
    true,
  ],
  ["a thread ends well", "done", { mission: thread }, "ended"],
  ["a thread fails", "error", { mission: thread }, "ended"],
  ["a thread is stopped", "stopped", { mission: thread }, "never"],
  ["a subagent of a thread ends", "done", { mission: thread, ...child }, "never"],
  ["a subagent of a thread fails", "error", { mission: thread, ...child }, "never"],
  ["the coordinator asks", "needs-you", { mission: coordinator }, "coordinator"],
  [
    "the coordinator asks a question",
    "needs-you",
    { mission: coordinator, ...asksQuestion },
    "coordinator",
  ],
  [
    "a subagent of the coordinator asks",
    "needs-you",
    { mission: coordinator, ...child },
    "coordinator",
  ],
  ["the coordinator fails", "error", { mission: coordinator }, "coordinator"],
  [
    "the coordinator waits for a limit",
    "error",
    { mission: coordinator, limitWait: { resetsAt: null } } as Partial<Data>,
    "never",
  ],
  ["the coordinator ends well", "done", { mission: coordinator }, "never"],
  ["a subagent of the coordinator fails", "error", { mission: coordinator, ...child }, "never"],
])("%s", (_, state, changes, told, personOnly = false) => {
  for (const level of missionNoticeLevels) {
    const given = notificationFor(
      working,
      session(state, changes),
      now,
      undefined,
      false,
      () => personOnly,
      level,
    );
    expect(!!given, level).toBe(levelsOf[told].includes(level));
  }
});

test("a thread that works well again takes the notice of its failure away", () => {
  const well = session("done", { mission: thread });
  expect(notificationFor(working, well, now, failed, false, undefined, "needs-you")).toBe("end");
  expect(notificationFor(working, well, now, needs, false, undefined, "needs-you")).toBe("end");
  const goesOn = session("working", { mission: thread });
  expect(notificationFor(session("error"), goesOn, now, failed)).toBeUndefined();
});

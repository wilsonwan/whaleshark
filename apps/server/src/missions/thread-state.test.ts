import { expect, test } from "vite-plus/test";
import { missionThreadStates } from "@whaleshark/protocol";
import { threadState, type ThreadFacts, type ThreadSession } from "./thread-state.ts";

const session: ThreadSession = {
  state: "done",
  lastActivity: 50,
  workingSince: undefined,
  archivedAt: null,
  hasRunningChildren: false,
  sendsQueue: false,
  waitsForLimit: false,
  requestedAt: undefined,
  hasFailureNews: false,
};
const plan: ThreadFacts = {
  isPutAway: false,
  canCoordinatorAct: true,
  partState: "next",
  resolvedAt: 20,
  createdAt: 10,
  dismissedAt: null,
  waitsSince: null,
  startedAt: null,
  session: null,
  asks: [],
  hasOpenPullRequest: false,
  hasPullToMerge: false,
};
const works = { state: "working", workingSince: 40 };
const fails = { state: "error" };
const untold = { state: "error", hasFailureNews: true };
const question = { kind: "question", at: 60 };
const look = { kind: "look", at: 30 };
const lands = { hasOpenPullRequest: true };
const waits = { hasOpenPullRequest: true, hasPullToMerge: true };

type Case = [
  when: string,
  state: string,
  since: number,
  session: Partial<ThreadSession> | null,
  facts?: Partial<ThreadFacts>,
];
const cases: Case[] = [
  ["it was only planned", "suggested", 10, null],
  ["the part has an unfamiliar state", "suggested", 10, null, { partState: "later" }],
  ["a person asked to start it", "queued", 15, null, { waitsSince: 15 }],
  ["its working session was deleted", "resolved", 20, null, { partState: "working" }],
  [
    "its session disappeared while the coordinator was checking it",
    "resolved",
    20,
    null,
    { partState: "checking", asks: [question], waitsSince: 15 },
  ],
  [
    "its project was archived after its conversation was deleted",
    "resolved",
    20,
    null,
    { partState: "working", isPutAway: true },
  ],
  ["it is done without a session", "resolved", 20, null, { partState: "done", waitsSince: 15 }],
  ["a person turned it down", "archived", 25, null, { dismissedAt: 25, waitsSince: 15 }],
  [
    "the coordinator edited a dismissed suggestion without starting it",
    "archived",
    25,
    null,
    { partState: "working", dismissedAt: 25 },
  ],
  [
    "a person turned it down in a project that is archived",
    "archived",
    25,
    null,
    { dismissedAt: 25, isPutAway: true },
  ],
  [
    "it is done although it was turned down",
    "resolved",
    20,
    null,
    { dismissedAt: 25, partState: "done" },
  ],
  ["its session rests", "idle", 50, {}],
  ["a person stopped it", "idle", 50, { state: "stopped" }],
  ["the part is done", "resolved", 20, {}, { partState: "done" }],
  ["it is done with a failure", "resolved", 20, fails, { partState: "done" }],
  [
    "it is done with a pull request",
    "resolved",
    20,
    {},
    { partState: "done", hasOpenPullRequest: true },
  ],
  ["its session was archived", "archived", 70, { archivedAt: 70 }, { partState: "checking" }],
  ["its session still exists", "idle", 50, {}, { partState: "working" }],
  ["it is done and archived", "archived", 70, { archivedAt: 70 }, { partState: "done" }],

  ["a turn runs", "working", 40, works],
  ["the start of the turn is not known", "working", 50, { state: "working" }],
  ["a subagent works", "working", 50, { hasRunningChildren: true }],
  ["a queued message goes out", "working", 50, { sendsQueue: true }],
  ["it waits for a limit", "working", 50, { state: "error", waitsForLimit: true }],
  ["it is done and still runs", "working", 40, works, { partState: "done" }],
  ["it runs with a pull request", "working", 40, works, { hasOpenPullRequest: true }],

  ["it asks", "waiting", 45, { ...works, state: "needs-you", requestedAt: 45 }],
  ["a subagent asks", "waiting", 45, { hasRunningChildren: true, requestedAt: 45 }],
  ["the coordinator asks about it", "waiting", 60, {}, { asks: [question] }],
  ["an ask is of a kind from later", "waiting", 60, {}, { asks: [{ kind: "vote", at: 60 }] }],
  ["it asks and is done", "waiting", 45, { ...works, requestedAt: 45 }, { partState: "done" }],
  ["the oldest counts", "waiting", 45, { ...fails, requestedAt: 45 }, { asks: [question] }],
  ["the coordinator was told of a failure", "waiting", 50, fails],
  ["the coordinator was not told of a failure", "waiting", 50, untold],
  ["nobody can deal with a failure", "waiting", 50, untold, { canCoordinatorAct: false }],
  ["it failed and a subagent works", "waiting", 50, { ...fails, hasRunningChildren: true }],
  ["it failed with a pull request", "waiting", 50, untold, waits],
  [
    "it asks and has a pull request",
    "waiting",
    60,
    {},
    { asks: [question], hasOpenPullRequest: true },
  ],

  ["all its open pull requests are landing", "landing", 50, {}, lands],
  ["the person should look at what is landing", "landing", 50, {}, { ...lands, asks: [look] }],
  ["it was stopped while its pull request is landing", "landing", 50, { state: "stopped" }, lands],
  ["it runs while its pull request is landing", "working", 40, works, lands],
  ["it asks while its pull request is landing", "waiting", 60, {}, { ...lands, asks: [question] }],
  ["it failed while its pull request is landing", "waiting", 50, fails, lands],
  [
    "it is done while its pull request is landing",
    "resolved",
    20,
    {},
    { ...lands, partState: "done" },
  ],
  ["its project is archived while landing", "idle", 50, {}, { ...lands, isPutAway: true }],
  ["one pull request is landing and one waits", "review", 50, {}, { ...lands, ...waits }],

  ["it has an open pull request", "review", 50, {}, waits],
  ["the person should look", "review", 50, {}, { asks: [look] }],
  ["the person should look while it runs", "working", 40, works, { asks: [look] }],

  ["the coordinator starts it", "working", 35, null, { startedAt: 35 }],
  [
    "its part says working before its session is made",
    "working",
    35,
    null,
    { partState: "working", startedAt: 35 },
  ],
  ["a person's start goes on", "queued", 15, null, { waitsSince: 15, startedAt: 35 }],
  ["its session is there and does not run yet", "working", 35, {}, { startedAt: 35 }],
  [
    "the session of a person's start does not run yet",
    "working",
    35,
    {},
    { waitsSince: 15, startedAt: 35 },
  ],
  ["its session runs before its start is over", "working", 40, works, { startedAt: 35 }],
  ["it is asked about while it starts", "waiting", 60, null, { startedAt: 35, asks: [question] }],
  [
    "it is asked about before its session runs",
    "waiting",
    60,
    {},
    { startedAt: 35, asks: [question] },
  ],
  ["it is done and starts again", "working", 35, null, { startedAt: 35, partState: "done" }],
  [
    "it is done and starts again beside an earlier session",
    "working",
    35,
    {},
    { startedAt: 35, partState: "done", hasOpenPullRequest: true },
  ],
  [
    "it starts again after its session was archived",
    "working",
    35,
    { archivedAt: 70 },
    { startedAt: 35 },
  ],
  ["it starts again after a failure", "working", 35, fails, { startedAt: 35 }],
  [
    "the project is archived while it starts",
    "suggested",
    10,
    null,
    { startedAt: 35, isPutAway: true },
  ],
  [
    "the project is archived before its session runs",
    "idle",
    50,
    {},
    { startedAt: 35, isPutAway: true },
  ],

  [
    "the project is archived",
    "idle",
    50,
    works,
    { isPutAway: true, hasOpenPullRequest: true, asks: [question] },
  ],
  ["the project with a failure is archived", "idle", 50, fails, { isPutAway: true }],
  [
    "the project with a start is archived",
    "suggested",
    10,
    null,
    { isPutAway: true, waitsSince: 15 },
  ],
  [
    "the project with a done part is archived",
    "resolved",
    20,
    works,
    { isPutAway: true, partState: "done" },
  ],
  ["the project was archived after it", "archived", 70, { archivedAt: 70 }, { isPutAway: true }],
];

test.each(cases)("when %s the thread is %s", (_, state, since, own, facts = {}) => {
  expect(threadState({ ...plan, session: own && { ...session, ...own }, ...facts })).toEqual({
    state,
    since,
  });
});

test("every state has a case", () => {
  expect(new Set(cases.map(([, state]) => state))).toEqual(new Set(missionThreadStates));
});

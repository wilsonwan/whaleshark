import type { MissionAsk, MissionPart } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import type { Session } from "../sessions";
import { day, minute, needing, session, T0 } from "../test/sessions";
import { groupThreads, listOfThreads, namedLike, neighbourOf } from "./thread-groups";
import { defaultView } from "./thread-view";
import {
  cardWords,
  type GivenThreads,
  type NamedThread,
  standingsIn,
  type Thread,
  threadName,
  threadsOf,
  threadWords,
} from "./threads";

const inPart = (part = "basket") => ({ mission: { id: "shop", part } });
const chat = (fields: Parameters<typeof session>[1] = {}) =>
  session("chat", {
    mission: { id: "shop" },
    state: "done",
    lastActivity: T0 - 60 * minute,
    ...fields,
  });
const part = (fields: Partial<MissionPart> = {}): MissionPart => ({
  id: "basket",
  title: "Basket",
  detail: "",
  state: "working",
  note: "",
  session: "s",
  pullRequests: [],
  updatedAt: T0 - 90 * minute,
  ...fields,
});
const ask = (fields: Partial<MissionAsk> = {}): MissionAsk => ({
  id: "ask",
  kind: "question",
  text: "Which colour?",
  choices: [],
  blocks: true,
  part: "basket",
  session: null,
  item: null,
  at: T0 - 5 * minute,
  ...fields,
});
const pull = (state: "open" | "draft" | "merged") => ({ pullRequests: [{ number: 7, state }] });
const own = (fields: Parameters<typeof session>[1] = {}) =>
  session("s", { ...inPart(), state: "done", lastActivity: T0 - 30 * minute, ...fields });
const child = (fields: Parameters<typeof session>[1] = {}) =>
  session("child", { ...inPart(), parent: "s", state: "done", ...fields });
const landing = (state: "open" | "draft" = "open") => ({
  pullRequest: {
    number: 7,
    state,
    checks: "pending",
    failed: 0,
    pending: 1,
    landing: true,
  } as const,
});
const failed = own({ state: "error" });

interface Case {
  parts?: Partial<MissionPart>;
  sessions?: readonly Session[];
  asks?: MissionAsk[];
  archived?: boolean;
  unread?: boolean;
  named?: GivenThreads["named"];
  cutOff?: string[];
}

const given = ({ parts, sessions = [own()], asks = [], ...more }: Case): GivenThreads => ({
  mission: {
    id: "shop",
    archivedAt: more.archived ? T0 : null,
  },
  parts: [part(parts)],
  asks,
  machine: "local",
  whole: (id) => id,
  sessions: more.unread
    ? undefined
    : sessions.some(({ id }) => id === "chat")
      ? sessions
      : [chat(), ...sessions],
  ...(more.named && { named: more.named }),
  ...(more.cutOff && { cutOff: more.cutOff }),
});
const threadIn = (one: Case) => threadsOf(given(one))[0]!;

const busy = { state: "working" } as const;
const waitsForLimit = { limitWait: { resetsAt: null, action: "continue" as const } };

test.each<[string, Thread["state"], Case]>([
  ["its session is archived", "archived", { sessions: [own({ archivedAt: 1 })] }],
  [
    "it is archived while a subagent asks",
    "archived",
    {
      sessions: [own({ archivedAt: 1 }), needing("child", "approval", 1, inPart())],
    },
  ],
  ["it is done and archived", "archived", { parts: { state: "done" }, sessions: [] }],
  ["the app does not hold its session", "archived", { sessions: [] }],
  ["the sessions were not read yet", "idle", { unread: true }],
  ["it is done", "resolved", { parts: { state: "done" } }],
  ["it is done without a session", "resolved", { parts: { state: "done", session: null } }],
  ["it is done with a pull request", "resolved", { parts: { state: "done", ...pull("open") } }],
  ["it is done and failed", "resolved", { parts: { state: "done" }, sessions: [failed] }],
  [
    "it is done, but runs again",
    "working",
    { parts: { state: "done" }, sessions: [own({ state: "working" })] },
  ],
  [
    "it is done, but asks again",
    "waiting",
    { parts: { state: "done" }, sessions: [needing("s", "approval", 1, inPart())] },
  ],
  ["it has no session", "suggested", { parts: { state: "next", session: null } }],
  [
    "it has no session, and the coordinator asks about it",
    "suggested",
    { parts: { state: "next", session: null }, asks: [ask()] },
  ],
  ["its session asks", "waiting", { sessions: [needing("s", "question", 1, inPart())] }],
  [
    "a subagent asks while it works",
    "waiting",
    {
      sessions: [
        own({ state: "working" }),
        needing("child", "approval", 1, { ...inPart(), parent: "s" }),
      ],
    },
  ],
  [
    "the coordinator asks about it while it works",
    "waiting",
    { sessions: [own({ state: "working" })], asks: [ask()] },
  ],
  [
    "the coordinator asks about its session",
    "waiting",
    { asks: [ask({ part: null, session: "s", kind: "unheard-of" })] },
  ],
  ["the coordinator asks about another", "idle", { asks: [ask({ part: "till" })] }],
  [
    "the coordinator asks about another, and shows something of this one",
    "idle",
    { asks: [ask({ part: "till", session: "s" })] },
  ],
  ["it failed, and the coordinator works", "waiting", { sessions: [chat(busy), failed] }],
  [
    "it failed, and the coordinator had a turn since",
    "waiting",
    { sessions: [chat({ lastActivity: T0 }), failed] },
  ],
  ["it failed, and the coordinator has had no turn since", "waiting", { sessions: [failed] }],
  [
    "it failed, and the coordinator is stopped",
    "waiting",
    { sessions: [chat({ state: "stopped" }), failed] },
  ],
  ["it failed with a pull request", "waiting", { parts: pull("open"), sessions: [failed] }],
  ["it works", "working", { sessions: [own({ state: "working" })] }],
  [
    "it works with a pull request",
    "working",
    { parts: pull("open"), sessions: [own({ state: "working" })] },
  ],
  ["a subagent works", "working", { sessions: [own(), child({ state: "working" })] }],
  ["it has a message queued", "working", { sessions: [own({ queue: { count: 1, version: 1 } })] }],
  [
    "it was stopped with a message queued",
    "idle",
    { sessions: [own({ state: "stopped", queue: { count: 1, version: 1 } })] },
  ],
  ["it waits for a limit", "working", { sessions: [own({ state: "error", ...waitsForLimit })] }],
  [
    "its pull request merges by itself",
    "landing",
    { parts: pull("open"), asks: [ask({ kind: "look" })], sessions: [own(landing())] },
  ],
  [
    "it works while its pull request merges by itself",
    "working",
    { sessions: [own({ state: "working", ...landing() })] },
  ],
  ["a draft would merge by itself", "idle", { sessions: [own(landing("draft"))] }],
  [
    "it is done, and its pull request merges by itself",
    "resolved",
    { parts: { state: "done" }, sessions: [own(landing())] },
  ],
  ["it has an open pull request", "review", { parts: pull("open") }],
  ["it has a draft", "idle", { parts: pull("draft") }],
  ["its pull request is merged", "idle", { parts: pull("merged") }],
  ["there is something to look at", "review", { asks: [ask({ kind: "look" })] }],
  [
    "there is something to look at, and a question",
    "waiting",
    { asks: [ask({ kind: "look" }), ask({ id: "other" })] },
  ],
  ["it rests", "idle", {}],
  ["the person stopped it", "idle", { sessions: [own({ state: "stopped" })] }],
  ["its part has a state that is not known", "idle", { parts: { state: "paused" } }],
  [
    "it is done in an archived project",
    "resolved",
    { archived: true, parts: { state: "done" }, sessions: [] },
  ],
  [
    "it never began in an archived project",
    "suggested",
    { archived: true, parts: { state: "next", session: null }, sessions: [] },
  ],
  [
    "it was under way in an archived project",
    "idle",
    { archived: true, parts: pull("open"), sessions: [own({ archivedAt: 1 })] },
  ],
])("when %s, it is %s", (_, state, one) => {
  expect(threadIn(one).state).toBe(state);
});

const named = (fields: Partial<NamedThread> = {}): NamedThread => ({
  mission: "shop",
  title: "The basket",
  state: "landing",
  since: T0 - 3 * minute,
  session: "s",
  about: "",
  createdAt: T0 - 4 * day,
  ...fields,
});

const working = new Map([["basket", named({ state: "working", session: "s" })]]);
const away = { machine: "far", startedOn: "local", startedBy: "s" };

test("a session started on another computer asks while the server still says working", () => {
  const at = T0 - minute;
  const request = needing("far", "approval", at, {
    ...away,
    line: { kind: "request", text: "Run the checks?" },
  });
  const here = [chat(), own({ pinnedAt: T0 - day })];
  const project = given({ sessions: [...here, request] });
  expect(threadsOf(project)[0]!.state).toBe("waiting");
  const start = { ...project, named: working };
  const waiting = threadsOf(start);
  expect(waiting[0]).toMatchObject({
    id: "basket",
    session: "s",
    title: "The basket",
    created: T0 - 4 * day,
    pinned: true,
    state: "waiting",
    line: "Run the checks?",
    since: at,
  });
  const answered = { ...start, sessions: [...here, session("far", away)] };
  expect(threadsOf(answered, waiting)[0]).toMatchObject({
    state: "working",
    pinned: true,
    line: "",
    since: T0 - 3 * minute,
  });
});

const previous = own({ state: "error", line: { kind: "answer", text: "No room left" } });

test("a thread starting again leaves its last failure behind", () => {
  const parts = { note: "Getting started" };
  const starting = threadIn({ named: working, parts, sessions: [previous] });
  expect(starting).toMatchObject({
    state: "working",
    failed: false,
    line: "Getting started",
    since: T0 - 3 * minute,
  });
  expect(threadName(starting, "3m")).toBe("The basket, Working, Getting started, 3m");
  const running = own({ id: "new", ...busy, line: { kind: "step", text: "Counting items" } });
  const next = new Map([["basket", named({ state: "working", session: "new" })]]);
  expect(threadIn({ named: next, parts, sessions: [previous, running] })).toMatchObject({
    session: "new",
    line: "Counting items",
    failed: false,
  });
  expect(threadIn({ parts, sessions: [previous] })).toMatchObject({
    state: "waiting",
    failed: true,
    line: "No room left",
  });
});

test("a request or a coordinator question still needs an answer during a restart", () => {
  const secret = needing("far", "secret", T0 - minute, {
    ...away,
    line: { kind: "request", text: "The key of the shop" },
  });
  expect(threadIn({ named: working, sessions: [previous, secret] })).toMatchObject({
    state: "waiting",
    failed: false,
    line: "Secret",
    since: T0 - minute,
  });
  const question = ask({ part: null, session: "s" });
  const look = ask({ id: "look", kind: "look", at: T0 - 10 * minute, blocks: false });
  const restart = { named: working, sessions: [previous] };
  expect(threadIn({ ...restart, asks: [look, question] })).toMatchObject({
    state: "waiting",
    failed: false,
    line: question.text,
    since: question.at,
  });
  expect(threadIn({ ...restart, asks: [look] })).toMatchObject({
    state: "working",
    line: "Getting started",
  });
});

test("other states from the server win over the part and the table", () => {
  const says = (fields: Partial<NamedThread>, one: Case = {}) =>
    threadIn({ ...one, named: new Map([["basket", named(fields)]]) });
  expect(says({}, { sessions: [own({ state: "working" })] })).toMatchObject({
    title: "The basket",
    state: "landing",
    since: T0 - 3 * minute,
    created: T0 - 4 * day,
  });
  expect(says({ state: "unheard-of" }).state).toBe("idle");
  expect(says({ state: "landing" }, { asks: [ask()] }).state).toBe("landing");
  expect(says({ state: "queued", session: null })).toMatchObject({
    state: "queued",
    session: null,
    line: "Starts when there is room",
  });
  expect(
    says({ state: "suggested", session: null, about: "Asked for by two friends" }),
  ).toMatchObject({ line: "Asked for by two friends", since: null });
});

test("a thread on another computer says which, in the list, on its card and in words", () => {
  const on = { computer: "3f1c2a90-7b64-4d15-9e02-5a8b6c7d1e2f", name: "Desk", session: "there" };
  const elsewhere = (
    fields: Partial<NamedThread>,
    parts: Partial<MissionPart> = {},
    cutOff: string[] = [],
  ) =>
    threadIn({
      cutOff,
      parts: { session: null, ...parts },
      sessions: [],
      named: new Map([["basket", named({ session: null, on, ...fields })]]),
    });
  const works = elsewhere({ state: "working" }, { note: "Testing" });
  expect(works).toMatchObject({
    state: "working",
    session: null,
    on: "Desk",
    isOutOfReach: false,
    line: "On Desk · Testing",
    active: T0 - 3 * minute,
  });
  expect(cardWords(works)).toBe("Working. The basket. On Desk · Testing");
  expect(threadName(works, "3m")).toBe("The basket, Working, On Desk · Testing, 3m");
  const away = elsewhere({ state: "working", on: { ...on, unreachable: true } });
  expect(away).toMatchObject({ line: "On Desk, which is away", isOutOfReach: true });
  expect(elsewhere({ state: "resolved" }, { state: "done", note: "Testing" }).line).toBe("On Desk");
  expect(elsewhere({ state: "idle" }, {}, [`away-for:${on.computer}:there`]).line).toBe(
    "On Desk · Stopped by the pause",
  );
  expect(threadIn({}).on).toBeNull();
});

test("without a word of the server about a thread, as in an archived project, the plan says where it ran", () => {
  const on = { computer: "3f1c2a90-7b64-4d15-9e02-5a8b6c7d1e2f", name: "Desk", session: "there" };
  const ran = (state: string) =>
    threadIn({ archived: true, parts: { session: null, on, state }, sessions: [] });
  expect(ran("working")).toMatchObject({ state: "idle", session: null, on: "Desk" });
  expect(ran("working").line).toMatch(/^On Desk/);
  expect(ran("done")).toMatchObject({ state: "resolved", line: "On Desk" });
});

test("a thread that the server names is shown before its part is read, in its own project only", () => {
  const threads = threadsOf(
    given({
      named: new Map([
        ["till", named({ title: "Till" })],
        ["other", named({ mission: "garden" })],
      ]),
    }),
  );
  expect(threads.map(({ id }) => id)).toEqual(["basket", "till"]);
});

test.each(["working", "checking", "done"])(
  "a %s part without its conversation stays resolved with its note",
  (state) => {
    const parts = { state, session: null, note: "The handle fits", detail: "Make a basket" };
    const given = { parts, sessions: [], asks: [ask()] };
    const current = named({ state: "resolved", session: null, about: parts.note });
    const old = named({ state: "suggested", session: null, about: parts.detail });
    const kept = {
      id: "basket",
      state: "resolved",
      line: parts.note,
      session: null,
      failed: false,
      unread: false,
      since: part().updatedAt,
    };
    for (const archived of [false, true]) {
      const project = { ...given, archived };
      expect(threadIn(project)).toMatchObject({ ...kept, title: "Basket" });
      expect(threadIn({ ...project, named: new Map([["basket", old]]) })).toMatchObject({
        ...kept,
        title: "Basket",
        created: old.createdAt,
      });
      expect(threadIn({ ...project, named: new Map([["basket", current]]) })).toMatchObject({
        ...kept,
        title: current.title,
        since: current.since,
        created: current.createdAt,
      });
    }
  },
);

test("a stale suggestion never supplies the line of a deleted conversation", () => {
  const old = named({ state: "suggested", session: null, about: "Try starting it again" });
  const parts = { state: "checking", session: null, detail: "Make a basket" };
  expect(threadIn({ parts, sessions: [], named: new Map([["basket", old]]) }).line).toBe("");
  const done = { ...old, state: "resolved" };
  expect(
    threadIn({
      parts: { ...parts, state: "done" },
      sessions: [],
      named: new Map([["basket", done]]),
    }).line,
  ).toBe("");
  const current = named({ state: "resolved", session: null, about: "The handle fits" });
  const [thread] = threadsOf({
    ...given({ named: new Map([["basket", current]]) }),
    parts: [],
    sessions: [],
  });
  expect(thread).toMatchObject({ state: "resolved", line: current.about, since: current.since });
});

test("a row says the first thing there is to say", () => {
  const line = (one: Case) => threadIn(one).line;
  const says = (kind: "answer" | "step" | "request", text: string) => ({ line: { kind, text } });
  const note = { note: "Testing" };
  const look = [ask({ kind: "look", text: "Look at the basket" })];
  const asks = needing("s", "approval", 1, { ...inPart(), ...says("request", "Run pnpm test") });
  expect(line({ sessions: [asks], asks: look })).toBe("Run pnpm test");
  expect(line({ sessions: [needing("s", "approval", 1, inPart())] })).toBe("Approval");
  expect(line({ sessions: [own(says("answer", "Done"))], asks: look })).toBe("Look at the basket");
  expect(line({ sessions: [own({ state: "error", ...says("answer", "No room left") })] })).toBe(
    "No room left",
  );
  expect(line({ parts: note, sessions: [own(says("step", "Reading"))] })).toBe("Reading");
  const hold = { reason: "Tests run", until: T0 };
  expect(line({ parts: note, sessions: [own({ hold })] })).toBe("Tests run");
  expect(line({ parts: { ...note, ...pull("open") } })).toBe("Testing");
  expect(line({ parts: pull("open") })).toBe("Pull request #7");
  expect(line({ sessions: [own(landing())] })).toBe("Pull request #7");
  expect(line({ sessions: [own({ state: "stopped" })] })).toBe("Stopped");
  expect(line({})).toBe("");
  expect(line({ parts: { state: "done", ...note } })).toBe("");
  const suggested = { state: "next", session: null, detail: "\n Three pages.\nWith pictures." };
  expect(line({ parts: suggested })).toBe("Three pages.");
  expect(line({ parts: { ...suggested, ...note } })).toBe("Testing");
});

test("a row says that the pause cut its session off, after a question or a failure", () => {
  const line = (one: Case) => threadIn({ cutOff: ["chat", "s"], ...one }).line;
  const said = { line: { kind: "answer", text: "Half of it" } } as const;
  const parts = { note: "Testing", ...pull("open") };
  const stopped = own({ state: "stopped", ...said });
  expect(line({ parts, sessions: [stopped] })).toBe("Stopped by the pause");
  expect(line({ parts, sessions: [own(said)] })).toBe("Stopped by the pause");
  expect(line({ parts, sessions: [stopped], cutOff: ["chat"] })).toBe("Stopped");
  expect(line({ sessions: [stopped], asks: [ask()] })).toBe("Which colour?");
  expect(line({ sessions: [needing("s", "approval", 1, inPart())] })).toBe("Approval");
  const failure = own({ state: "error", line: { kind: "answer", text: "No room left" } });
  expect(line({ sessions: [failure] })).toBe("No room left");
  expect(line({ parts: { state: "done" }, sessions: [stopped] })).toBe("");
});

test("a row says that the person stopped its session before anything else that it said", () => {
  const line = (one: Case) => threadIn(one).line;
  const said = { line: { kind: "answer", text: "Half of it" } } as const;
  const stopped = own({ state: "stopped", ...said });
  const parts = { note: "Testing", ...pull("open") };
  expect(line({ sessions: [stopped] })).toBe("Stopped");
  expect(line({ parts, sessions: [stopped] })).toBe("Stopped");
  expect(line({ sessions: [own({ state: "stopped", ...said, ...landing() })] })).toBe("Stopped");
  expect(line({ parts, sessions: [stopped], asks: [ask()] })).toBe("Which colour?");
  expect(line({ sessions: [stopped, needing("child", "approval", 1, inPart())] })).toBe("Approval");
  expect(line({ parts, sessions: [stopped], cutOff: ["s"] })).toBe("Stopped by the pause");
  expect(line({ sessions: [stopped, child({ state: "working" })] })).toBe("Half of it");
  expect(line({ parts: { state: "done" }, sessions: [stopped] })).toBe("");
  const goesOn = own({ state: "working", line: { kind: "step", text: "Getting started" } });
  expect(line({ parts, sessions: [goesOn] })).toBe("Getting started");
});

test("a thread that works before it has a session shows the note of its part", () => {
  const named = new Map<string, NamedThread>([
    [
      "basket",
      {
        mission: "shop",
        title: "Basket",
        state: "working",
        since: T0 - minute,
        session: null,
        about: "",
        createdAt: T0 - minute,
      },
    ],
  ]);
  const parts = { session: null, note: "Getting started" };
  expect(threadIn({ named, parts, sessions: [] })).toMatchObject({
    state: "working",
    session: null,
    line: "Getting started",
    since: T0 - minute,
  });
});

test("the plan distinguishes a start from a deleted thread with the same note", () => {
  const parts = { session: null, note: "Getting started" };
  const read = (fields: Partial<MissionPart>, extra: Case = {}) =>
    threadIn({ parts: { ...parts, ...fields }, sessions: [], ...extra }).state;
  expect(read({})).toBe("working");
  expect(read({}, { asks: [ask()] })).toBe("waiting");
  expect(read({ starting: true, note: "Preparing a folder" })).toBe("working");
  expect(read({ starting: false })).toBe("resolved");
  expect(read({ deletedWithFolder: true })).toBe("resolved");
  expect(read({ state: "checking" })).toBe("resolved");
  expect(read({}, { archived: true })).toBe("resolved");
  const suggested = named({ state: "suggested", session: null });
  const listed = { named: new Map([["basket", suggested]]) };
  expect(read({}, listed)).toBe("resolved");
  expect(read({ starting: true }, listed)).toBe("working");
});

test("the secret that a subagent asks for stays hidden", () => {
  const secret = needing("child", "secret", 1, {
    ...inPart(),
    parent: "s",
    line: { kind: "request", text: "The key of the shop" },
  });
  expect(threadIn({ sessions: [own(), secret] }).line).toBe("Secret");
});

test("its age counts from what its state began with", () => {
  const since = (one: Case) => threadIn(one).since;
  expect(since({ sessions: [own({ state: "working", workingSince: 5 })] })).toBe(5);
  expect(since({ sessions: [own(), child({ state: "working", workingSince: 6 })] })).toBe(6);
  expect(since({ sessions: [needing("s", "approval", 7, inPart())], asks: [ask()] })).toBe(7);
  expect(since({ asks: [ask({ kind: "look", at: 1 }), ask({ at: 8 })] })).toBe(8);
  expect(since({ parts: { state: "done", updatedAt: 9 } })).toBe(9);
  expect(since({ sessions: [own({ lastActivity: 10 })] })).toBe(10);
  expect(since({ parts: { state: "next", session: null } })).toBeNull();
});

test("a thread says its state in words, also a failed one and one to look at", () => {
  expect(threadWords(threadIn({ sessions: [failed] }))).toBe("Failed, waiting on you");
  expect(threadWords(threadIn({ asks: [ask({ kind: "look" })] }))).toBe("Something to look at");
  expect(threadWords(threadIn({ parts: pull("open"), asks: [ask({ kind: "look" })] }))).toBe(
    "Ready for review",
  );
  const unread = threadIn({ parts: { note: "Testing" }, sessions: [own({ unread: true })] });
  expect(threadName(unread, "3h")).toBe("Basket, Idle, Testing, 3h, unread");
});

test("a thread that did not change stays the same object", () => {
  const parts = ["basket", "till"].map((id) => part({ id, session: id }));
  const till = own(inPart("till"));
  const rows = (text: string) => [
    session("basket", {
      ...inPart(),
      state: "working",
      lastActivity: T0,
      line: { kind: "step", text },
    }),
    { ...till, id: "till" } as Session,
  ];
  const before = threadsOf({ ...given({ sessions: rows("One") }), parts });
  const after = threadsOf({ ...given({ sessions: rows("Two") }), parts }, before);
  expect(after).not.toBe(before);
  expect(after[0]!.line).toBe("Two");
  expect(after[1]).toBe(before[1]);
  expect(threadsOf({ ...given({ sessions: rows("Two") }), parts }, after)).toBe(after);
});

const thread = (id: string, state: Thread["state"], fields: Partial<Thread> = {}): Thread => ({
  id,
  title: id,
  state,
  session: id,
  on: null,
  isOutOfReach: false,
  line: "",
  failed: false,
  stopped: false,
  looks: false,
  unread: false,
  pinned: false,
  created: T0,
  active: T0,
  since: T0,
  ...fields,
});
const shown = (threads: readonly Thread[], view: Partial<typeof defaultView> = {}) =>
  groupThreads(threads, { ...defaultView, ...view }, T0).map(
    ({ key, threads: members }) => `${key}: ${members.map(({ id }) => id).join(" ")}`,
  );

const some = [
  thread("a", "archived"),
  thread("b", "resolved"),
  thread("c", "suggested", { created: 1 }),
  thread("d", "suggested"),
  thread("e", "idle", { created: T0 - 8 * day }),
  thread("f", "landing", { created: T0 - 6 * day }),
  thread("g", "queued", { created: T0 - day, active: T0 - 2 }),
  thread("h", "working", { active: T0 - 1 }),
  thread("i", "review"),
  thread("j", "waiting"),
  thread("k", "idle", { pinned: true }),
  thread("l", "resolved", { pinned: true, created: 1 }),
];

test("the groups by state have an order, and empty ones are left out", () => {
  expect(shown(some)).toEqual([
    "pinned: k",
    "waiting: j",
    "review: i",
    "working: h g",
    "landing: f",
    "idle: e",
    "suggested: c d",
    "resolved: b l",
    "archived: a",
  ]);
  expect(shown([some[4]!])).toEqual(["idle: e"]);
});

test("by date and without groups, what has not begun or is over stays last", () => {
  const last = ["suggested: c d", "resolved: b l", "archived: a"];
  expect(shown(some, { group: "date" })).toEqual([
    "pinned: k",
    "today: h i j",
    "yesterday: g",
    "week: f",
    "earlier: e",
    ...last,
  ]);
  expect(shown(some, { group: "none" })).toEqual(["pinned: k", "every: h i j g f e", ...last]);
  expect(shown(some, { group: "none", sort: "active", resolved: false, archived: false })).toEqual([
    "pinned: k",
    "every: e f i j h g",
    "suggested: c d",
  ]);
});

describe("sorted by name", () => {
  const titled = (id: string, title: string, fields: Partial<Thread> = {}) =>
    thread(id, "idle", { title, ...fields });

  test("every group goes from A to Z, and the same names from new to old", () => {
    const threads = [
      titled("ten", "Step 10"),
      titled("nine", "Step 9", { created: 1 }),
      titled("tills", "tills"),
      titled("basket", "Basket"),
      titled("old", "tills", { created: 1 }),
      titled("apples", "apples"),
      titled("wave", "Wave", { pinned: true }),
      titled("sea", "sea", { pinned: true, created: 1 }),
      thread("d", "suggested", { title: "Try it" }),
      thread("c", "suggested", { title: "Guide" }),
    ];
    expect(shown(threads, { sort: "name" })).toEqual([
      "pinned: sea wave",
      "idle: apples basket nine ten tills old",
      "suggested: c d",
    ]);
    expect(shown(threads)).toContain("suggested: d c");
  });

  test("a day is that of the creation, with the names in order", () => {
    const threads = [
      titled("b", "B", { active: 1 }),
      titled("c", "C", { created: T0 - day }),
      titled("a", "A", { created: T0 - 1, active: 1 }),
      titled("d", "D", { created: T0 - day - 1 }),
    ];
    expect(shown(threads, { group: "date", sort: "name" })).toEqual([
      "today: a b",
      "yesterday: c d",
    ]);
  });
});

test("a day begins at midnight", () => {
  const midnight = new Date(T0).setHours(0, 0, 0, 0);
  const threads = [
    thread("a", "idle", { created: midnight }),
    thread("b", "idle", { created: midnight - 1 }),
  ];
  expect(shown(threads, { group: "date" })).toEqual(["today: a", "yesterday: b"]);
});

test("a search finds names however they are written", () => {
  expect(namedLike([thread("Basket", "idle"), thread("Till", "idle")], " bAS ")).toHaveLength(1);
});

const many = (count: number, state: Thread["state"]) =>
  Array.from({ length: count }, (_, index) =>
    thread(`${state}${index + 1}`, state, { created: T0 - index }),
  );
/** What is on the screen of a list where the groups named in `whole` show all of their rows. */
function listed(
  threads: readonly Thread[],
  {
    query = "",
    whole = [],
    folded = [],
    ...view
  }: Partial<typeof defaultView> & {
    query?: string;
    whole?: readonly string[];
    folded?: readonly string[];
  } = {},
) {
  const { groups, rows } = listOfThreads(
    threads,
    {
      query,
      view: { ...defaultView, ...view },
      isOpen: (group) => !folded.includes(group),
      isWhole: (group) => whole.includes(group),
    },
    T0,
  );
  expect(rows).toEqual(groups.flatMap((group) => group.rows));
  return groups.map(
    (group) =>
      `${group.key} ${group.threads.length}: ${group.rows.length} shown, ${group.left} left` +
      (group.isLong ? ", long" : ""),
  );
}

describe("a long group", () => {
  const threads = [...many(7, "idle"), ...many(5, "working"), ...many(6, "resolved")];

  test("has its first five threads until the person asks for all of them", () => {
    const short = "working 5: 5 shown, 0 left";
    expect(listed(threads)).toEqual([
      short,
      "idle 7: 5 shown, 2 left, long",
      "resolved 6: 5 shown, 1 left, long",
    ]);
    expect(listed(threads, { whole: ["idle"] })).toEqual([
      short,
      "idle 7: 7 shown, 0 left, long",
      "resolved 6: 5 shown, 1 left, long",
    ]);
    expect(listed(threads, { folded: ["idle", "resolved"], whole: ["resolved"] })).toEqual([
      short,
      "idle 7: 0 shown, 2 left, long",
      "resolved 6: 0 shown, 0 left, long",
    ]);
    expect(listed(threads, { group: "date" })).toEqual([
      "today 12: 5 shown, 7 left, long",
      "resolved 6: 5 shown, 1 left, long",
    ]);
  });

  test("shows every match of a search, and is whole without groups", () => {
    expect(listed(threads, { query: "idle" })).toEqual(["idle 7: 7 shown, 0 left"]);
    expect(listed(threads, { group: "none" })).toEqual([
      "every 12: 12 shown, 0 left",
      "resolved 6: 5 shown, 1 left, long",
    ]);
  });

  test("the keys reach a deleted conversation and skip a suggestion", () => {
    const rows = [
      thread("one", "idle"),
      thread("idea", "suggested", { session: null }),
      thread("two", "resolved", { session: null }),
    ];
    expect(neighbourOf("one", 1, rows, rows, defaultView, T0)?.id).toBe("two");
    expect(neighbourOf("two", -1, rows, rows, defaultView, T0)?.id).toBe("one");
  });

  test("gives the keys only what is on the screen, and a place to one that is not", () => {
    const folds = { isOpen: () => true, isWhole: () => false };
    const { rows } = listOfThreads(threads, { query: "", view: defaultView, ...folds }, T0);
    expect(
      rows
        .map(({ id }) => id)
        .slice(5)
        .join(" "),
    ).toBe("idle1 idle2 idle3 idle4 idle5 resolved1 resolved2 resolved3 resolved4 resolved5");
    const next = (id: string, step: 1 | -1) =>
      neighbourOf(id, step, threads, rows, defaultView, T0)?.id;
    expect(next("idle5", 1)).toBe("resolved1");
    expect(next("resolved1", -1)).toBe("idle5");
    expect([next("idle7", -1), next("idle7", 1)]).toEqual(["idle5", "resolved1"]);
  });
});

test.each<[string, number, Session[]]>([
  ["nothing runs", 0, [chat(), own()]],
  ["only the coordinator works", 0, [chat(busy), own()]],
  ["a thread works", 1, [chat(), own(busy)]],
  ["a thread is queued", 1, [chat(), own({ hold: { reason: "Two run already" } as never })]],
  ["a subagent of a thread works", 1, [chat(), own(), child(busy)]],
  [
    "two sessions of one thread work",
    1,
    [chat(), own(busy), session("later", { ...inPart(), ...busy, created: 5 })],
  ],
  ["two threads work", 2, [chat(), own(busy), session("t", { ...inPart("till"), ...busy })]],
  ["a thread works and asks", 0, [chat(), own(busy), needing("child", "approval", 1, inPart())]],
  ["a thread is archived", 0, [chat(), own({ ...busy, archivedAt: 1 })]],
  ["a thread failed and the coordinator goes on", 0, [chat(busy), failed]],
  ["a thread waits for a usage limit", 1, [chat(), own({ state: "error", ...waitsForLimit })]],
  [
    "a session that a thread started on another computer works",
    1,
    [
      chat({ machine: "a", id: "a/chat" }),
      own({ machine: "a", id: "a/s" }),
      session("b/far", { machine: "b", startedBy: "a/s", startedOn: "a", ...busy } as never),
    ],
  ],
])("%s, so %i threads work", (_, working, sessions) => {
  const [[key, standing] = []] = standingsIn(sessions);
  expect(key).toBe(`${sessions[0]!.machine}/shop`);
  expect(standing).toEqual({
    working,
    active: Math.max(...sessions.map(({ lastActivity }) => lastActivity)),
  });
  expect(standingsIn(sessions)).toBe(standingsIn(sessions));
});

test("projects with the same id on two computers are counted apart", () => {
  const rows = [chat(), own(busy), session("x", { ...inPart(), ...busy, machine: "other" })];
  expect([...standingsIn(rows)].map(([key, { working }]) => `${key} ${working}`)).toEqual([
    "local/shop 1",
    "other/shop 1",
  ]);
});

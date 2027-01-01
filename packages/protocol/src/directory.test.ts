import { describe, expect, test } from "vite-plus/test";
import {
  maxSessionLineLength,
  maxThreadAboutLength,
  cursorSchema,
  machineIconOf,
  modelIdSchema,
  sessionContextSchema,
  sessionWorktreeSchema,
  thinkingLevelIdSchema,
  directoryChangedSchema,
  directorySubscribeParamsSchema,
  directorySubscribeResultSchema,
  entityKinds,
  entityListSchema,
} from "./directory.ts";

const epoch = "q8Jm3vX2bN5tR7wY9zA1cQ";

test("a removed worktree may carry evidence of cleanup", () => {
  const removed = { branch: "topic", state: "removed" };
  expect(sessionWorktreeSchema.parse(removed)).toEqual(removed);
  expect(sessionWorktreeSchema.parse({ ...removed, cleaned: true })).toEqual({
    ...removed,
    cleaned: true,
  });
  expect(sessionWorktreeSchema.safeParse({ ...removed, cleaned: false }).success).toBe(false);
});

describe("directory.subscribe params", () => {
  test("unknown fields in the params and the cursor are dropped", () => {
    expect(
      directorySubscribeParamsSchema.parse({ cursor: { epoch, seq: 2, page: 1 }, limit: 5 }),
    ).toEqual({ cursor: { epoch, seq: 2 } });
    expect(cursorSchema.parse({ epoch, seq: 2, extra: true })).toEqual({ epoch, seq: 2 });
  });
});

describe("entities", () => {
  const machine = (fields: Record<string, unknown> = {}) => ({
    kind: "machine",
    id: "m1",
    seq: 1,
    data: { name: "workstation" },
    ...fields,
  });

  test("unknown fields of an entity and of its data are dropped", () => {
    expect(
      entityListSchema.parse([machine({ data: { name: "w", os: "linux" }, removed: false })]),
    ).toEqual([{ kind: "machine", id: "m1", seq: 1, data: { name: "w" } }]);
  });

  test("a project can report a missing or restored folder and older servers can omit the check", () => {
    const project = { kind: "project", id: "p", seq: 1 };
    const data = { name: "One", path: "/one" };
    for (const check of [{}, { folderMissing: true }, { folderMissing: false }]) {
      const entity = { ...project, data: { ...data, ...check } };
      expect(entityListSchema.parse([entity])).toEqual([entity]);
    }
  });

  test("a server's id is a lowercase UUID, and may be absent", () => {
    const withId = (serverId: unknown) => machine({ data: { name: "w", serverId } });
    const valid = withId("11111111-1111-4111-8111-111111111111");
    expect(entityListSchema.parse([valid, withId("local"), withId("A".repeat(36))])).toEqual([
      valid,
    ]);
  });

  test("an entity of a kind this version does not know is left out, without failing", () => {
    expect(
      entityListSchema.parse([
        { kind: "worktree", id: "w1", seq: 2, data: { path: "/src" } },
        machine(),
        { kind: "Session", id: "s1", seq: 3, data: {} },
      ]),
    ).toEqual([machine()]);
  });

  test("a machine's host name is kept, and absent from an older server", () => {
    const data = { name: "Studio", hostName: "workstation" };
    expect(entityListSchema.parse([machine({ data })])).toEqual([machine({ data })]);
    expect(entityListSchema.safeParse([machine({ data: { name: "w" } })]).success).toBe(true);
  });

  test("a machine's icons are open strings, and the first known one is its icon", () => {
    const data = { name: "w", hostName: "w", icon: "toaster", detectedIcon: "laptop" };
    expect(entityListSchema.parse([machine({ data })])).toEqual([machine({ data })]);
    expect(machineIconOf(data)).toBe("laptop");
    expect(machineIconOf({ icon: "board", detectedIcon: "laptop" })).toBe("board");
    expect(machineIconOf({ icon: "", detectedIcon: "laptop" })).toBe("laptop");
    expect(machineIconOf({ icon: "toaster" })).toBeUndefined();
    expect(machineIconOf({})).toBeUndefined();
  });

  test("an entity of a known kind whose data it cannot read is left out, and the rest is kept", () => {
    const newer = machine({ id: "m2", data: { name: 42 } });
    expect(entityListSchema.parse([newer, machine()])).toEqual([machine()]);
    expect(entityListSchema.parse([machine({ data: {} })])).toEqual([]);
  });

  test("a broken entity of an unknown kind still fails: every entity has kind, id, seq and data", () => {
    for (const entity of [
      { id: "w1", seq: 1, data: {} },
      { kind: "worktree", seq: 1, data: {} },
      { kind: "worktree", id: "w1", seq: -1, data: {} },
      { kind: "worktree", id: "w1", seq: 1, data: [] },
    ]) {
      expect(entityListSchema.safeParse([entity]).success, JSON.stringify(entity)).toBe(false);
    }
  });
});

describe("a thread of a mission", () => {
  const thread = {
    mission: "m".repeat(22),
    title: "Basket",
    state: "working",
    since: 1,
    session: "s",
    about: "",
    origin: "coordinator",
    resolvedAt: null,
    resolvedBy: null,
    createdAt: 1,
  };
  const parse = (data: object) => entityKinds["mission-thread"].data.safeParse(data);

  test("a deleted conversation can carry the cause outside the plan", () => {
    const gone = { ...thread, state: "resolved", session: null, deletedWithFolder: true };
    expect(parse(gone)).toEqual({ success: true, data: gone });
    expect(parse({ ...gone, deletedWithFolder: "unknown" })).toEqual({
      success: true,
      data: { ...gone, deletedWithFolder: undefined },
    });
  });

  test("words from a later server are kept, and fields it does not know are dropped", () => {
    const later = { ...thread, state: "merging", origin: "guest", resolvedBy: "guest" };
    expect(parse(later)).toEqual({ success: true, data: later });
    expect(parse({ ...thread, later: 1 })).toEqual({ success: true, data: thread });
    expect(parse({ removed: true })).toEqual({ success: true, data: { removed: true } });
  });

  test("one on another computer says which, also while nobody knows its session there", () => {
    const on = { computer: "7d1f0c52-3a84-4b6e-9f2d-5c8a1e6b0d94", name: "Desk", session: null };
    const read = (more: object) => parse({ ...thread, session: null, on: { ...on, ...more } });
    for (const more of [{}, { session: "s" }, { unreachable: true }])
      expect(read(more).data).toMatchObject({ on: { ...on, ...more } });
    expect(read({ later: 1 }).data).toEqual({ ...thread, session: null, on });
    for (const more of [{ computer: "desk" }, { name: "" }, { session: "" }])
      expect(read(more).success).toBe(false);
  });

  test("a broken one is left out alone", () => {
    const entity = (data: object) => ({ kind: "mission-thread", id: "t", seq: 1, data });
    for (const broken of [
      { ...thread, mission: "m" },
      { ...thread, state: "Working on it" },
      { ...thread, about: "a".repeat(maxThreadAboutLength + 1) },
      { ...thread, since: -1 },
      { removed: false },
    ])
      expect(entityListSchema.parse([entity(broken), entity(thread)])).toEqual([entity(thread)]);
  });
});

describe("a session's request", () => {
  const data = {
    project: "p",
    agent: "fake",
    title: "",
    state: "needs-you",
    created: 1,
    lastActivity: 2,
  };
  const request = { id: "7c1e5b3a-4d2f-4e8a-9b6c-0a1b2c3d4e5f", kind: "approval", at: 3, seq: 4 };
  const parse = (fields: Record<string, unknown>) =>
    entityKinds.session.data.safeParse({ ...data, ...fields });

  test("a needs-you session carries its oldest open request", () => {
    expect(parse({ request })).toEqual({ success: true, data: { ...data, request } });
    expect(parse({ request: null })).toMatchObject({ success: true });
    expect(parse({})).toMatchObject({ success: true });
  });

  test("the request's kind is an open string, and its id and numbers are checked", () => {
    expect(parse({ request: { ...request, kind: "secret" } }).success).toBe(true);
    expect(parse({ request: { ...request, id: "x".repeat(65) } }).success).toBe(false);
    expect(parse({ request: { ...request, id: "a b" } }).success).toBe(false);
    expect(parse({ request: { ...request, at: -1 } }).success).toBe(false);
    expect(parse({ request: { ...request, seq: 1.5 } }).success).toBe(false);
    expect(parse({ request: { id: request.id, kind: "approval", at: 3 } }).success).toBe(false);
  });
});

describe("directory.subscribe result and directory.changed", () => {
  test("unknown fields in a result and an event are dropped", () => {
    expect(
      directorySubscribeResultSchema.parse({
        epoch,
        seq: 1,
        reset: true,
        entities: [],
        next: "page2",
      }),
    ).toEqual({ epoch, seq: 1, reset: true, entities: [] });
    expect(
      directoryChangedSchema.parse({ epoch, previous: 1, seq: 2, entities: [], removed: [] }),
    ).toEqual({ epoch, previous: 1, seq: 2, entities: [] });
  });

  test("an event may carry several changes: seq is above previous", () => {
    expect(
      directoryChangedSchema.safeParse({ epoch, previous: 1, seq: 5, entities: [] }).success,
    ).toBe(true);
    expect(
      directoryChangedSchema.safeParse({ epoch, previous: 5, seq: 5, entities: [] }).success,
    ).toBe(false);
    expect(
      directoryChangedSchema.safeParse({ epoch, previous: 6, seq: 5, entities: [] }).success,
    ).toBe(false);
  });
});

describe("a session's model, thinking level and context", () => {
  const data = {
    project: "p",
    agent: "fake",
    title: "",
    state: "idle",
    created: 1,
    lastActivity: 1,
    request: null,
  };

  test("a session without them still parses", () => {
    expect(entityKinds.session.data.parse(data)).toEqual(data);
  });

  test("a limit is at least 1, and used may pass it", () => {
    expect(sessionContextSchema.safeParse({ used: 0, limit: 1 }).success).toBe(true);
    expect(sessionContextSchema.safeParse({ used: 5, limit: 1 }).success).toBe(true);
    expect(sessionContextSchema.safeParse({ used: 0, limit: 0 }).success).toBe(false);
    expect(sessionContextSchema.safeParse({ used: 1.5, limit: 1 }).success).toBe(false);
    expect(sessionContextSchema.safeParse({ used: 1 }).success).toBe(false);
  });
});

describe("model and thinking level ids", () => {
  test.each([modelIdSchema, thinkingLevelIdSchema])(
    "holds U+0021 to U+007E other than a quote and a backslash",
    (schema) => {
      const allowed = Array.from({ length: 0x7e - 0x21 + 1 }, (_, index) =>
        String.fromCharCode(0x21 + index),
      ).filter((character) => character !== '"' && character !== "\\");
      for (const character of allowed) {
        expect(schema.safeParse(character).success, character).toBe(true);
      }
      for (const character of ['"', "\\", " ", "\u0020", "\u007f", "\u0000", "\u00e9", "\n"]) {
        expect(schema.safeParse(`a${character}b`).success, JSON.stringify(character)).toBe(false);
      }
    },
  );
});

describe("what a session's agent runs in the background", () => {
  test("a session can report work outside the turn and the background list", () => {
    const session = {
      project: "p",
      agent: "fake",
      title: "",
      state: "done",
      created: 1,
      lastActivity: 2,
    };
    const running = { ...session, hasRunningSubagents: true, unconfirmedCommands: true };
    expect(entityKinds.session.data.parse(running)).toEqual(running);
    expect(entityKinds.session.data.parse(session)).toEqual(session);
  });

  test("an entry may name an item and an end, and a later server's words are read", () => {
    const session = { project: "p", agent: "fake", title: "", created: 1, lastActivity: 2 };
    const work = { id: "w", kind: "command", text: "npm test", since: 3, canStop: true };
    const later = { ...work, kind: "robot", item: "i", end: { at: 4, how: "paused" } };
    const parse = (background?: unknown) =>
      entityKinds.session.data.safeParse({ ...session, state: "done", background });
    expect(parse([work, later])).toMatchObject({
      success: true,
      data: { background: [work, later] },
    });
    expect(parse().success).toBe(true);
  });
});

describe("a session's hold", () => {
  const data = {
    project: "p",
    agent: "fake",
    title: "",
    state: "working",
    created: 1,
    lastActivity: 2,
  };
  const hold = { reason: "pnpm build", until: 3 };
  const parse = (fields: Record<string, unknown>) =>
    entityKinds.session.data.safeParse({ ...data, ...fields });

  test("a held session carries its hold, and a session without one has null or nothing", () => {
    expect(parse({ hold })).toEqual({ success: true, data: { ...data, hold } });
    expect(parse({ hold: null })).toMatchObject({ success: true });
    expect(parse({})).toMatchObject({ success: true });
  });
});

describe("a session's plan", () => {
  const data = {
    project: "p",
    agent: "fake",
    title: "",
    state: "idle",
    created: 1,
    lastActivity: 1,
    request: null,
  };
  const parse = (plan: unknown) => entityKinds.session.data.safeParse({ ...data, plan });

  test("is absent from an older server, and kept when sent", () => {
    expect(entityKinds.session.data.parse(data)).not.toHaveProperty("plan");
    const plan = [
      { text: "Read the code", state: "done" },
      { text: "Fix the bug", state: "doing" },
      { text: "Run the tests", state: "todo" },
    ];
    expect(parse(plan)).toMatchObject({ success: true, data: { plan } });
  });

  test("a state a later server adds still parses", () => {
    expect(parse([{ text: "Wait", state: "blocked" }]).success).toBe(true);
  });
});

describe("a session's line", () => {
  const data = {
    project: "p",
    agent: "fake",
    title: "",
    state: "idle",
    created: 1,
    lastActivity: 1,
  };
  const read = (line: unknown) => entityKinds.session.data.parse({ ...data, line }).line;

  test("is absent from an older server, and kept when sent", () => {
    expect(entityKinds.session.data.parse(data)).not.toHaveProperty("line");
    for (const kind of ["request", "step", "answer"]) {
      expect(read({ kind, text: "Running pnpm test" })).toEqual({
        kind,
        text: "Running pnpm test",
      });
    }
    expect(read(null)).toBeNull();
  });

  test("a kind or a shape this version does not know is nothing to show", () => {
    expect(read({ kind: "forecast", text: "Rain" })).toBeNull();
    expect(read({ kind: "forecast", degrees: 3 })).toBeNull();
    expect(read({ kind: "step", text: "x".repeat(maxSessionLineLength + 1) })).toBeNull();
    expect(read({ kind: "step", text: "" })).toBeNull();
  });
});

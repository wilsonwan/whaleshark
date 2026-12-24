import { describe, expect, test } from "vite-plus/test";
import {
  maxPlanStepLength,
  maxPlanSteps,
  maxSessionLineLength,
  cursorSchema,
  machineIconOf,
  maxModelIdLength,
  maxThinkingLevelIdLength,
  modelIdSchema,
  sessionContextSchema,
  thinkingLevelIdSchema,
  directoryChangedSchema,
  directorySubscribeParamsSchema,
  directorySubscribeResultSchema,
  entityKinds,
  entityListSchema,
  maxBackgroundEntries,
  maxBackgroundTextLength,
  maxHoldReasonLength,
  maxRequestKindLength,
} from "./directory.ts";
import { eventExamples, methodExamples } from "./examples.ts";
import { methods } from "./methods.ts";

const epoch = "q8Jm3vX2bN5tR7wY9zA1cQ";
const params = (cursor: unknown) => directorySubscribeParamsSchema.safeParse({ cursor });

describe("directory.subscribe params", () => {
  test("the cursor is optional", () => {
    expect(params(undefined)).toEqual({ success: true, data: {} });
    expect(directorySubscribeParamsSchema.safeParse({}).success).toBe(true);
  });

  test("a seq from 0 to 2^53 - 1 is valid", () => {
    for (const seq of [0, 1, Number.MAX_SAFE_INTEGER]) {
      expect(params({ epoch, seq }).success, String(seq)).toBe(true);
    }
  });

  test.each([-1, 1.5, "3", 2 ** 53, null, Number.NaN])("a seq of %s is invalid", (seq) => {
    expect(params({ epoch, seq }).success).toBe(false);
  });

  test("an epoch of 1 to 100 characters is valid, and nothing else", () => {
    expect(params({ epoch: "e", seq: 0 }).success).toBe(true);
    expect(params({ epoch: "e".repeat(100), seq: 0 }).success).toBe(true);
    expect(params({ epoch: "🐋".repeat(100), seq: 0 }).success).toBe(true);
    expect(params({ epoch: "e".repeat(101), seq: 0 }).success).toBe(false);
    expect(params({ epoch: "e".repeat(500), seq: 0 }).success).toBe(false);
    expect(params({ epoch: "", seq: 0 }).success).toBe(false);
    expect(params({ epoch: 7, seq: 0 }).success).toBe(false);
    expect(params({ seq: 0 }).success).toBe(false);
  });

  test("a cursor that is not an object is invalid", () => {
    expect(params("q8Jm3vX2bN5tR7wY9zA1cQ:3").success).toBe(false);
    expect(params([epoch, 3]).success).toBe(false);
    expect(params(null).success).toBe(false);
  });

  test("unknown fields in the params and the cursor are dropped", () => {
    expect(
      directorySubscribeParamsSchema.parse({ cursor: { epoch, seq: 2, page: 1 }, limit: 5 }),
    ).toEqual({ cursor: { epoch, seq: 2 } });
    expect(cursorSchema.parse({ epoch, seq: 2, extra: true })).toEqual({ epoch, seq: 2 });
  });

  test("the method table holds these schemas", () => {
    expect(methods["directory.subscribe"].params).toBe(directorySubscribeParamsSchema);
    expect(methods["directory.subscribe"].result).toBe(directorySubscribeResultSchema);
    expect(methodExamples["directory.subscribe"].result).toContainEqual(
      expect.objectContaining({ reset: true }),
    );
    expect(methodExamples["directory.subscribe"].result).toContainEqual(
      expect.objectContaining({ reset: false }),
    );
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

  test("the known directory kinds are lowercase ASCII words", () => {
    expect(Object.keys(entityKinds)).toEqual([
      "machine",
      "project",
      "session",
      "settings",
      "mcp",
      "schedule",
      "favorites",
    ]);
    for (const kind of Object.keys(entityKinds)) expect(kind).toMatch(/^[a-z][a-z0-9]*$/);
  });

  test("unknown fields of an entity and of its data are dropped", () => {
    expect(
      entityListSchema.parse([machine({ data: { name: "w", os: "linux" }, removed: false })]),
    ).toEqual([{ kind: "machine", id: "m1", seq: 1, data: { name: "w" } }]);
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

  test("an id of 1 to 200 characters is valid, and nothing else", () => {
    expect(entityListSchema.safeParse([machine({ id: "i".repeat(200) })]).success).toBe(true);
    expect(entityListSchema.safeParse([machine({ id: "🐋".repeat(200) })]).success).toBe(true);
    expect(entityListSchema.safeParse([machine({ id: "i".repeat(201) })]).success).toBe(false);
    expect(entityListSchema.safeParse([machine({ id: "" })]).success).toBe(false);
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

  test("a machine's name has 1 to 255 characters", () => {
    const named = (name: unknown) =>
      entityListSchema.parse([machine({ data: { name } })]).length === 1;
    expect(named("n".repeat(255))).toBe(true);
    expect(named("🐋".repeat(255))).toBe(true);
    expect(named("n".repeat(256))).toBe(false);
    expect(named("")).toBe(false);
    expect(named(42)).toBe(false);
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

  test("the request's kind has 1 to 64 characters", () => {
    expect(maxRequestKindLength).toBe(64);
    expect(parse({ request: { ...request, kind: "k".repeat(64) } }).success).toBe(true);
    expect(parse({ request: { ...request, kind: "🐋".repeat(64) } }).success).toBe(true);
    expect(parse({ request: { ...request, kind: "k".repeat(65) } }).success).toBe(false);
    expect(parse({ request: { ...request, kind: "" } }).success).toBe(false);
  });

  test("the examples include a needs-you session with its request", () => {
    const changed = eventExamples["directory.changed"].flatMap(
      (event) => directoryChangedSchema.parse(event).entities,
    );
    expect(changed).toContainEqual(
      expect.objectContaining({
        data: expect.objectContaining({
          state: "needs-you",
          request: expect.objectContaining({ kind: "approval" }),
        }),
      }),
    );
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

  test("a result needs every field", () => {
    for (const field of ["epoch", "seq", "reset", "entities"]) {
      const result: Record<string, unknown> = { epoch, seq: 1, reset: false, entities: [] };
      delete result[field];
      expect(directorySubscribeResultSchema.safeParse(result).success, field).toBe(false);
    }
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
  const parse = (fields: Record<string, unknown>) =>
    entityKinds.session.data.safeParse({ ...data, ...fields });

  test("a session without them still parses", () => {
    expect(entityKinds.session.data.parse(data)).toEqual(data);
  });

  test("a session keeps them, each an id or a figure, or null", () => {
    const chosen = {
      model: "fake-large",
      thinkingLevel: "high",
      context: { used: 250_000, limit: 200_000 },
    };
    expect(entityKinds.session.data.parse({ ...data, ...chosen })).toEqual({ ...data, ...chosen });
    const defaults = { model: null, thinkingLevel: null, context: null };
    expect(entityKinds.session.data.parse({ ...data, ...defaults })).toEqual({
      ...data,
      ...defaults,
    });
  });

  test("an id that breaks the rules fails", () => {
    expect(parse({ model: "a b" }).success).toBe(false);
    expect(parse({ thinkingLevel: "" }).success).toBe(false);
    expect(parse({ context: { used: -1, limit: 1 } }).success).toBe(false);
  });

  test("a limit is at least 1, and used may pass it", () => {
    expect(sessionContextSchema.safeParse({ used: 0, limit: 1 }).success).toBe(true);
    expect(sessionContextSchema.safeParse({ used: 5, limit: 1 }).success).toBe(true);
    expect(sessionContextSchema.safeParse({ used: 0, limit: 0 }).success).toBe(false);
    expect(sessionContextSchema.safeParse({ used: 1.5, limit: 1 }).success).toBe(false);
    expect(sessionContextSchema.safeParse({ used: 1 }).success).toBe(false);
  });

  test("the examples hold a session with all three, and one with them null", () => {
    const sessions = eventExamples["directory.changed"].flatMap((event) =>
      directoryChangedSchema
        .parse(event)
        .entities.flatMap((entity) => (entity.kind === "session" ? [entity.data] : [])),
    );
    expect(sessions).toContainEqual(
      expect.objectContaining({
        model: "fake-large",
        thinkingLevel: "high",
        context: { used: 48_200, limit: 200_000 },
      }),
    );
    expect(sessions).toContainEqual(
      expect.objectContaining({ model: null, thinkingLevel: null, context: null }),
    );
  });
});

describe("model and thinking level ids", () => {
  test.each([
    ["a model", modelIdSchema, maxModelIdLength],
    ["a level", thinkingLevelIdSchema, maxThinkingLevelIdLength],
  ])("%s id is 1 to its longest length", (_, schema, max) => {
    expect(schema.safeParse("a").success).toBe(true);
    expect(schema.safeParse("a".repeat(max)).success).toBe(true);
    expect(schema.safeParse("").success).toBe(false);
    expect(schema.safeParse("a".repeat(max + 1)).success).toBe(false);
  });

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
  const session = { project: "p", agent: "fake", title: "", created: 1, lastActivity: 2 };
  const work = { id: "w", kind: "command", text: "npm test", since: 3, canStop: true };
  const parse = (background?: unknown) =>
    entityKinds.session.data.safeParse({ ...session, state: "done", background });

  test("an entry may name an item and an end, and a later server's words are read", () => {
    const later = { ...work, kind: "robot", item: "i", end: { at: 4, how: "paused" } };
    expect(parse([work, later])).toMatchObject({
      success: true,
      data: { background: [work, later] },
    });
    expect(parse().success).toBe(true);
  });

  test("an entry has a text within the limit, and there are no more than the most", () => {
    const text = "🐋".repeat(maxBackgroundTextLength);
    expect(parse([{ ...work, text }]).success).toBe(true);
    expect(parse([{ ...work, text: text + "x" }]).success).toBe(false);
    expect(parse([{ ...work, text: "" }]).success).toBe(false);
    const many = Array.from({ length: maxBackgroundEntries }, () => work);
    expect(parse(many).success).toBe(true);
    expect(parse([...many, work]).success).toBe(false);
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

  test("the reason has 1 to 80 characters, counted as code points", () => {
    expect(maxHoldReasonLength).toBe(80);
    expect(parse({ hold: { ...hold, reason: "🐋".repeat(80) } }).success).toBe(true);
    expect(parse({ hold: { ...hold, reason: "🐋".repeat(81) } }).success).toBe(false);
    expect(parse({ hold: { ...hold, reason: "" } }).success).toBe(false);
  });

  test("until is a whole number of milliseconds, and both fields are needed", () => {
    expect(parse({ hold: { ...hold, until: -1 } }).success).toBe(false);
    expect(parse({ hold: { ...hold, until: 1.5 } }).success).toBe(false);
    expect(parse({ hold: { reason: "pnpm build" } }).success).toBe(false);
    expect(parse({ hold: { until: 3 } }).success).toBe(false);
  });

  test("the examples include a held session and one whose hold ended", () => {
    const entities = [
      ...eventExamples["directory.changed"].flatMap(
        (event) => directoryChangedSchema.parse(event).entities,
      ),
      ...methodExamples["directory.subscribe"].result.flatMap(
        (result) => directorySubscribeResultSchema.parse(result).entities,
      ),
    ];
    const holds = entities.flatMap((entity) =>
      entity.kind === "session" && entity.data.hold !== undefined ? [entity.data.hold] : [],
    );
    expect(holds).toContainEqual(expect.objectContaining({ reason: expect.any(String) }));
    expect(holds).toContain(null);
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

  test("steps past the limits fail", () => {
    const step = { text: "x", state: "todo" };
    expect(parse(Array.from({ length: maxPlanSteps + 1 }, () => step)).success).toBe(false);
    expect(parse([{ ...step, text: "x".repeat(maxPlanStepLength + 1) }]).success).toBe(false);
    expect(parse([{ ...step, text: "" }]).success).toBe(false);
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

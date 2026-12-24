import { describe, expect, test } from "vite-plus/test";
import {
  maxAttachmentIdLength,
  maxAttachmentNameLength,
  maxMessageAttachments,
} from "./attachments.ts";
import { entityKinds, maxSessionQueue } from "./directory.ts";
import { methodExamples } from "./examples.ts";
import { maxFrameLength } from "./frame.ts";
import { encodeMessage } from "./messages.ts";
import { methods } from "./methods.ts";
import {
  deliveries,
  maxMessageLength,
  maxQueueEntryIdLength,
  maxQueueEntryKindLength,
  queueEntrySchema,
  sessionsCompactParamsSchema,
  sessionsCompactResultSchema,
  sessionsQueueParamsSchema,
  sessionsQueueResultSchema,
  sessionsSendParamsSchema,
  sessionsSetModelParamsSchema,
  sessionsSetModelResultSchema,
  sessionsStartParamsSchema,
  sessionsEditQueuedParamsSchema,
  sessionsEditQueuedResultSchema,
  sessionsUnqueueParamsSchema,
  sessionsUnqueueResultSchema,
} from "./sessions.ts";

const session = "8e2d4c6a-1f3b-4a5c-9d7e-0b1c2d3e4f5a";
const entry = { id: "e1", kind: "follow-up", text: "Then run the suite", at: 1765451101000 };

describe("sessions.send delivery", () => {
  test("takes start, steer and queue, and nothing else", () => {
    expect(deliveries).toEqual(["start", "steer", "queue"]);
    for (const delivery of deliveries) {
      expect(sessionsSendParamsSchema.safeParse({ session, text: "x", delivery }).success).toBe(
        true,
      );
    }
    for (const delivery of ["", "Start", "now", "follow-up", null, 1]) {
      expect(sessionsSendParamsSchema.safeParse({ session, text: "x", delivery }).success).toBe(
        false,
      );
    }
  });

  test("is optional, and has no default", () => {
    expect(sessionsSendParamsSchema.parse({ session, text: "x" })).toEqual({ session, text: "x" });
  });

  test("the examples send with each delivery, and with none", () => {
    const sent = methodExamples["sessions.send"].params.map(
      (params) => sessionsSendParamsSchema.parse(params).delivery,
    );
    expect(sent).toEqual(expect.arrayContaining([undefined, ...deliveries]));
  });
});

describe("the queue methods", () => {
  test("are in the method table with these schemas", () => {
    expect(methods["sessions.queue"].params).toBe(sessionsQueueParamsSchema);
    expect(methods["sessions.queue"].result).toBe(sessionsQueueResultSchema);
    expect(methods["sessions.unqueue"].params).toBe(sessionsUnqueueParamsSchema);
    expect(methods["sessions.unqueue"].result).toBe(sessionsUnqueueResultSchema);
    expect(methods["sessions.editQueued"].params).toBe(sessionsEditQueuedParamsSchema);
    expect(methods["sessions.editQueued"].result).toBe(sessionsEditQueuedResultSchema);
  });

  test("the examples hold both kinds of entry and an empty queue", () => {
    const results = methodExamples["sessions.queue"].result.map((result) =>
      sessionsQueueResultSchema.parse(result),
    );
    const kinds = results.flatMap(({ entries }) => entries.map(({ kind }) => kind));
    expect(kinds).toEqual(expect.arrayContaining(["follow-up", "steer"]));
    expect(results.some(({ entries }) => entries.length === 0)).toBe(true);
    expect(results.some(({ entries }) => entries.some((entry) => entry.from))).toBe(true);
  });

  test("a queued entry's id has 1 to 64 ASCII letters, digits and hyphens", () => {
    const parse = (id: string) => sessionsUnqueueParamsSchema.safeParse({ session, entry: id });
    expect(parse("a".repeat(64)).success).toBe(true);
    expect(parse("a".repeat(65)).success).toBe(false);
    expect(parse("Az-09").success).toBe(true);
    for (const id of ["", "a b", "a_b", "é", "a\n"]) expect(parse(id).success, id).toBe(false);
  });
});

describe("queue entries", () => {
  test("an agent's entry names the sending session, without its permission ceiling or hops", () => {
    const from = { session: "🐋".repeat(200) };
    expect(
      queueEntrySchema.parse({ ...entry, from: { ...from, ceiling: "auto", hops: 2 } }),
    ).toEqual({ ...entry, from });
    for (const bad of [null, {}, { session: "" }, { session: from.session + "x" }]) {
      expect(queueEntrySchema.safeParse({ ...entry, from: bad }).success).toBe(false);
    }
    expect(
      sessionsSendParamsSchema.parse({ session, text: "Hello", from, hops: 1, ceiling: "auto" }),
    ).toEqual({ session, text: "Hello" });
  });

  test("an unknown kind parses, and the entry is kept", () => {
    expect(queueEntrySchema.parse({ ...entry, kind: "reminder" })).toEqual({
      ...entry,
      kind: "reminder",
    });
  });

  test("a kind has 1 to 64 characters", () => {
    const kind = (length: number) =>
      queueEntrySchema.safeParse({ ...entry, kind: "🐋".repeat(length) });
    expect(kind(maxQueueEntryKindLength).success).toBe(true);
    expect(kind(maxQueueEntryKindLength + 1).success).toBe(false);
    expect(kind(0).success).toBe(false);
  });

  test("a text has 1 to 100,000 characters, not only white space", () => {
    const text = (value: string) => queueEntrySchema.safeParse({ ...entry, text: value });
    expect(text("🐋".repeat(maxMessageLength)).success).toBe(true);
    expect(text("🐋".repeat(maxMessageLength + 1)).success).toBe(false);
    expect(text("  \n").success).toBe(false);
    expect(text("").success).toBe(false);
  });

  test("at is an integer from 0 to 2^53 - 1", () => {
    const at = (value: number) => queueEntrySchema.safeParse({ ...entry, at: value });
    expect(at(0).success).toBe(true);
    expect(at(Number.MAX_SAFE_INTEGER).success).toBe(true);
    expect(at(Number.MAX_SAFE_INTEGER + 1).success).toBe(false);
    expect(at(-1).success).toBe(false);
    expect(at(1.5).success).toBe(false);
  });

  test("unknown fields of an entry and of the result are dropped", () => {
    expect(
      sessionsQueueResultSchema.parse({ entries: [{ ...entry, tags: [] }], version: 3 }),
    ).toEqual({ entries: [entry] });
  });

  test("a result holds at most 20 entries", () => {
    const entries = (count: number) => ({ entries: Array.from({ length: count }, () => entry) });
    expect(maxSessionQueue).toBe(20);
    expect(sessionsQueueResultSchema.safeParse(entries(maxSessionQueue)).success).toBe(true);
    expect(sessionsQueueResultSchema.safeParse(entries(maxSessionQueue + 1)).success).toBe(false);
  });

  test("the largest result, as a reply, fits in one frame", () => {
    const largest = {
      entries: Array.from({ length: maxSessionQueue }, (_, index) => ({
        id: String(index).padStart(maxQueueEntryIdLength, "a"),
        kind: "\u0001".repeat(maxQueueEntryKindLength),
        text: "\u0001".repeat(maxMessageLength),
        at: Number.MAX_SAFE_INTEGER,
        from: { session: "\u0001".repeat(200) },
        attachments: Array.from({ length: maxMessageAttachments }, (_, number) => ({
          id: String(number).padStart(maxAttachmentIdLength, "a"),
          kind: "image",
          name: "\u0001".repeat(maxAttachmentNameLength),
          size: Number.MAX_SAFE_INTEGER,
          mediaType: "image/webp",
        })),
      })),
    };
    expect(sessionsQueueResultSchema.parse(largest)).toEqual(largest);
    expect(largest.entries).toHaveLength(20);
    expect(largest.entries[0]?.text).toHaveLength(100_000);
    expect(largest.entries[0]?.id).toHaveLength(64);
    expect(largest.entries[0]?.kind).toHaveLength(64);
    const frame = encodeMessage({ type: "reply", id: Number.MAX_SAFE_INTEGER, result: largest });
    expect(frame.length).toBeLessThanOrEqual(maxFrameLength + 4);
  });
});

describe("the session's queue field", () => {
  const data = {
    project: "p",
    agent: "fake",
    title: "",
    state: "idle",
    created: 1,
    lastActivity: 1,
    request: null,
  };

  test("a session without a queue still parses", () => {
    expect(entityKinds.session.data.parse(data)).toEqual(data);
  });

  test("a session with a queue keeps count and version, and drops unknown fields", () => {
    const parsed = entityKinds.session.data.parse({
      ...data,
      queue: { count: 2, version: 7, oldest: 1 },
    });
    expect(parsed.queue).toEqual({ count: 2, version: 7 });
  });

  test("count is 0 to 20", () => {
    const parse = (count: number) =>
      entityKinds.session.data.safeParse({ ...data, queue: { count, version: 0 } });
    expect(parse(0).success).toBe(true);
    expect(parse(maxSessionQueue).success).toBe(true);
    expect(parse(maxSessionQueue + 1).success).toBe(false);
    expect(parse(-1).success).toBe(false);
  });
});

describe("sessions.start with a model", () => {
  const start = { project: "p", agent: "fake" };

  test("takes an optional model and thinking level", () => {
    expect(sessionsStartParamsSchema.parse(start)).toEqual(start);
    const chosen = { ...start, model: "fake-large", thinkingLevel: "high" };
    expect(sessionsStartParamsSchema.parse(chosen)).toEqual(chosen);
  });

  test("a model or level that is not an id fails", () => {
    expect(sessionsStartParamsSchema.safeParse({ ...start, model: "" }).success).toBe(false);
    expect(sessionsStartParamsSchema.safeParse({ ...start, model: "a b" }).success).toBe(false);
    expect(sessionsStartParamsSchema.safeParse({ ...start, model: null }).success).toBe(false);
    expect(
      sessionsStartParamsSchema.safeParse({ ...start, model: "m", thinkingLevel: "a".repeat(33) })
        .success,
    ).toBe(false);
  });

  test("the examples include a start with a model and level", () => {
    expect(methodExamples["sessions.start"].params).toContainEqual(
      expect.objectContaining({ model: "fake-large", thinkingLevel: "high" }),
    );
  });
});

describe("sessions.start from a forge item", () => {
  const start = { project: "p", agent: "fake" };

  test("takes an issue or pull request number", () => {
    for (const kind of ["issue", "pullRequest"]) {
      const from = { ...start, from: { kind, number: 2 ** 31 - 1 } };
      expect(sessionsStartParamsSchema.parse(from)).toEqual(from);
    }
    for (const from of [
      { kind: "run", number: 1 },
      { kind: "issue", number: 0 },
      { kind: "issue", number: 2 ** 31 },
      { kind: "issue" },
    ])
      expect(sessionsStartParamsSchema.safeParse({ ...start, from }).success).toBe(false);
  });
});

describe("sessions.setModel", () => {
  const params = (fields: Record<string, unknown>) =>
    sessionsSetModelParamsSchema.safeParse({
      session,
      model: null,
      thinkingLevel: null,
      ...fields,
    });

  test("is in the method table with these schemas", () => {
    expect(methods["sessions.setModel"].params).toBe(sessionsSetModelParamsSchema);
    expect(methods["sessions.setModel"].result).toBe(sessionsSetModelResultSchema);
  });

  test("takes each of the model and the level as an id or null", () => {
    expect(params({ model: "fake-large", thinkingLevel: "low" }).success).toBe(true);
    expect(params({ model: "fake-small" }).success).toBe(true);
    expect(params({}).success).toBe(true);
  });

  test("a level with a null model fails", () => {
    const result = params({ thinkingLevel: "low" });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["thinkingLevel"]);
  });

  test("both fields are required", () => {
    expect(sessionsSetModelParamsSchema.safeParse({ session, model: "m" }).success).toBe(false);
    expect(sessionsSetModelParamsSchema.safeParse({ session, thinkingLevel: null }).success).toBe(
      false,
    );
  });

  test("the examples hold a switch with ids and a switch with nulls", () => {
    const examples = methodExamples["sessions.setModel"].params.map((example) =>
      sessionsSetModelParamsSchema.parse(example),
    );
    expect(examples.some((example) => example.model !== null)).toBe(true);
    expect(examples.some((example) => example.model === null)).toBe(true);
  });
});

describe("sessions.compact", () => {
  test("is in the method table with these schemas", () => {
    expect(methods["sessions.compact"].params).toBe(sessionsCompactParamsSchema);
    expect(methods["sessions.compact"].result).toBe(sessionsCompactResultSchema);
  });

  test("takes a session's id and gives an empty object", () => {
    expect(sessionsCompactParamsSchema.safeParse({ session }).success).toBe(true);
    expect(sessionsCompactParamsSchema.safeParse({}).success).toBe(false);
    expect(sessionsCompactResultSchema.parse({})).toEqual({});
  });
});

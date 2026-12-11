import { describe, expect, test } from "vite-plus/test";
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
  sessionsQueueParamsSchema,
  sessionsQueueResultSchema,
  sessionsSendParamsSchema,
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
  });

  test("the examples hold both kinds of entry and an empty queue", () => {
    const results = methodExamples["sessions.queue"].result.map((result) =>
      sessionsQueueResultSchema.parse(result),
    );
    const kinds = results.flatMap(({ entries }) => entries.map(({ kind }) => kind));
    expect(kinds).toEqual(expect.arrayContaining(["follow-up", "steer"]));
    expect(results.some(({ entries }) => entries.length === 0)).toBe(true);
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
      sessionsQueueResultSchema.parse({ entries: [{ ...entry, attachments: [] }], version: 3 }),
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

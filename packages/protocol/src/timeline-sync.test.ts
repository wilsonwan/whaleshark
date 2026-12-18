import { describe, expect, test } from "vite-plus/test";
import { eventExamples, itemExamples, methodExamples } from "./examples.ts";
import { errorCode } from "./messages.ts";
import { events, methods } from "./methods.ts";
import {
  maxCatchUpBytes,
  maxCatchUpItems,
  maxTimelineEventBytes,
  maxTimelineSubscriptions,
  timelineChangedSchema,
  timelineSubscribeParamsSchema,
  timelineSubscribeResultSchema,
  timelineUnsubscribeParamsSchema,
  timelineUnsubscribeResultSchema,
} from "./timeline-sync.ts";

const session = "8e2d4c6a-1f3b-4a5c-9d7e-0b1c2d3e4f5a";
const epoch = "q8Jm3vX2bN5tR7wY9zA1cQ";
const item = { id: "item-1", seq: 1, rev: 1, time: 1765451100000, kind: "user", text: "Hello" };

describe("the tables", () => {
  test("hold timeline.subscribe, timeline.unsubscribe and timeline.changed", () => {
    expect(methods["timeline.subscribe"]).toEqual({
      params: timelineSubscribeParamsSchema,
      result: timelineSubscribeResultSchema,
    });
    expect(methods["timeline.unsubscribe"]).toEqual({
      params: timelineUnsubscribeParamsSchema,
      result: timelineUnsubscribeResultSchema,
    });
    expect(events["timeline.changed"]).toEqual({ data: timelineChangedSchema });
    expect(errorCode.tooManySubscriptions).toBe("too_many_subscriptions");
  });

  test("the limits are the ones the README gives", () => {
    expect(maxTimelineSubscriptions).toBe(100);
    expect(maxCatchUpItems).toBe(500);
    expect(maxCatchUpBytes).toBe(8 * 1024 * 1024);
    expect(maxTimelineEventBytes).toBe(8 * 1024 * 1024);
  });
});

describe("examples", () => {
  test("include a reset, a catch-up, an empty catch-up and an event with several items", () => {
    const results = methodExamples["timeline.subscribe"].result.map((result) =>
      timelineSubscribeResultSchema.parse(result),
    );
    expect(results.some((result) => result.reset && result.items.length > 0)).toBe(true);
    expect(results.some((result) => !result.reset && result.items.length > 1)).toBe(true);
    expect(results.some((result) => !result.reset && result.items.length === 0)).toBe(true);
    const changes = eventExamples["timeline.changed"].map((data) =>
      timelineChangedSchema.parse(data),
    );
    expect(changes.some((change) => change.items.length > 1)).toBe(true);
  });

  test("each item of a result and an event is in rev order", () => {
    const lists = [
      ...methodExamples["timeline.subscribe"].result
        .map((result) => timelineSubscribeResultSchema.parse(result))
        .filter((result) => !result.reset)
        .map((result) => result.items),
      ...eventExamples["timeline.changed"].map((data) => timelineChangedSchema.parse(data).items),
    ];
    for (const items of lists) {
      const revs = items.map((each) => each.rev);
      expect(revs).toEqual([...revs].sort((a, b) => a - b));
    }
  });
});

describe("timeline.subscribe params", () => {
  const parse = (params: unknown) => timelineSubscribeParamsSchema.safeParse(params);

  test("a session is needed and the cursor is optional", () => {
    expect(parse({ session }).success).toBe(true);
    expect(parse({ session, cursor: { epoch, seq: 0 } }).success).toBe(true);
    expect(parse({}).success).toBe(false);
    expect(parse({ session: "" }).success).toBe(false);
    expect(parse({ session: "a".repeat(201) }).success).toBe(false);
  });

  test("a seq from 0 to 2^53 - 1 is valid, and nothing else", () => {
    for (const seq of [0, 1, Number.MAX_SAFE_INTEGER]) {
      expect(parse({ session, cursor: { epoch, seq } }).success, String(seq)).toBe(true);
    }
    for (const seq of [-1, 1.5, 2 ** 53, "3", null]) {
      expect(parse({ session, cursor: { epoch, seq } }).success, String(seq)).toBe(false);
    }
  });

  test("an epoch of 1 to 100 characters is valid, and nothing else", () => {
    for (const value of ["a", "a".repeat(100), "🐋".repeat(100)]) {
      expect(parse({ session, cursor: { epoch: value, seq: 1 } }).success).toBe(true);
    }
    for (const value of ["", "a".repeat(101), "a".repeat(500), 5]) {
      expect(parse({ session, cursor: { epoch: value, seq: 1 } }).success).toBe(false);
    }
    expect(parse({ session, cursor: { seq: 1 } }).success).toBe(false);
  });

  test("unknown fields of the params and the cursor are dropped", () => {
    expect(
      timelineSubscribeParamsSchema.parse({
        session,
        cursor: { epoch, seq: 4, page: 2 },
        all: true,
      }),
    ).toEqual({ session, cursor: { epoch, seq: 4 } });
  });

  test("timeline.unsubscribe takes a session, and its result is an empty object", () => {
    expect(timelineUnsubscribeParamsSchema.parse({ session, cursor: {} })).toEqual({ session });
    expect(timelineUnsubscribeParamsSchema.safeParse({}).success).toBe(false);
    expect(timelineUnsubscribeResultSchema.parse({ later: 1 })).toEqual({});
  });
});

describe("timeline.subscribe result", () => {
  const result = { epoch, seq: 1, reset: true, items: [item], older: false };

  test("needs every field", () => {
    for (const field of Object.keys(result)) {
      const partial: Record<string, unknown> = { ...result };
      delete partial[field];
      expect(timelineSubscribeResultSchema.safeParse(partial).success, field).toBe(false);
    }
  });

  test("drops unknown fields, and reads an item of an unknown kind as an unknown item", () => {
    const parsed = timelineSubscribeResultSchema.parse({
      ...result,
      items: [item, { ...item, id: "item-2", seq: 2, rev: 2, kind: "approval", asks: "Run?" }],
      next: 3,
    });
    expect(parsed).toEqual({
      ...result,
      items: [item, { id: "item-2", seq: 2, rev: 2, time: item.time, kind: "unknown" }],
    });
  });
});

describe("timeline.changed", () => {
  const data = { session, epoch, previous: 0, seq: 1, items: [item] };

  test("seq is above previous", () => {
    expect(timelineChangedSchema.safeParse({ ...data, previous: 1, seq: 5 }).success).toBe(true);
    expect(timelineChangedSchema.safeParse({ ...data, previous: 5, seq: 5 }).success).toBe(false);
    expect(timelineChangedSchema.safeParse({ ...data, previous: 6, seq: 5 }).success).toBe(false);
  });

  test("needs every field", () => {
    for (const field of Object.keys(data)) {
      const partial: Record<string, unknown> = { ...data };
      delete partial[field];
      expect(timelineChangedSchema.safeParse(partial).success, field).toBe(false);
    }
  });

  test("an unknown item parses as an unknown item, and unknown fields are dropped", () => {
    const parsed = timelineChangedSchema.parse({
      ...data,
      previous: 3,
      seq: 5,
      delta: "text",
      items: [
        { ...item, rev: 4, extra: true },
        { id: "item-9", seq: 5, rev: 5, time: item.time, kind: "approval", question: "Deploy?" },
      ],
    });
    expect(parsed).toEqual({
      ...data,
      previous: 3,
      seq: 5,
      items: [
        { ...item, rev: 4 },
        { id: "item-9", seq: 5, rev: 5, time: item.time, kind: "unknown" },
      ],
    });
  });

  test("a broken item fails the event", () => {
    const { rev: _, ...noRev } = item;
    expect(timelineChangedSchema.safeParse({ ...data, items: [noRev] }).success).toBe(false);
  });

  test("an event may carry every kind of item", () => {
    expect(
      timelineChangedSchema.safeParse({ ...data, previous: 0, seq: 100, items: itemExamples })
        .success,
    ).toBe(true);
  });
});

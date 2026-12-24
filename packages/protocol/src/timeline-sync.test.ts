import { describe, expect, test } from "vite-plus/test";
import {
  timelineChangedSchema,
  timelineSubscribeParamsSchema,
  timelineSubscribeResultSchema,
} from "./timeline-sync.ts";

const session = "8e2d4c6a-1f3b-4a5c-9d7e-0b1c2d3e4f5a";
const epoch = "q8Jm3vX2bN5tR7wY9zA1cQ";
const item = { id: "item-1", seq: 1, rev: 1, time: 1765451100000, kind: "user", text: "Hello" };

describe("timeline.subscribe params", () => {
  test("unknown fields of the params and the cursor are dropped", () => {
    expect(
      timelineSubscribeParamsSchema.parse({
        session,
        cursor: { epoch, seq: 4, page: 2 },
        all: true,
      }),
    ).toEqual({ session, cursor: { epoch, seq: 4 } });
  });
});

describe("timeline.subscribe result", () => {
  const result = { epoch, seq: 1, reset: true, items: [item], older: false };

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
});

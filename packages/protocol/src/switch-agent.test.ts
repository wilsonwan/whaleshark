import { expect, test } from "vite-plus/test";
import {
  methods,
  timelineItemSchema,
  encodeMessage,
  maxFrameLength,
  maxPageBytes,
} from "./index.ts";

const max = Number.MAX_SAFE_INTEGER;
const envelope = { id: "\0".repeat(100), seq: max, rev: max, time: max };
const from = { id: "a".repeat(64), name: "\0".repeat(1024) };
const to = { id: "b".repeat(64), name: "\0".repeat(1024) };
const item = {
  ...envelope,
  kind: "agent-switch",
  from,
  to,
  handover: "\0".repeat(60000),
  leftOut: max,
};

test("restart takes just a session ID and returns no new session or turn", () => {
  const { params, result } = methods["sessions.restartAgent"];
  const session = "🐋".repeat(200);
  expect(params.parse({ session })).toEqual({ session });
  expect(result.parse({})).toEqual({});
  for (const invalid of ["", undefined, session + "a"])
    expect(params.safeParse({ session: invalid }).success).toBe(false);
});

test("switch params use session and agent limits and leave public message and steer limits unchanged", () => {
  const { params, result } = methods["sessions.switchAgent"];
  const valid = { session: "🐋".repeat(200), agent: to.id };
  expect(params.parse(valid)).toEqual(valid);
  for (const giveSummary of [false, true]) {
    const anew = { ...valid, giveSummary };
    expect(params.parse(anew)).toEqual(anew);
  }
  expect(params.safeParse({ ...valid, giveSummary: "false" }).success).toBe(false);
  expect(result.parse({})).toEqual({});
  for (const field of ["session", "agent"] as const)
    for (const value of ["", undefined, valid[field] + "a"])
      expect(params.safeParse({ ...valid, [field]: value }).success).toBe(false);
  expect(params.safeParse({ ...valid, agent: "B" }).success).toBe(false);
  for (const delivery of ["start", "steer", "queue"]) {
    const text = "🐋".repeat(100000);
    const send = { session: valid.session, delivery, text };
    expect(methods["sessions.send"].params.safeParse(send).success).toBe(true);
    expect(methods["sessions.send"].params.safeParse({ ...send, text: text + "!" }).success).toBe(
      false,
    );
  }
});

test("a maximum switch fits the item budget and an eight MiB page fits one frame", () => {
  expect(timelineItemSchema.parse(item)).toEqual(item);
  const bytes = new TextEncoder().encode(JSON.stringify(item)).length;
  expect(bytes).toBeLessThan(384 * 1024);
  const items = Array(Math.floor(maxPageBytes / (bytes + 1))).fill(item);
  expect(
    encodeMessage({ type: "reply", id: max, result: { items, older: true } }).length,
  ).toBeLessThan(maxFrameLength);
  const valid = { ...item, handover: "🐋".repeat(60000), to: { ...to, name: "🐋".repeat(1024) } };
  expect(timelineItemSchema.parse(valid)).toEqual(valid);
  for (const patch of [
    { kind: "future" },
    { handover: valid.handover + "x" },
    { from: { ...from, id: "" } },
    { to: { ...valid.to, name: valid.to.name + "x" } },
    { leftOut: max + 1 },
    { leftOut: -1 },
    { handover: undefined },
  ])
    expect(timelineItemSchema.parse({ ...valid, ...patch })).toEqual({
      ...envelope,
      kind: "unknown",
    });
});

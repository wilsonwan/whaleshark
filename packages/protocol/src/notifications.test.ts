import { expect, test } from "vite-plus/test";
import { encodeMessage } from "./messages.ts";
import { events, methods } from "./methods.ts";
import { notificationSchema } from "./notifications.ts";

const request = { id: "a", kind: "x" };
const short = { id: "A", session: "s", cause: "x", request, at: 0 };
const longest = {
  id: "A-9b".repeat(16),
  session: "\0".repeat(200),
  cause: "a".repeat(64),
  request: { id: "b".repeat(64), kind: "\0".repeat(64) },
  at: Number.MAX_SAFE_INTEGER,
};
const resultSchema = methods["notifications.subscribe"].result;
const dataSchema = events["notifications.sent"].data;

test("unknown causes accept a request of an unknown kind or null, needs-you requires a request", () => {
  for (const cause of ["future-cause", "finished", "failed", "needs-you"]) {
    const notification = { ...short, cause };
    expect(notificationSchema.parse(notification)).toEqual(notification);
    expect(notificationSchema.safeParse({ ...notification, request: null }).success).toBe(
      cause !== "needs-you",
    );
  }
});

test.each([
  { id: "" },
  { id: "a".repeat(65) },
  { id: "a_b" },
  { id: "é" },
  { session: "" },
  { session: "s".repeat(201) },
  { cause: "" },
  { cause: "c".repeat(65) },
  { cause: "A" },
  { cause: "a1" },
  { cause: "-word" },
  { cause: "a-" },
  { cause: "a--b" },
  { request: { ...request, id: "" } },
  { request: { ...request, id: "a".repeat(65) } },
  { request: { ...request, kind: "" } },
  { request: { ...request, kind: "k".repeat(65) } },
  { at: -1 },
  { at: 0.1 },
  { at: Number.MAX_SAFE_INTEGER + 1 },
])("rejects fields outside their bounds %j", (invalid) => {
  expect(notificationSchema.safeParse({ ...short, ...invalid }).success).toBe(false);
});

test("one notification fits in 3 KiB, a sent event in 4 KiB and a full reply in 300 KiB", () => {
  expect(notificationSchema.parse(short)).toEqual(short);
  expect(notificationSchema.parse(longest)).toEqual(longest);
  expect(new TextEncoder().encode(JSON.stringify(longest)).byteLength).toBeLessThan(3 * 1024);
  const epoch = "\0".repeat(100);
  const data = { epoch, notification: longest };
  expect(dataSchema.parse(data)).toEqual(data);
  expect(
    encodeMessage({ type: "event", name: "notifications.sent", data }).byteLength,
  ).toBeLessThan(4 * 1024);
  const notifications = Array.from({ length: 100 }, () => longest);
  const result = { epoch, notifications };
  expect(resultSchema.parse(result)).toEqual(result);
  expect(
    encodeMessage({ type: "reply", id: Number.MAX_SAFE_INTEGER, result }).byteLength,
  ).toBeLessThan(300 * 1024);
  expect(
    resultSchema.safeParse({ epoch, notifications: [...notifications, longest] }).success,
  ).toBe(false);
});

test.each(["", "a".repeat(101)])("rejects an invalid epoch %j in both messages", (epoch) => {
  expect(dataSchema.safeParse({ epoch, notification: short }).success).toBe(false);
  expect(resultSchema.safeParse({ epoch, notifications: [] }).success).toBe(false);
});

test("a notification names a session or an automation, never both nor neither", () => {
  const automation = {
    id: "A",
    schedule: "a".repeat(22),
    cause: "automation-failed",
    request: null,
    at: 0,
  };
  expect(notificationSchema.parse(automation)).toEqual(automation);
  expect(notificationSchema.safeParse({ ...automation, session: "s" }).success).toBe(false);
  const { schedule: _schedule, ...neither } = automation;
  expect(notificationSchema.safeParse(neither).success).toBe(false);
  expect(notificationSchema.safeParse({ ...automation, schedule: "short" }).success).toBe(false);
});

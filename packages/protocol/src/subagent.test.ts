import { expect, test } from "vite-plus/test";
import {
  encodeMessage,
  itemContentSchema,
  itemExamples,
  maxItemBytes,
  maxFrameLength,
  methodExamples,
  methods,
  timelineItemSchema,
  type KnownItem,
} from "./index.ts";

const max = Number.MAX_SAFE_INTEGER;
const envelope = { id: "\0".repeat(100), seq: max, rev: max, time: max };
const escaped = (n: number) => "\0".repeat(n);
const progress = { tokens: max, toolUses: max, lastTool: escaped(200), summary: escaped(400) };
const item = {
  ...envelope,
  kind: "subagent",
  status: "failed",
  error: escaped(1000),
  description: escaped(1000),
  name: escaped(100),
  depth: 16,
  duration: max,
  progress,
  result: escaped(16_000),
  resultCut: true,
};
const valid = (fields: Record<string, unknown>) =>
  itemContentSchema.safeParse({ ...item, ...fields }).success;

test("subagent examples have distinct timeline positions and the stop names the running item", () => {
  const items = itemExamples as KnownItem[];
  const tasks = items.filter((entry) => entry.kind === "subagent");
  for (const task of tasks) {
    expect(items.filter((item) => item.seq === task.seq || item.id === task.id)).toEqual([task]);
  }
  const stop = methods["sessions.stopSubagent"].params.parse(
    methodExamples["sessions.stopSubagent"].params[0],
  );
  expect(tasks.find((task) => task.status === "running")?.id).toBe(stop.item);
});

test("every subagent status has an example, and the largest escaped report and page fit", () => {
  const rows = (itemExamples as KnownItem[]).filter((entry) => entry.kind === "subagent");
  expect(rows.map((row) => row.status)).toEqual(["running", "done", "failed", "stopped"]);
  expect(timelineItemSchema.parse(item)).toEqual(item);
  expect(new TextEncoder().encode(JSON.stringify(item)).length).toBeLessThan(maxItemBytes);
  const page = { items: Array(50).fill(item), older: true };
  for (const result of [
    page,
    ...methodExamples["sessions.stopSubagent"].result.map((value) =>
      methods["sessions.stopSubagent"].result.parse(value),
    ),
  ]) {
    expect(encodeMessage({ type: "reply", id: max, result }).length).toBeLessThan(maxFrameLength);
  }
  expect(timelineItemSchema.parse({ ...item, kind: "future-subagent" })).toEqual({
    ...envelope,
    kind: "unknown",
  });
});

test("a stop identifies only a session and an item", () => {
  const { params, result } = methods["sessions.stopSubagent"];
  const at = { session: "🐋".repeat(200), item: "🐋".repeat(100) };
  expect(params.parse({ ...at, key: "ignored" })).toEqual(at);
  expect(result.parse({})).toEqual({});
  for (const field of ["session", "item"] as const) {
    for (const value of ["", undefined, at[field] + "x"])
      expect(params.safeParse({ ...at, [field]: value }).success).toBe(false);
  }
});

test.each([
  ["name", 100],
  ["description", 1000],
  ["result", 16000],
  ["error", 1000],
  ["lastTool", 200],
  ["summary", 400],
] as const)("%s counts code points up to %i", (field, limit) => {
  const accepts = (value: string) =>
    valid(
      field === "summary" || field === "lastTool"
        ? { progress: { ...progress, [field]: value } }
        : { [field]: value },
    );
  expect(accepts("🐋".repeat(limit))).toBe(true);
  expect(accepts("🐋".repeat(limit + 1))).toBe(false);
  expect(accepts("")).toBe(field !== "name");
});

test("running and terminal fields, depth and non-negative safe integers", () => {
  for (const depth of [0, 17, 1.2]) expect(valid({ depth })).toBe(false);
  for (const depth of [1, null, 16]) expect(valid({ depth })).toBe(true);
  for (const n of [-1, 1.5, max + 1, 0, max]) {
    for (const fields of [
      { duration: n },
      { progress: { ...progress, tokens: n } },
      { progress: { ...progress, toolUses: n } },
    ])
      expect(valid(fields)).toBe(n === 0 || n === max);
  }
  const running = {
    status: "running",
    name: null,
    depth: null,
    progress: null,
    result: null,
    resultCut: false,
    error: undefined,
    duration: null,
  };
  expect(valid(running)).toBe(true);
  for (const fields of [
    { error: undefined },
    { status: "done" },
    { status: "stopped" },
    { ...running, duration: 0 },
    { ...running, result: "report" },
    { ...running, resultCut: true },
  ])
    expect(valid(fields)).toBe(false);
});

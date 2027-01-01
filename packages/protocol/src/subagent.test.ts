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
const oldItem = {
  ...envelope,
  kind: "subagent",
  status: "failed",
  error: escaped(1000),
  description: escaped(1000),
  name: escaped(100),
  depth: 16,
  child: escaped(200),
  duration: max,
  progress,
  result: escaped(16_000),
  resultCut: true,
};
const step = { label: escaped(200), status: "stopped" };
const item = {
  ...oldItem,
  task: escaped(4000),
  model: escaped(200),
  steps: Array.from({ length: 64 }, () => step),
  stepsCut: true,
};
const valid = (fields: Record<string, unknown>) =>
  itemContentSchema.safeParse({ ...item, ...fields }).success;

test("every subagent status has an example, and the largest escaped report and page fit", () => {
  const rows = (itemExamples as KnownItem[]).filter((entry) => entry.kind === "subagent");
  expect(rows.map((row) => row.status)).toEqual(["running", "done", "failed", "stopped"]);
  expect(timelineItemSchema.parse(oldItem)).toEqual(oldItem);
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

test("assignments and steps are bounded by Unicode code points and start count", () => {
  const task = "🐋".repeat(4000);
  const label = "🐋".repeat(200);
  expect(valid({ task, steps: [{ ...step, label }] })).toBe(true);
  for (const bad of [
    { task: task + "x" },
    { steps: [{ ...step, label: label + "x" }] },
    { steps: [{ ...step, status: "pending" }] },
    { steps: [...item.steps, step] },
    { stepsCut: false },
  ])
    expect(valid(bad)).toBe(false);
});

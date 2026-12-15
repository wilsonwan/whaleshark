import { expect, test } from "vite-plus/test";
import { methodExamples } from "./examples.ts";
import {
  encodeMessage,
  maxFrameLength,
  maxSettingsBytes,
  settingsUpdateParamsSchema,
  usageReportParamsSchema,
  usageReportResultSchema,
} from "./index.ts";

test("report ranges and offsets include their limits", () => {
  const range = { since: 0, until: 400 * 86_400_000, by: "model" };
  expect(usageReportParamsSchema.parse(range).offset).toBe(0);
  expect(usageReportParamsSchema.parse({ ...range, offset: 100000 }).offset).toBe(100000);
  for (const invalid of [
    { since: -1 },
    { since: 0.5 },
    { until: 0 },
    { since: 2, until: 1 },
    { until: range.until + 1 },
    { offset: 100001 },
    { offset: -1 },
    { by: "agent" },
    { agent: "Bad" },
    { project: "" },
  ]) {
    expect(usageReportParamsSchema.safeParse({ ...range, ...invalid }).success).toBe(false);
  }
});

test("the exported usage replies show exact amounts above the safe integer limit", () => {
  const reports = methodExamples["usage.report"].result.map((result) =>
    usageReportResultSchema.parse(result),
  );
  expect(
    reports.some(
      ({ totals, rows }) =>
        typeof totals.input === "string" &&
        BigInt(totals.input) > BigInt(Number.MAX_SAFE_INTEGER) &&
        totals.input === rows[0]?.input,
    ),
  ).toBe(true);
});

test("200 rows with the longest names and large exact figures fit a frame", () => {
  const large = "9".repeat(32);
  const totals = {
    turns: 500000,
    input: large,
    output: large,
    cacheRead: large,
    cacheWrite: large,
    unpricedTokens: large,
    reportedCostMicros: large,
    estimatedCostMicros: large,
    cacheHitRate: 0.5,
    priced: "mixed",
  };
  const row = {
    ...totals,
    agent: "a".repeat(64),
    session: "🌿".repeat(200),
    title: "🌿".repeat(100),
  };
  const result = usageReportResultSchema.parse({
    totals,
    rows: Array.from({ length: 200 }, () => row),
    next: 200,
    pricesAsOf: "2026-01-01",
    overridden: 200,
  });
  expect(encodeMessage({ type: "reply", id: 1, result }).length).toBeLessThan(maxFrameLength / 10);
});

test("the largest override list fits alongside the other settings", () => {
  const priceOverrides = Array.from({ length: 200 }, (_, i) => ({
    agent: "a".repeat(64),
    model: String(i).padStart(100, "m"),
    input: 9999.999999,
    output: 9999.999999,
    cacheRead: 9999.999999,
    cacheWrite: 9999.999999,
  }));
  const data = settingsUpdateParamsSchema.parse({
    defaultPermissionMode: "accept-edits",
    defaultProjectTrust: "untrusted",
    newSessionAgent: {
      agent: "a".repeat(64),
      model: "m".repeat(100),
      thinkingLevel: "l".repeat(32),
      fast: true,
    },
    branchPrefix: "x".repeat(50),
    branchNaming: "semantic",
    branchInstructions: '"'.repeat(480),
    worktreeFolder: "/" + '"'.repeat(4095),
    allowPortForwardStreams: false,
    agentSettingsAccess: "widened",
    agentAnswerScope: "started",
    subagentDepth: 8,
    subagentsRunning: 16,
    subagentFailures: 10,
    continueAfterLimit: false,
    snoozeUntilLimit: false,
    worktreeSweep: false,
    worktreeIdleDays: 365,
    priceOverrides,
  });
  expect(new TextEncoder().encode(JSON.stringify(data)).length).toBeLessThan(maxSettingsBytes);
});

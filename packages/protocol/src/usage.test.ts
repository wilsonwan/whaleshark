import { expect, test } from "vite-plus/test";
import {
  encodeMessage,
  entityListSchema,
  maxFrameLength,
  maxSettingsBytes,
  methodExamples,
  methods,
  missionMethods,
  settingsUpdateParamsSchema,
  usageReportParamsSchema,
  usageReportResultSchema,
  type Result,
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
    discoverSessionPorts: false,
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

test("the usage of a mission takes a range that is longer than zero, and drops fields it does not know", () => {
  const { params, result } = missionMethods["missions.usage"];
  const id = "m".repeat(22);
  for (const range of [{}, { since: 1 }, { until: 0 }, { since: 1, until: 2 }, { thread: id }])
    expect(params.parse({ id, ...range, later: 1 })).toEqual({ id, ...range });
  for (const invalid of [
    { since: 2, until: 1 },
    { since: 1, until: 1 },
    { since: -1 },
    { thread: "shop" },
    { id: "shop" },
  ])
    expect(params.safeParse({ id, ...invalid }).success).toBe(false);
  for (const example of methodExamples["missions.usage"].result as Result<"missions.usage">[]) {
    expect(result.parse(example)).toEqual(example);
    const [thread] = example.threads;
    const later = {
      ...example,
      later: 1,
      coordinator: { ...example.coordinator, later: 1 },
      threads: [{ ...thread, later: 1 }, ...example.threads.slice(1)],
    };
    expect(result.parse(later)).toEqual(example);
  }
});

test("a model in the usage of a mission says what it used, or nothing with an older server", () => {
  const { result } = missionMethods["missions.usage"];
  const [example] = methodExamples["missions.usage"].result as Result<"missions.usage">[];
  const used = { input: "9007199254740993", output: 1, cacheRead: 2, cacheWrite: 3 };
  const report = (model: object) => ({
    ...example,
    coordinator: { ...example!.coordinator, models: [{ agent: "codex", model: null, ...model }] },
  });
  for (const model of [{}, { tokens: used }])
    expect(result.parse(report(model))).toEqual(report(model));
  expect(result.parse(report({ tokens: { ...used, later: 1 } }))).toEqual(report({ tokens: used }));
  const { cacheWrite: _, ...incomplete } = used;
  for (const tokens of [incomplete, { ...used, input: -1 }, { ...used, output: "01" }, null, 6])
    expect(result.safeParse(report({ tokens })).success).toBe(false);
});

test("the answers about usage outside Whaleshark are kept by agent, and an older server has none", () => {
  const usageSources = { claudecode: true, codex: false };
  const update = { usageSources, changed: { usageSources: ["codex", "pi"] } };
  expect(settingsUpdateParamsSchema.parse(update)).toEqual(update);
  expect(settingsUpdateParamsSchema.parse({ usageSources: {} })).toEqual({ usageSources: {} });
  const many = (count: number) =>
    Object.fromEntries(Array.from({ length: count }, (_, i) => ["a" + i, true]));
  expect(settingsUpdateParamsSchema.safeParse({ usageSources: many(64) }).success).toBe(true);
  for (const invalid of [
    { usageSources: many(65) },
    { usageSources: { codex: "yes" } },
    { usageSources: { "": true } },
    { usageSources: null },
    { changed: { usageSources: ["codex"] } },
  ])
    expect(settingsUpdateParamsSchema.safeParse(invalid).success).toBe(false);
  const settings = (more: object) => ({
    kind: "settings",
    id: "machine",
    seq: 1,
    data: { defaultPermissionMode: "ask", defaultProjectTrust: "ask", ...more },
  });
  const [answered, older] = entityListSchema.parse([settings({ usageSources }), settings({})]);
  expect(answered?.data).toMatchObject({ usageSources });
  expect(older?.data).not.toHaveProperty("usageSources");
});

test("the agents that can be read are at most 64 and say what they have", () => {
  const { params, result } = methods["usage.sources"];
  expect(params.parse({ later: 1 })).toEqual({});
  const agent = { agent: "codex", name: "Codex", history: true, limits: false };
  expect(result.parse({ agents: [{ ...agent, later: 1 }] })).toEqual({ agents: [agent] });
  expect(result.parse({ agents: [] })).toEqual({ agents: [] });
  const { limits: _, ...incomplete } = agent;
  for (const agents of [[incomplete], [{ ...agent, name: "" }], Array(65).fill(agent)])
    expect(result.safeParse({ agents }).success).toBe(false);
});

test("speed and custom prices are optional and retain exact amounts", () => {
  const totals = {
    input: 1,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    turns: 1,
    cacheHitRate: 0,
    priced: "estimated",
    unpricedTokens: 0,
    reportedCostMicros: 0,
    estimatedCostMicros: 1,
  };
  const old = {
    totals,
    rows: [{ ...totals, agent: "pi", model: "a" }],
    pricesAsOf: null,
    overridden: 0,
    next: null,
  };
  expect(usageReportResultSchema.parse(old)).toEqual(old);
  const speed = {
    standardCostMicros: 0,
    fastCostMicros: "9007199254740993",
    extraCostMicros: null,
    partial: true,
  };
  const report = {
    ...old,
    totals: { ...totals, speed },
    rows: [{ ...old.rows[0], speed, customPrice: true }],
  };
  expect(usageReportResultSchema.parse(report)).toEqual(report);
});

test("model mappings have distinct sources and terminate in every agent context", () => {
  const first = { model: "First", agent: null, countAs: "Second" };
  const next = { model: "second", agent: "pi", countAs: "Last" };
  const valid = (modelAliases: unknown) =>
    settingsUpdateParamsSchema.safeParse({ modelAliases }).success;
  expect(valid([])).toBe(true);
  expect(valid([first, next])).toBe(true);
  for (const row of [
    { ...first, model: "FIRST" },
    { ...next, countAs: "FIRST" },
    { ...next, countAs: "SECOND" },
    { ...next, countAs: "bad name" },
    { ...next, model: "" },
    { ...next, agent: "Bad" },
  ])
    expect(valid([first, row])).toBe(false);
  expect(valid(Array.from({ length: 201 }, (_, i) => ({ ...first, model: String(i) })))).toBe(
    false,
  );
});

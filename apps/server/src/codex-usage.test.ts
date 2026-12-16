import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test, vi } from "vite-plus/test";
import type { AdapterEvent, UsageSoFar } from "./adapter.ts";
import { CodexMapping } from "./codex-mapping.ts";
import { standInModel } from "./codex-stand-in-scripts.ts";
import { logsFolderName } from "@whaleshark/server-release";
import { rawLogFileName } from "./raw-log.ts";
import { TestClock } from "./test-sessions.ts";
import { CodexSteers } from "./codex-steers.ts";
import {
  connect,
  dataDir,
  entityData,
  home,
  start,
  startSession,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForState,
} from "./test-session-server.ts";
import type { ProtocolClient } from "./test-support.ts";

useSessionServers();
vi.setConfig({ testTimeout: 30000 });

const counts = (n: number) => ({
  totalTokens: n * 10,
  inputTokens: n * 6,
  cachedInputTokens: n * 2,
  cacheWriteInputTokens: n,
  outputTokens: n * 4,
  reasoningOutputTokens: n * 3,
});
const figures = (n: number) => ({
  input: n * 3,
  cacheRead: n * 2,
  cacheWrite: n,
  output: n * 4,
  reasoning: n * 3,
  cost: null,
});
const totals = (n: number) => ({ cost: "0", models: [{ key: "thread", ...figures(n) }] });
const scope = { threadId: "thread", turnId: "turn" };
function run(open?: { reference: string; usageSoFar?: UsageSoFar }) {
  const events: AdapterEvent[] = [];
  const drops: string[] = [];
  const mapping = new CodexMapping(
    { report: (event) => events.push(event), drop: (reason) => drops.push(reason) },
    open,
  );
  mapping.threadOpened("thread", "first");
  mapping.turnStarting();
  const note = (method: string, params: object) =>
    mapping.notification(method, { ...scope, ...params });
  return {
    mapping,
    events,
    drops,
    note,
    sample: (total: unknown, params: object = {}, extra: object = {}) =>
      note("thread/tokenUsage/updated", { tokenUsage: { total, ...extra }, ...params }),
    end: (status = "completed", error?: unknown) =>
      note("turn/completed", { turn: { id: "turn", status, error } }),
  };
}

test("ordered snapshots separate models without charging duplicates, child threads, auxiliary threads or late events", () => {
  const { mapping, events, drops, sample, end, note } = run();
  sample(counts(1));
  sample(counts(100), { threadId: "child" });
  sample(counts(100), { threadId: "aux" });
  sample(counts(100), { turnId: "last" });
  note("model/rerouted", { toModel: "second" });
  sample(counts(3));
  sample(counts(3));
  expect(events).toEqual([]);
  mapping.turnStarted("turn");
  mapping.setModel("first");
  sample(counts(4));
  end("failed");
  sample(counts(100));
  mapping.turnRefused();
  expect(events).toEqual([
    { type: "usage", model: "first", ...figures(2), more: true },
    { type: "usage", model: "second", ...figures(2), totals: totals(4) },
    { type: "turn-ended", outcome: "failed", error: "Codex reported an error" },
  ]);
  expect(drops).toEqual([]);
});

test("a completed reply keeps its model when the switch precedes its first snapshot", () => {
  const { mapping, events, note, sample, end } = run();
  mapping.turnStarted("turn");
  const item = { type: "agentMessage", id: "r", text: "" };
  note("item/started", { item });
  note("item/agentMessage/delta", { itemId: "r", delta: "Answer" });
  note("item/completed", { item: { ...item, text: "Answer" } });
  const clock = new TestClock();
  clock.setTimeout(() => sample(counts(1)), 1000);
  mapping.setModel("second");
  sample(counts(0));
  clock.advance(1000);
  sample(counts(2));
  end();
  expect(events.filter((e) => e.type === "item-changed")).toMatchObject([
    { content: { model: "first", text: "Answer" } },
  ]);
  expect(events.filter((e) => e.type === "usage")).toMatchObject([
    { model: "first", input: 3 },
    { model: "second", input: 3 },
  ]);
});

test("a switch while a reply streams does not relabel earlier usage or guess the overlapping call", () => {
  const { mapping, events, note, sample, end } = run();
  mapping.turnStarted("turn");
  sample(counts(1));
  note("item/started", { item: { type: "agentMessage", id: "r", text: "" } });
  mapping.setModel("second");
  sample(counts(1));
  sample(counts(2));
  sample(counts(3));
  end();
  expect(events.filter((e) => e.type === "usage")).toMatchObject([
    { model: "first", input: 3 },
    { model: null, input: 3 },
    { model: "second", input: 3 },
  ]);
});

test("resuming from a missing or unusable baseline saves just the first snapshot, even without context", () => {
  for (const usageSoFar of [
    undefined,
    { models: [], cost: "0" },
    { models: [{ ...figures(1), key: "other" }], cost: "0" },
    totals(-1),
  ]) {
    const { mapping, events, sample, end } = run({ reference: "thread", usageSoFar });
    mapping.turnStarted("turn");
    sample({ totalTokens: 999 });
    sample(counts(90));
    end();
    expect(events[0]).toEqual({
      type: "usage",
      model: null,
      ...figures(0),
      totalsOnly: true,
      totals: totals(90),
    });
    mapping.turnStarting();
    mapping.turnStarted("turn");
    sample(counts(90));
    sample(counts(94));
    end("interrupted");
    expect(events.slice(2)).toEqual([
      { type: "usage", model: "first", ...figures(4), totals: totals(94) },
      { type: "turn-ended", outcome: "interrupted" },
    ]);
  }
});

test("invalid, overflowing and regressing counts leave the context, outcome and next difference intact", () => {
  const { mapping, events, drops, sample, end } = run({
    reference: "thread",
    usageSoFar: totals(5),
  });
  mapping.turnStarted("turn");
  const bad = [
    null,
    [],
    counts(4),
    { ...counts(6), totalTokens: 61 },
    { ...counts(6), cachedInputTokens: 31 },
    { ...counts(6), reasoningOutputTokens: 25 },
    { ...counts(6), reasoningOutputTokens: 20 },
    { ...counts(6), cacheWriteInputTokens: 1 },
    { ...counts(6), cachedInputTokens: 9 },
    { ...counts(6), cachedInputTokens: 16 },
    { ...counts(0), inputTokens: Number.MAX_SAFE_INTEGER, outputTokens: 1, totalTokens: 2 ** 53 },
    ...Object.keys(counts(1)).flatMap((key) =>
      [-1, 1.5, 2 ** 53, "3", null, Infinity].map((v) => ({ ...counts(6), [key]: v })),
    ),
  ];
  for (const total of bad)
    sample(total, {}, { modelContextWindow: 100, last: { totalTokens: 80 } });
  expect(drops).toEqual(bad.map(() => "invalid Codex token counts"));
  expect(events).toEqual(bad.map(() => ({ type: "context", used: 80, limit: 100 })));
  sample({ ...counts(7), cost: 10 });
  end();
  expect(events.slice(-2)).toEqual([
    { type: "usage", model: "first", ...figures(2), totals: totals(7) },
    { type: "turn-ended", outcome: "done" },
  ]);
});

test.each([
  ["malformed", { ...counts(2), inputTokens: -1 }],
  ["missing", undefined],
  ["inconsistent with earlier reasoning", { ...counts(2), reasoningOutputTokens: 8 }],
] as const)(
  "a reroute after a snapshot that is %s leaves the inseparable difference unattributed",
  (_, invalid) => {
    const { mapping, events, sample, end, note } = run();
    mapping.turnStarted("turn");
    sample(counts(1));
    const clock = new TestClock();
    note("item/completed", { item: { type: "agentMessage", id: "a", text: "First" } });
    sample(invalid, {}, { last: { totalTokens: 10 } });
    clock.setTimeout(() => sample(counts(3)), 1000);
    note("model/rerouted", { toModel: "second" });
    clock.advance(1000);
    sample(counts(4));
    end();
    expect(events.filter((e) => e.type === "usage")).toEqual([
      { type: "usage", model: "first", ...figures(1), more: true },
      { type: "usage", model: null, ...figures(2), more: true },
      { type: "usage", model: "second", ...figures(1), totals: totals(4) },
    ]);
  },
);

test.each([
  [Number.MAX_SAFE_INTEGER, 0, true],
  [Number.MAX_SAFE_INTEGER - 1, 1, true],
  [Number.MAX_SAFE_INTEGER, 1, false],
  [2 ** 53, 0, false],
  [0.5, 0.5, false],
] as const)(
  "validates input %d and output %d even with a consistent total",
  (inputTokens, outputTokens, valid) => {
    const { mapping, events, drops, sample, end } = run();
    mapping.turnStarted("turn");
    sample({ ...counts(0), inputTokens, outputTokens, totalTokens: inputTokens + outputTokens });
    end();
    expect(drops).toHaveLength(valid ? 0 : 1);
    expect(events.filter((e) => e.type === "usage")).toHaveLength(valid ? 1 : 0);
  },
);

test("safe maximum, absent cache counts and no figures", () => {
  const { mapping, events, sample, end } = run();
  mapping.turnStarted("turn");
  sample(counts(0));
  sample({ inputTokens: 4 });
  end();
  expect(events).toEqual([{ type: "turn-ended", outcome: "done" }]);
  mapping.turnStarting();
  mapping.turnStarted("turn");
  const max = Number.MAX_SAFE_INTEGER;
  sample({ inputTokens: max, outputTokens: 0, totalTokens: max, reasoningOutputTokens: 0 });
  end();
  expect(events[1]).toMatchObject({
    input: max,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    cost: null,
  });
});

test.each([32, 33, 40])(
  "bounds %i model buckets and folds only excess work into unknown",
  (size) => {
    const { mapping, events, sample, end } = run();
    mapping.turnStarted("turn");
    for (let i = 1; i <= size; i++) {
      mapping.setModel(String(i).padStart(100, "m"));
      sample(counts(i));
    }
    end();
    const rows = events.filter((e) => e.type === "usage");
    expect(rows).toHaveLength(32);
    expect(rows[30]!.model).toHaveLength(100);
    expect(rows[31]).toMatchObject({
      model: size === 32 ? "32".padStart(100, "m") : null,
      ...figures(size - 31),
      totals: totals(size),
    });
    expect(rows.slice(0, 31).every((row) => row.more && !row.totals)).toBe(true);
  },
);

test("invalid model identifiers stay unknown", () => {
  const { mapping, events, sample, end } = run();
  mapping.turnStarted("turn");
  mapping.setModel("a".repeat(101));
  sample(counts(1));
  mapping.setModel("bad\nmodel");
  sample(counts(2));
  mapping.notification("model/rerouted", { ...scope, toModel: "bad\nmodel" });
  sample(counts(3));
  sample(counts(4));
  end();
  expect(events[0]).toEqual({ type: "usage", model: null, ...figures(4), totals: totals(4) });
});

const limit = {
  message: "Limit reached",
  codexErrorInfo: "usageLimitExceeded",
  resetsAt: 2200000000,
};
test("an untyped failed turn cannot inherit an earlier limit", () => {
  const { mapping, note, events, end } = run();
  mapping.turnStarted("turn");
  note("error", { willRetry: false, error: limit });
  end("failed");
  expect(events[0]).toHaveProperty("limit");
  mapping.turnStarting();
  mapping.turnStarted("next");
  note("turn/completed", {
    turn: { id: "next", status: "failed", error: { message: "Unrelated" } },
  });
  expect(events[1]).toEqual({ type: "turn-ended", outcome: "failed", error: "Unrelated" });
});

test("typed stops are current, non-retrying and failed, with no invented reset or carry-over", () => {
  for (const [params, status, info, limited] of [
    [{}, "failed", null, true],
    [{}, "failed", "other", false],
    [{}, "completed", null, false],
    [{}, "interrupted", null, false],
    [{ threadId: "child" }, "failed", null, false],
    [{ turnId: "other" }, "failed", null, false],
    [{ willRetry: true }, "failed", null, false],
    [{ willRetry: undefined }, "failed", null, false],
  ] as const) {
    const { mapping, events, note, end } = run();
    note("error", { willRetry: false, error: limit, ...params });
    mapping.turnStarted("turn");
    end(status, { message: "usageLimitExceeded", codexErrorInfo: info });
    expect("limit" in events[0]!).toBe(limited);
    mapping.turnStarting();
    mapping.turnStarted("turn");
    end("failed", { message: "usage limit reached", codexErrorInfo: "rateLimitExceeded" });
    expect(events[1]).not.toHaveProperty("limit");
  }
});

test.each([
  "usageLimitExceeded",
  "apiKeySpendLimitExceeded",
  "projectSpendLimitExceeded",
  "organizationSpendLimitExceeded",
])("Codex classifies %s as a usage limit", (codexErrorInfo) => {
  const { mapping, events, end } = run();
  mapping.turnStarted("turn");
  end("failed", { message: "Stopped", codexErrorInfo });
  expect(events).toEqual([
    { type: "turn-ended", outcome: "failed", error: "Stopped", limit: { resetsAt: null } },
  ]);
});

test("a full window, text or unrelated failure is insufficient evidence", () => {
  const { mapping, events, end, note } = run();
  mapping.turnStarted("turn");
  note("account/rateLimits/updated", { rateLimits: { primary: { usedPercent: 100 } } });
  end("failed", { message: "usageLimitExceeded" });
  expect(events.at(-1)).not.toHaveProperty("limit");
});

test("the completion itself can identify a limit and a deferred steer preserves the bounded error", async () => {
  const { mapping, events, end } = run();
  mapping.turnStarted("turn");
  end("failed", { ...limit, message: "a".repeat(65534), additionalDetails: "more" });
  const event = events[0]!;
  if (event.type !== "turn-ended" || event.outcome !== "failed") throw new Error();
  expect(event.error.length).toBe(65536);
  expect(event.limit).toEqual({ resetsAt: null });
  let answer!: (value: unknown) => void;
  let sent!: (id: string) => void;
  const pending = new Promise<unknown>((resolve) => {
    answer = resolve;
  });
  const receipt = new Promise<string>((resolve) => {
    sent = resolve;
  });
  const ended = vi.fn();
  const steers = new CodexSteers({
    input: async () => [],
    send: async (_, id) => {
      sent(id);
      return pending;
    },
    taken: () => {},
    end: ended,
    failed: () => {
      throw new Error();
    },
    log: () => {},
  });
  steers.start("turn");
  steers.add("key", "steer", []);
  steers.receipt(await receipt);
  steers.end(event);
  expect(ended).not.toHaveBeenCalled();
  answer({ turnId: "turn" });
  await vi.waitFor(() => expect(ended).toHaveBeenCalledWith(event));
});

function report(peer: ProtocolClient, by: "model" | "session") {
  const now = Date.now();
  return peer.client.call("usage.report", {
    by,
    agent: "codex",
    since: now - 86400000,
    until: now + 86400000,
  });
}

function startMode(mode: string) {
  mkdirSync(join(home, ".codex-stand-in"), { recursive: true });
  writeFileSync(join(home, ".codex-stand-in", "start"), mode);
}

test("reports by session and model after calls, a live switch, reroute, compaction, failure, exit and restart", async () => {
  const server = await start("codex");
  let peer = await connect();
  const session = await startSession(peer, "codex");
  startMode("live-model");
  expect(await turn(peer, session, "usage")).toBe("done");
  expect((await entityData(peer, "session", session)).context).toEqual({ used: 50, limit: 4096 });
  const beforeSwitch = peer.events.length;
  const agentLog = () => readFileSync(join(dataDir, logsFolderName, rawLogFileName), "utf8");
  const offset = agentLog().length;
  await peer.client.call("sessions.send", { session, text: "usage-switch" });
  await vi.waitFor(
    () => {
      const completed = agentLog()
        .slice(offset)
        .split("\n")
        .some(
          (line) =>
            line.includes(` ${session} {"method":"item/completed"`) &&
            line.includes('"type":"agentMessage"'),
        );
      expect(completed).toBe(true);
    },
    { timeout: 10000 },
  );
  await peer.client.call("sessions.setModel", { session, model: "large", thinkingLevel: "low" });
  writeFileSync(join(home, ".codex-stand-in", "release"), "");
  await waitForState(peer, session, "done", beforeSwitch);
  expect(await timeline(peer, session)).toContainEqual(
    expect.objectContaining({ text: "First call" }),
  );
  await vi.waitFor(async () => expect((await report(peer, "session")).totals.turns).toBe(2), {
    timeout: 10000,
  });
  const rows = (await report(peer, "model")).rows;
  expect(rows).toHaveLength(3);
  expect(rows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        model: standInModel,
        input: 48,
        output: 40,
        cacheRead: 20,
        cacheWrite: 12,
        unpricedTokens: 120,
      }),
      expect.objectContaining({ model: "large", input: 12, output: 10 }),
      expect.objectContaining({
        model: "gpt-5.3-codex",
        input: 12,
        output: 10,
        priced: "estimated",
        estimatedCostMicros: 162,
      }),
    ]),
  );
  const from = peer.events.length;
  await peer.client.call("sessions.compact", { session });
  await waitForState(peer, session, "done", from);
  expect(await turn(peer, session, "limit-stop-no-reset")).toBe("error");
  expect((await entityData(peer, "session", session)).limitWait).toEqual({
    resetsAt: null,
    action: "none",
  });
  expect(await turn(peer, session, "usage-exit")).toBe("error");
  expect((await report(peer, "session")).rows).toMatchObject([{ session, input: 180, turns: 5 }]);
  await stop(server);
  await start("codex");
  peer = await connect();
  expect(await turn(peer, session, "usage")).toBe("done");
  expect((await report(peer, "session")).rows).toMatchObject([
    { session, input: 216, output: 180, cacheRead: 90, cacheWrite: 54, turns: 6 },
  ]);
});

test("a baseline survives trimming and an old session without one skips its first snapshot", async () => {
  const server = await start("codex");
  let peer = await connect();
  const session = await startSession(peer, "codex");
  await turn(peer, session, "usage");
  await stop(server);
  const db = new DatabaseSync(join(dataDir, "server.db"));
  try {
    db.exec("DELETE FROM usage");
  } finally {
    db.close();
  }
  const second = await start("codex");
  peer = await connect();
  await turn(peer, session, "usage");
  expect((await report(peer, "session")).totals).toMatchObject({ input: 36, turns: 1 });
  await stop(second);
  const legacy = new DatabaseSync(join(dataDir, "server.db"));
  try {
    legacy.exec("UPDATE sessions SET usage_so_far=NULL");
  } finally {
    legacy.close();
  }
  await start("codex");
  peer = await connect();
  await turn(peer, session, "usage");
  expect((await report(peer, "session")).totals).toMatchObject({ input: 60, turns: 2 });
});

test.each(["limit-compact", "stop-compact"])("usage survives %s", async (mode) => {
  await start("codex");
  const peer = await connect();
  const session = await startSession(peer, "codex");
  startMode(mode);
  expect(await turn(peer, session, "usage")).toBe("done");
  const from = peer.events.length;
  await peer.client.call("sessions.compact", { session });
  if (mode === "stop-compact") {
    await vi.waitFor(
      async () =>
        expect(await timeline(peer, session)).toContainEqual(
          expect.objectContaining({ kind: "compaction", status: "running" }),
        ),
      { timeout: 10000 },
    );
    await peer.client.call("sessions.stop", { session });
  }
  await waitForState(peer, session, mode === "stop-compact" ? "stopped" : "error", from);
  const wait = (await entityData(peer, "session", session)).limitWait;
  expect(wait).toEqual(mode === "stop-compact" ? null : { resetsAt: null, action: "none" });
  expect((await report(peer, "session")).totals).toMatchObject({ turns: 2, input: 72 });
});

import { plainText } from "./clean-text.ts";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import type { AgentCheck, ReportedLimits } from "./adapter.ts";
import { codexAdapter } from "./codex.ts";
import { codexLimits, CodexLimits } from "./codex-limits.ts";
import { codexStandIn, codexStandInVersion } from "./test-setups.ts";
import { AgentModels } from "./agent-models.ts";
import { AgentModes } from "./agent-modes.ts";
import { Directory } from "./directory.ts";
import { Sessions, idleCloseMs, maxSessions, maxQueued } from "./sessions.ts";
import { memoryDatabase } from "./test-connection.ts";
import { TestClock, MemoryProcesses, testAttachments, testPages } from "./test-sessions.ts";
import { resolveReset } from "./usage/continuations.ts";
import { PlanLimits, normaliseLimits, nextLimitObservation } from "./usage/limits.ts";
import {
  allowUsage,
  connect,
  dataDir,
  folder,
  home,
  isRunning,
  start,
  startSession,
  turn,
  useSessionServers,
} from "./test-session-server.ts";

useSessionServers();
vi.setConfig({ testTimeout: 20_000 });
const state = (file: string) => join(home, ".codex-stand-in", file);
function mode(value: string) {
  mkdirSync(state(""), { recursive: true });
  writeFileSync(state("account"), value);
}

function calls() {
  return readFileSync(state("accounts"), "utf8")
    .trim()
    .split("\n")
    .map(
      (line) =>
        JSON.parse(line) as { pid: number; folder: string; params: { idempotencyKey?: string } },
    );
}

function cleaned() {
  for (const { pid, folder } of calls()) {
    expect(isRunning(pid)).toBe(false);
    expect(existsSync(folder)).toBe(false);
  }
}

function setup(status: AgentCheck = { state: "ready", version: codexStandInVersion }) {
  const clock = new TestClock();
  const env = { HOME: home };
  const adapter = codexAdapter({ clock, locate: () => codexStandIn(codexStandInVersion) });
  const cache = new PlanLimits({
    answer: () => true,
    clock,
    adapters: [adapter],
    environment: async () => env,
    check: async () => status,
    log: () => {},
  });
  return { clock, cache, adapter, env };
}

test("reads in isolation alongside a session, spends once and reads afresh", async () => {
  await start("codex", { TMPDIR: home });
  const peer = await connect();
  await allowUsage(peer, "codex");
  const session = await startSession(peer, "codex");
  await turn(peer, session, "usage");
  const threads = readdirSync(state("threads"));
  expect(threads).toHaveLength(1);
  expect(existsSync(state("accounts"))).toBe(false);
  const { agents } = await peer.client.call("usage.limits", {});
  expect(agents[0]).toMatchObject({
    agent: "codex",
    state: "ok",
    spendReset: true,
    limits: {
      plan: "plus",
      banked: 1,
      windows: [
        {
          id: "primary",
          percentUsed: 80,
          lengthMs: 18_000_000,
          resetsAt: 1800000000000,
          scope: null,
        },
        { id: "secondary", percentUsed: 20, lengthMs: null, resetsAt: null },
        { scope: "extra", percentUsed: 30 },
      ],
    },
  });
  expect(await peer.client.call("usage.spendReset", { agent: "codex" })).toMatchObject({
    state: "ok",
    limits: { banked: 0 },
  });
  expect(calls()).toHaveLength(4);
  for (const [index, call] of calls().entries()) {
    const spend = index === 2;
    expect(call).toMatchObject({
      folder: expect.stringContaining(home),
      permissions: 0o700,
      files: [],
      disabled: "1",
      capabilities: null,
      programArguments: ["app-server", "--listen", "stdio://"],
      history: [
        "initialize",
        "initialized",
        spend ? "account/rateLimitResetCredit/consume" : "account/rateLimits/read",
      ],
    });
    expect(call.params).toEqual(
      spend
        ? { idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/u) }
        : { excludeResetCreditDetails: false },
    );
  }
  cleaned();
  expect(await turn(peer, session, "usage")).toBe("done");
  expect(readdirSync(state("threads"))).toEqual(threads);
  expect(
    readFileSync(join(dataDir, "logs", "agents.log"), "utf8").includes("private account"),
  ).toBe(false);
});

test("a confirmed reset forwards the shared provider request ID", async () => {
  const { adapter, env, cache } = setup();
  const id = "8c3d4055-a87d-852f-8304-e303890c1351";
  await adapter.spendReset!(
    { clean: plainText, env, signal: new AbortController().signal },
    undefined,
    undefined,
    id,
  );
  expect(calls()[0]?.params.idempotencyKey).toBe(id);
  await cache.close();
});

test("signed out, Codex keeps the capabilities but cannot read or spend", async () => {
  const { cache, adapter } = setup({
    state: "signed-out",
    version: codexStandInVersion,
    message: "signed out",
  });
  expect(adapter.capabilities).toMatchObject({ limits: true, spendReset: true, limitStop: true });
  expect((await cache.list()).agents[0]).toMatchObject({ state: "failed", limits: null });
  await expect(cache.spend("codex")).rejects.toMatchObject({ code: "agent_unavailable" });
  expect(existsSync(state("accounts"))).toBe(false);
  await cache.close();
});

test("rejects bad readings without clearing a good one or disclosing account data", async () => {
  const { cache, clock, adapter, env } = setup();
  const first = (await cache.list()).agents[0]!;
  expect(first.state).toBe("ok");
  clock.advance(30_001);
  mode("fail");
  const failed = (await cache.list(true)).agents[0]!;
  expect(failed).toMatchObject({
    state: "failed",
    limits: first.limits,
    message: "Codex could not read the plan limits",
  });
  for (const bad of ["prompt", "malformed"]) {
    mode(bad);
    await expect(
      adapter.readLimits!({ clean: plainText, env, signal: new AbortController().signal }),
    ).rejects.toThrow(/Codex (reported no usable|returned an unreadable|could not read)/u);
  }
  cleaned();
  await cache.close();
});

test("only successful reset outcomes trigger a refresh and every attempt has its own id", async () => {
  const { cache } = setup();
  for (const outcome of ["noCredit", "unknown"]) {
    mode(outcome);
    await expect(cache.spend("codex")).rejects.toMatchObject({
      code: "failed",
      message: expect.not.stringContaining("private"),
    });
  }
  expect(calls()).toHaveLength(2);
  mode("alreadyRedeemed");
  expect(await cache.spend("codex")).toMatchObject({ state: "ok" });
  expect(calls()).toHaveLength(4);
  expect(
    new Set(
      calls()
        .slice(0, 3)
        .map((c) => c.params.idempotencyKey),
    ).size,
  ).toBe(3);
  cleaned();
  await cache.close();
});

test.each(["read", "abort"])("cancels and cleans up a hanging %s without retry", async (stage) => {
  const { cache, adapter, clock, env } = setup();
  mode("hang");
  const controller = new AbortController();
  const check = { env, clean: plainText, signal: controller.signal };
  const result = adapter.readLimits!(check).catch((e: unknown) => e);
  await vi.waitFor(() => expect(calls()).toHaveLength(1), { timeout: 10000, interval: 5 });
  if (stage === "abort") controller.abort();
  else {
    clock.advance(29999);
    expect(isRunning(calls()[0]!.pid)).toBe(true);
    clock.advance(1);
  }
  expect(await result).toBeInstanceOf(Error);
  await cache.close();
  expect(calls()).toHaveLength(1);
  cleaned();
  expect(clock.pending).toBe(0);
});

test("closing waits for the child and folder of a read in progress", async () => {
  const { cache } = setup();
  mode("hang");
  const pending = cache.list(true).catch(() => {});
  await vi.waitFor(() => expect(calls()).toHaveLength(1), { timeout: 10000, interval: 5 });
  await cache.close();
  await pending;
  cleaned();
});

test("abort before launch, missing executable and failed spawn all give a bounded diagnostic", async () => {
  const env = { HOME: home };
  for (const locate of [
    () => undefined,
    () => ({ command: join(home, "private"), args: [] }),
    () => codexStandIn(codexStandInVersion),
  ]) {
    const adapter = codexAdapter({ locate });
    const signal =
      locate()?.command === process.execPath ? AbortSignal.abort() : new AbortController().signal;
    await expect(adapter.readLimits!({ clean: plainText, env, signal })).rejects.toThrow(
      "Codex could not read the plan limits",
    );
  }
  expect(existsSync(state("accounts"))).toBe(false);
});

test("bounds figures and display text, ignores credits and uses stable ids for named and overlapping windows", () => {
  const long = "🐋".repeat(101);
  const rateLimits = {
    limitId: "codex",
    planType: long,
    primary: { usedPercent: 0, resetsAt: 0, windowDurationMins: 1 },
    secondary: { usedPercent: 130, windowDurationMins: 576000, resetsAt: 9007199254740 },
  };
  const named = Object.fromEntries(
    Array.from({ length: 20 }, (_, i) => [
      long + i,
      { limitName: "a\n" + long, primary: { usedPercent: 1.26 } },
    ]),
  );
  const reply = {
    rateLimits,
    rateLimitsByLimitId: { codex: rateLimits, ...named },
    unknown: "unused",
  };
  const result = codexLimits(reply, plainText);
  expect(result.windows).toHaveLength(16);
  expect(result.plan).toBe("🐋".repeat(99) + "…");
  const ids = result.windows.map((w) => w.id);
  expect(new Set(ids).size).toBe(16);
  expect(ids.every((id) => /^[ -~]{1,64}$/u.test(id))).toBe(true);
  expect(codexLimits(reply, plainText).windows.map((w) => w.id)).toEqual(ids);
  const clean = normaliseLimits(result, () => {});
  expect(clean.windows[0]).toMatchObject({ percentUsed: 0, resetsAt: 0, lengthMs: 60000 });
  expect(clean.windows[1]).toMatchObject({
    percentUsed: 100,
    resetsAt: 9007199254740000,
    lengthMs: 400 * 86400000,
  });
  expect(clean.windows[2]).toMatchObject({ scope: "a " + "🐋".repeat(97) + "…", percentUsed: 1.3 });
  for (const availableCount of [0, 1000, 1001, -1, 1.1, "4", null]) {
    expect(
      codexLimits(
        { rateLimits, rateLimitResetCredits: { availableCount, credits: [{}] } },
        plainText,
      ).banked,
    ).toBe(availableCount === 0 || availableCount === 1000 ? availableCount : null);
  }
  const partial = {
    primary: { resetsAt: 9007199254741, windowDurationMins: 576001, usedPercent: 40 },
    secondary: { usedPercent: -1, windowDurationMins: 0, resetsAt: -1 },
    credits: { balance: "5" },
  };
  expect(codexLimits({ rateLimits: partial }, plainText)).toMatchObject({
    plan: null,
    banked: null,
    windows: [{ percentUsed: 40, resetsAt: null, lengthMs: null }],
  });
  for (const primary of [
    null,
    {},
    [],
    { usedPercent: Infinity },
    { resetsAt: 0.5 },
    { windowDurationMins: 1.1 },
    { usedPercent: "5" },
  ])
    expect(() => codexLimits({ rateLimits: { primary } }, plainText)).toThrow();
  for (const bad of [null, {}, { rateLimits, rateLimitsByLimitId: [] }])
    expect(() => codexLimits(bad, plainText)).toThrow();
});

test("two sessions merge sparse updates by arrival and a delayed window cannot undo a read", async () => {
  const { clock, cache } = setup();
  const events: ReportedLimits[] = [];
  const live = () =>
    new CodexLimits(clock, {
      clean: plainText,
      latestLimits: () => cache.latest("codex"),
      report(event) {
        if (event.type !== "limits") throw new Error("Unexpected event");
        events.push(event.limits);
        cache.merge("codex", event.limits);
      },
    });
  const first = live(),
    second = live();
  const update = (session: CodexLimits, usedPercent: number, limitId = "codex") =>
    session.update({ rateLimits: { limitId, planType: "old", primary: { usedPercent } } });
  for (const bad of [
    null,
    {},
    { rateLimits: [] },
    { rateLimits: { primary: { usedPercent: -1 } } },
  ])
    first.update(bad);
  expect(events).toHaveLength(0);
  first.update({
    rateLimits: { primary: { resetsAt: 10, windowDurationMins: 5, usedPercent: 4 } },
  });
  expect(events).toHaveLength(1);
  update(first, 10);
  update(second, 20);
  expect(cache.latest("codex")?.windows[0]).toMatchObject({
    percentUsed: 20,
    resetsAt: 10000,
    lengthMs: 300000,
  });
  update(first, 30, "extra");
  update(first, 40, "extra");
  const order = nextLimitObservation();
  clock.advance(9999);
  expect(events).toHaveLength(2);
  clock.advance(1);
  expect(events[2]).toMatchObject({
    plan: null,
    banked: null,
    windows: [{ percentUsed: 10 }, { percentUsed: 40 }],
  });
  expect(events[2]!.observations!.get("primary")).toBeLessThan(order);
  expect(cache.latest("codex")?.windows).toMatchObject([{ percentUsed: 20 }, { percentUsed: 40 }]);
  update(first, 55);
  for (let i = 0; i < 18; i++) update(first, i, "named" + i);
  await cache.spend("codex");
  clock.advance(10000);
  expect(events[3]?.windows).toHaveLength(16);
  expect(cache.latest("codex")).toMatchObject({ plan: "plus", banked: 0 });
  expect(cache.latest("codex")?.windows[0]).toMatchObject({ percentUsed: 0 });
  update(first, 99);
  first.close();
  second.close();
  clock.advance(10000);
  expect(events).toHaveLength(4);
  await cache.close();
});

test("a sparse update retains pending figures and a window arriving exactly at ten seconds is immediate", async () => {
  const { clock, cache } = setup();
  const live = new CodexLimits(clock, {
    clean: plainText,
    latestLimits: () => cache.latest("codex"),
    report(event) {
      if (event.type === "limits") cache.merge("codex", event.limits);
    },
  });
  const send = (primary: object) => live.update({ rateLimits: { primary } });
  const now = clock.now();
  send({ usedPercent: 25, windowDurationMins: 60, resetsAt: now / 1000 + 600 });
  send({ usedPercent: 75, windowDurationMins: 300, resetsAt: now / 1000 + 2400 });
  send({ usedPercent: 100 });
  clock.advance(9999);
  expect(cache.latest("codex")?.windows[0]?.percentUsed).toBe(25);
  clock.advance(1);
  expect(cache.latest("codex")?.windows[0]).toMatchObject({
    percentUsed: 100,
    lengthMs: 18_000_000,
    resetsAt: now + 2_400_000,
  });
  clock.advance(10_000);
  send({ usedPercent: 0 });
  expect(cache.latest("codex")?.windows[0]?.percentUsed).toBe(0);
  expect(clock.pending).toBe(0);
  send({ usedPercent: 100, resetsAt: now / 1000 + 900 });
  expect(live.pendingReset()).toBe(now + 900_000);
  cache.merge(
    "codex",
    codexLimits(
      { rateLimits: { primary: { usedPercent: 20, resetsAt: now / 1000 + 1800 } } },
      plainText,
    ),
  );
  expect(live.pendingReset()).toBeNull();
  send({ usedPercent: 100 });
  expect(live.pendingReset()).toBe(now + 1_800_000);
  clock.advance(10_000);
  expect(cache.latest("codex")?.windows[0]?.resetsAt).toBe(now + 1_800_000);
  live.close();
  await cache.close();
});

test("only full windows of the same Codex allowance extend an inferred reset", () => {
  const now = new TestClock().now();
  const full = (seconds: number) => ({ usedPercent: 100, resetsAt: now / 1000 + seconds });
  const limits = codexLimits(
    {
      rateLimits: { limitId: "a", limitName: "Shared", primary: full(60), secondary: full(120) },
      rateLimitsByLimitId: { b: { limitName: "Shared", primary: full(180) } },
    },
    plainText,
  );
  expect(resolveReset("codex", null, now, limits)).toBe(now + 120_000);
  expect(resolveReset("codex", now + 30_000, now, limits)).toBe(now + 30_000);
});

test("snooze and continuation wait for both pending Codex windows to reset", async () => {
  const { clock, cache, adapter, env } = setup();
  const directory = new Directory();
  const db = memoryDatabase();
  const project = "3b9e1f4a-62c8-4d0e-a7b5-8c1d2e3f4a5b";
  db.prepare("INSERT INTO projects (id,name,path,trust) VALUES (?,?,?,'trusted')").run(
    project,
    "Codex",
    folder,
  );
  const log = vi.fn();
  const raw = vi.fn();
  const environment = async () => env;
  const sessions = new Sessions({
    clock,
    db,
    directory,
    log,
    environment,
    limits: cache,
    limitSettings: () => ({ snoozeUntilLimit: true, continueAfterLimit: true }),
    adapters: [adapter],
    modes: new AgentModes([adapter], log),
    defaultMode: () => "ask",
    projects: {
      get: () => ({ path: folder, trust: "trusted" }),
      writeTrust() {},
      trustStored: () => true,
    },
    models: new AgentModels({
      clock,
      log,
      environment,
      check: async () => ({ state: "ready", version: codexStandInVersion }),
    }),
    attachments: testAttachments(db, clock),
    pages: testPages,
    processes: new MemoryProcesses(),
    rawLog: { write: raw },
    fail: (e) => {
      throw e;
    },
    limit: maxSessions,
    idleCloseMs,
    maxQueued,
  });
  try {
    sessions.recover();
    sessions.load();
    mkdirSync(state(""), { recursive: true });
    writeFileSync(state("start"), "limit-windows");
    const session = sessions.start({ project, agent: "codex" }).session.id;
    const data = () => directory.get("session", session)?.data;
    sessions.send({ session, text: "limit-stop" });
    await vi.waitFor(() => expect(data()?.state).toBe("error"), { timeout: 10000, interval: 5 });
    const resetsAt = clock.now() + 2 * 86_400_000;
    expect(cache.latest("codex")?.windows[0]?.percentUsed).toBe(25);
    expect(data()).toMatchObject({
      snoozedUntil: resetsAt,
      limitWait: { resetsAt, action: "continue" },
    });
    expect(sessions.fetch({ session }).items.at(-1)).toMatchObject({
      outcome: "failed",
      error: "Allowance exhausted",
      limit: { resetsAt },
    });
    clock.advance(10_000);
    expect(cache.latest("codex")?.windows[0]?.percentUsed).toBe(100);
    clock.advance(3_660_000);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(data()?.state).toBe("error");
    expect(data()?.limitWait).toEqual({ resetsAt, action: "continue" });
    expect(JSON.stringify([raw.mock.calls, log.mock.calls]).includes("private account")).toBe(
      false,
    );
  } finally {
    await sessions.close();
    await cache.close();
    db.close();
  }
});

test.each(["immediate", "queued"])(
  "a sparse Codex reset after a full window requests the new percentage (%s)",
  async (delivery) => {
    const { clock, cache, adapter } = setup();
    const reset = clock.now() / 1000 + 60;
    const reading = (usedPercent: number, resetsAt: number) =>
      codexLimits({ rateLimits: { primary: { usedPercent, resetsAt } } }, plainText);
    const read = vi
      .spyOn(adapter, "readLimits")
      .mockResolvedValueOnce(reading(100, reset))
      .mockResolvedValue(reading(2, reset + 300));
    await cache.list();
    const live = new CodexLimits(clock, {
      clean: plainText,
      latestLimits: () => cache.latest("codex"),
      report(event) {
        if (event.type === "limits") cache.merge("codex", event.limits);
      },
    });
    clock.advance(55_000);
    if (delivery === "queued") {
      live.update({ rateLimits: { primary: { usedPercent: 100 } } });
      live.update({ rateLimits: { primary: { usedPercent: 100 } } });
    }
    clock.advance(5000);
    live.update({ rateLimits: { primary: { resetsAt: reset + 300 } } });
    expect(live.pendingReset()).toBeNull();
    clock.advance(5000);
    expect(cache.latest("codex")?.windows[0]?.percentUsed).toBeNull();
    expect((await cache.list(true)).agents[0]?.limits?.windows[0]?.percentUsed).toBe(2);
    expect(read).toHaveBeenCalledTimes(2);
    live.close();
    await cache.close();
  },
);

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { openCodeAdapter } from "./opencode.ts";
import { openCodeStandIn } from "./test-setups.ts";
import { TestClock } from "./test-sessions.ts";
import { PlanLimits } from "./usage/limits.ts";
import {
  connect,
  home,
  isRunning,
  refusal,
  start,
  stop,
  useSessionServers,
} from "./test-session-server.ts";

useSessionServers();
vi.setConfig({ testTimeout: 20_000 });

const reset = 1_800_000_000_123;
const meter = { percent: 50.56, resetsAt: reset, limited: false, future: true };
const budget = { id: "rule", scope: "combined", per: "set", limit: 20, spent: 6, resetsAt: reset };
const plan = {
  workspace: { id: "org_test", name: "Test" },
  go: { rolling: meter, weekly: { ...meter, percent: 110 }, monthly: { ...meter, resetsAt: null } },
  budgets: [budget],
};

function reply(data: unknown) {
  writeFileSync(join(home, "limits-reply"), JSON.stringify({ data, extra: 1 }));
}

function reads() {
  return readFileSync(join(home, "limit-reads"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { folder: string; pid: number; descendant?: number });
}

function cleaned() {
  for (const { pid, folder, descendant } of reads()) {
    if (descendant !== undefined) expect(isRunning(descendant)).toBe(false);
    expect(isRunning(pid)).toBe(false);
    expect(existsSync(folder)).toBe(false);
  }
}

function setup(scenario = "normal") {
  const clock = new TestClock();
  const adapter = openCodeAdapter({ locate: () => openCodeStandIn(scenario), clock });
  const env = { HOME: home, OPENCODE_CONFIG: "private", OPENCODE_PTY_HANDOFF: "private" };
  const cache = new PlanLimits({
    clock,
    adapters: [adapter],
    environment: async () => env,
    check: async () => ({ state: "ready", version: "2.5.1" }),
    log: () => {},
  });
  return { cache, clock, adapter, env };
}

test("only a cache request runs the private limits command and a reset stays unsupported", async () => {
  reply({ ...plan, budgets: [budget, { ...budget, spent: -1 }] });
  const server = await start("opencode", { WHALESHARK_TERMINAL_HOST: "detached", TMPDIR: home });
  const { client } = await connect();
  await client.call("agents.list", {});
  expect(await refusal(client.call("usage.spendReset", { agent: "opencode" }))).toMatchObject({
    code: "unsupported",
  });
  expect(existsSync(join(home, "limit-reads"))).toBe(false);
  const result = await client.call("usage.limits", {});
  expect(result.agents[0]).toMatchObject({
    agent: "opencode",
    state: "ok",
    spendReset: false,
    limits: {
      plan: "OpenCode Go",
      banked: null,
      windows: [
        {
          id: "go-rolling",
          label: "Five hours",
          scope: null,
          percentUsed: 50.6,
          lengthMs: 18000000,
          resetsAt: reset,
        },
        { id: "go-weekly", percentUsed: 100, lengthMs: 604800000 },
        { id: "go-monthly", lengthMs: null, resetsAt: null },
        {
          label: "Console budget",
          scope: "Shared",
          percentUsed: 30,
          lengthMs: null,
          resetsAt: reset,
        },
      ],
    },
  });
  expect(await client.call("usage.limits", {})).toEqual(result);
  expect(server.stderr()).toContain("Dropped 1 invalid or excess OpenCode plan windows");
  expect(reads()).toHaveLength(1);
  cleaned();
  await stop(server);
});

test("the reader drops invalid and duplicate windows, caps the rest and keeps stable per-model ids", async () => {
  const { cache, clock } = setup();
  const models = [
    { providerID: "example", modelID: "a", name: "A".repeat(110), spent: 10 },
    { providerID: "example", modelID: "b", name: "B" },
  ];
  reply({
    ...plan,
    go: { rolling: { ...meter, percent: -1 }, weekly: { ...meter, resetsAt: 0.5 } },
    budgets: [
      null,
      { ...budget, spent: -1 },
      { ...budget, limit: 0 },
      { ...budget, id: "" },
      { ...budget, per: "model", models: [] },
      { ...budget, per: "model", models: [null] },
      { ...budget, resetsAt: null, spent: undefined },
      { ...budget, per: "model", scope: "each", models },
      ...Array.from({ length: 20 }, (_, index) => ({ ...budget, id: String(index) })),
    ],
  });
  const first = (await cache.list()).agents[0].limits!.windows;
  expect(first).toHaveLength(16);
  expect(first[0]).toMatchObject({ percentUsed: 50, scope: "Personal" });
  expect(first[0].label).toHaveLength(100);
  expect(first[1]).toMatchObject({ percentUsed: null, label: "B" });
  expect(new Set(first.map((w) => w.id)).size).toBe(16);
  clock.advance(300001);
  reply({
    workspace: plan.workspace,
    budgets: [{ ...budget, per: "model", scope: "each", models: models.reverse() }, budget, budget],
  });
  const again = (await cache.list()).agents[0].limits!;
  expect(again.plan).toBeNull();
  expect(again.windows).toEqual([first[1], first[0], expect.objectContaining({ percentUsed: 30 })]);
  cleaned();
});

test("the reader itself returns at most sixteen windows before caching", async () => {
  const { adapter, env } = setup();
  reply({
    workspace: plan.workspace,
    budgets: Array.from({ length: 17 }, (_, i) => ({ ...budget, id: String(i) })),
  });
  const result = await adapter.readLimits!({ env, signal: new AbortController().signal });
  expect(result.windows).toHaveLength(16);
  cleaned();
});

test("the reader waits for the process group to disappear before removing the folder", async () => {
  const { adapter, env } = setup();
  reply(plan);
  const kill = process.kill.bind(process);
  const folders: boolean[] = [];
  const probe = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
    if (signal !== 0 || pid >= 0) return kill(pid, signal);
    const [read] = reads();
    if (pid !== -read.pid) return kill(pid, signal);
    folders.push(existsSync(read.folder));
    if (folders.length === 1) return true;
    throw Object.assign(new Error(), { code: "ESRCH" });
  });
  try {
    await adapter.readLimits!({ env, signal: new AbortController().signal });
    expect(folders).toEqual([true, true]);
    cleaned();
  } finally {
    probe.mockRestore();
  }
});

test("a failed refresh keeps the last good windows", async () => {
  const { clock, cache } = setup();
  reply(plan);
  const first = (await cache.list()).agents[0];
  expect(first.state).toBe("ok");
  clock.advance(30_001);
  reply(null);
  expect((await cache.list(true)).agents[0]).toMatchObject({
    state: "failed",
    limits: first.limits,
    readAt: first.readAt,
  });
  expect(reads()).toHaveLength(2);
  cleaned();
});

test.each(["exact", "stdout", "stderr", "fail", "bad", "empty", "no-plan", "malformed"])(
  "bounded safe result and cleanup for %s",
  async (scenario) => {
    const { adapter, env } = setup(scenario);
    reply(
      scenario === "empty"
        ? { workspace: plan.workspace, budgets: [] }
        : scenario === "no-plan"
          ? null
          : scenario === "malformed"
            ? { budgets: "private" }
            : plan,
    );
    const result = adapter.readLimits!({ env, signal: new AbortController().signal });
    if (scenario === "exact") await expect(result).resolves.toMatchObject({ plan: "OpenCode Go" });
    else await expect(result).rejects.toThrow("OpenCode could not read the plan limits.");
    cleaned();
  },
);

test("a descendant without inherited pipes ends before the read settles", async () => {
  reply(plan);
  const { adapter, env } = setup("orphan");
  await adapter.readLimits!({ env, signal: new AbortController().signal });
  expect(reads()[0].descendant).toBeGreaterThan(1);
  cleaned();
});

test("abort before launch and spawn failure give a safe diagnostic", async () => {
  const { adapter, env } = setup();
  await expect(adapter.readLimits!({ env, signal: AbortSignal.abort() })).rejects.toThrow(
    /^OpenCode /,
  );
  for (const program of [undefined, { command: join(home, "private"), args: [] }]) {
    const missing = openCodeAdapter({ locate: () => program });
    await expect(
      missing.readLimits!({ env, signal: new AbortController().signal }),
    ).rejects.toThrow(/^OpenCode (?!.*private)/);
  }
  expect(existsSync(join(home, "limit-reads"))).toBe(false);
});

test("the client deadline leaves the read running until the server deadline cancels it", async () => {
  const { cache, clock } = setup("hold");
  const result = cache.list();
  await expect.poll(() => existsSync(join(home, "limit-reads"))).toBe(true);
  clock.advance(10000);
  expect((await result).agents[0].state).toBe("waiting");
  expect(isRunning(reads()[0].pid)).toBe(true);
  expect(isRunning(reads()[0].descendant!)).toBe(true);
  clock.advance(20000);
  await cache.close();
  cleaned();
});

test("server shutdown waits for a hanging limits process and its folder", async () => {
  writeFileSync(join(home, "limits-hold"), "");
  const server = await start("opencode", { WHALESHARK_TERMINAL_HOST: "detached", TMPDIR: home });
  const { client } = await connect();
  const result = client.call("usage.limits", {}).catch(() => {});
  await expect.poll(() => existsSync(join(home, "limit-reads")), { timeout: 10000 }).toBe(true);
  expect(isRunning(reads()[0].pid)).toBe(true);
  expect(isRunning(reads()[0].descendant!)).toBe(true);
  await stop(server);
  await result;
  cleaned();
});

test("OpenCode accepts a valid plan with non-UTF-8 diagnostics", async () => {
  const { adapter, env } = setup("binary-stderr");
  reply(plan);
  expect(
    (await adapter.readLimits!({ env, signal: new AbortController().signal })).windows[0].id,
  ).toBe("go-rolling");
  cleaned();
});

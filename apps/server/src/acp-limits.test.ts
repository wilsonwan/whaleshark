import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { acpAdapter } from "./acp.ts";
import { antigravity } from "./antigravity.ts";
import { acpTest, usageHooks } from "./test-acp-hooks.ts";
import { acpStandIn, acpVersions } from "./test-setups.ts";
import { begin, standInSessions } from "./acp-server-support.ts";
import {
  connect,
  home,
  isRunning,
  refusal,
  stop,
  startSession,
  entityData,
  turn,
  useSessionServers,
} from "./test-session-server.ts";
import { PlanLimits } from "./usage/limits.ts";
import { TestClock } from "./test-sessions.ts";

useSessionServers();
vi.setConfig({ testTimeout: 30000 });
const agent = "acptest";
const window = { id: "a", label: "A", percentUsed: 99.55, extra: true };
const output = JSON.stringify({ plan: "Test", windows: [window] });
function reply(text: string | Buffer) {
  writeFileSync(join(home, "quota"), text);
}
function reads() {
  return join(home, "quota-reads");
}
function cleaned() {
  const lines = readFileSync(reads(), "utf8").trim().split("\n");
  for (const line of lines) {
    const { pid, folder } = JSON.parse(line) as { pid: number; folder: string };
    expect(isRunning(pid)).toBe(false);
    expect(existsSync(folder)).toBe(false);
  }
}
function adapter() {
  return acpAdapter(usageHooks, { versions: acpVersions, locate: () => acpStandIn() });
}
function read(signal = new AbortController().signal) {
  return adapter().readLimits!({ env: { HOME: home }, signal });
}

test("capabilities follow hooks independently even without an installation", async () => {
  for (const hooks of [
    antigravity,
    acpTest,
    { ...acpTest, limitStop: usageHooks.limitStop },
    { ...acpTest, readLimits: usageHooks.readLimits },
  ]) {
    const current = acpAdapter(hooks, { versions: acpVersions, locate: () => undefined });
    expect(current.capabilities).toMatchObject({
      limits: !!hooks.readLimits,
      limitStop: !!hooks.limitStop,
      spendReset: false,
    });
    expect(!!current.readLimits).toBe(!!hooks.readLimits);
    expect(current).not.toHaveProperty("spendReset");
    expect(hooks.reportsCost).toBeFalsy();
    if (current.readLimits)
      await expect(
        current.readLimits({ env: { HOME: home }, signal: new AbortController().signal }),
      ).rejects.toThrow("Could not read the plan limits.");
  }
  await begin("acp");
  const { client } = await connect();
  expect((await client.call("usage.limits", {})).agents).toContainEqual(
    expect.objectContaining({ agent: "antigravity", state: "missing" }),
  );
});

test("reads only on demand, drops invalid windows, uses a full window only for fallback", async () => {
  const reset = Date.now() + 3600000;
  const long = "🐳".repeat(101);
  const bad = [
    { percentUsed: -1 },
    { percentUsed: null },
    { id: "" },
    { id: "a".repeat(65) },
    { id: "🐳" },
    { lengthMs: 59999 },
    { lengthMs: 400 * 86400000 + 1 },
    { resetsAt: -1 },
    { resetsAt: Number.MAX_SAFE_INTEGER + 1 },
    { resetsAt: 0.5 },
  ];
  reply(
    JSON.stringify({
      plan: long,
      extra: "unknown",
      windows: [
        null,
        ...bad.map((fields, i) => ({ ...window, id: "invalid" + i, ...fields })),
        { ...window, label: long, scope: long, lengthMs: 60000, resetsAt: reset },
        window,
        {
          ...window,
          id: "b".repeat(64),
          lengthMs: 400 * 86400000,
          resetsAt: Number.MAX_SAFE_INTEGER,
          percentUsed: 180,
        },
        ...Array.from({ length: 15 }, (_, i) => ({ ...window, id: String(i), percentUsed: 0 })),
      ],
    }),
  );
  const server = await begin("acp-usage", { TMPDIR: home });
  const peer = await connect();
  const { client } = peer;
  expect((await client.call("agents.list", {})).agents[0]).toMatchObject({
    capabilities: { limits: true, limitStop: true, spendReset: false },
  });
  expect((await refusal(client.call("usage.spendReset", { agent }))).code).toBe("unsupported");
  expect(existsSync(reads())).toBe(false);
  const result = await client.call("usage.limits", {});
  const limits = result.agents[0].limits!;
  expect(limits.windows).toHaveLength(16);
  const short = "🐳".repeat(99) + "…";
  expect(limits.plan).toBe(short);
  expect(limits.banked).toBeNull();
  expect(limits.windows[0]).toEqual({
    id: "a",
    label: short,
    scope: short,
    percentUsed: 99.6,
    lengthMs: 60000,
    resetsAt: reset,
  });
  expect(limits.windows[1]).toMatchObject({
    id: "b".repeat(64),
    percentUsed: 100,
    resetsAt: Number.MAX_SAFE_INTEGER,
  });
  expect(limits.windows.at(-1)).toMatchObject({ id: "13", percentUsed: 0 });
  expect(server.stderr()).toContain("Dropped 1 malformed test plan windows");
  expect(server.stderr()).toContain("Dropped 12 invalid or excess ACP plan windows");
  expect(await client.call("usage.limits", {})).toEqual(result);
  expect(standInSessions()).toEqual([]);
  cleaned();
  const session = await startSession(peer, agent);
  await turn(peer, session, "limit-stop words");
  expect((await entityData(peer, "session", session)).limitWait).toBeNull();
  await turn(peer, session, "limit-stop none");
  expect((await entityData(peer, "session", session)).limitWait).toMatchObject({ resetsAt: reset });
});

test("readiness gates the command and a failed refresh retains the previous time and windows", async () => {
  const clock = new TestClock();
  let ready = false;
  const cache = new PlanLimits({
    clock,
    adapters: [adapter()],
    environment: async () => ({ HOME: home }),
    check: async () =>
      ready
        ? { state: "ready", version: "1.0.0" }
        : { state: "signed-out", message: "Signed out", version: "1.0.0" },
    log: () => {},
  });
  try {
    expect((await cache.list()).agents[0].state).toBe("failed");
    expect(existsSync(reads())).toBe(false);
    ready = true;
    clock.advance(300001);
    reply(output);
    const first = (await cache.list(true)).agents[0];
    expect(first.state).toBe("ok");
    clock.advance(30001);
    reply("private output");
    expect((await cache.list(true)).agents[0]).toMatchObject({
      state: "failed",
      limits: first.limits,
      readAt: first.readAt,
      message: "Could not read the plan limits.",
    });
    cleaned();
  } finally {
    await cache.close();
  }
});

test("bounds both streams, decodes strictly and hides failures", async () => {
  for (const value of [output.padEnd(256 * 1024), "stderr:" + "x".repeat(64 * 1024)]) {
    reply(value);
    expect((await read()).windows).toHaveLength(1);
  }
  for (const value of [
    output.padEnd(256 * 1024 + 1),
    output.padEnd(1024 * 1024),
    "stderr:" + "x".repeat(64 * 1024 + 1),
    Buffer.concat([Buffer.from("stderr:"), Buffer.of(255)]),
    Buffer.of(255),
    "fail",
    "private",
    JSON.stringify({ plan: null, windows: [null, {}] }),
  ]) {
    reply(value);
    await expect(read()).rejects.toThrow("Could not read the plan limits.");
  }
  cleaned();
});

test.each(["abort", "shutdown"])(
  "%s waits for the quota child and private folder",
  async (action) => {
    reply("hold");
    const controller = new AbortController();
    controller.abort();
    await expect(read(controller.signal)).rejects.toThrow();
    expect(existsSync(reads())).toBe(false);
    const active = new AbortController();
    const server = action === "shutdown" ? await begin("acp-usage", { TMPDIR: home }) : undefined;
    const pending = server
      ? (await connect()).client.call("usage.limits", {}).catch(() => {})
      : expect(read(active.signal)).rejects.toThrow("Could not read the plan limits.");
    await vi.waitFor(() => expect(existsSync(reads())).toBe(true), { timeout: 10000 });
    if (server) await stop(server);
    else active.abort();
    await pending;
    cleaned();
  },
);

test("a pre-aborted limits read never locates the program", async () => {
  const locate = vi.fn(() => acpStandIn());
  const current = acpAdapter(usageHooks, { versions: acpVersions, locate });
  await expect(
    current.readLimits!({ env: { HOME: home }, signal: AbortSignal.abort() }),
  ).rejects.toThrow();
  expect(locate).not.toHaveBeenCalled();
});

test("an abort before the hook returns discards a valid plan", async () => {
  const controller = new AbortController();
  const current = acpAdapter(
    {
      ...usageHooks,
      readLimits: async (run, signal) => {
        const plan = await usageHooks.readLimits!(run, signal);
        controller.abort();
        return plan;
      },
    },
    { versions: acpVersions, locate: () => acpStandIn() },
  );
  reply(output);
  await expect(
    current.readLimits!({ env: { HOME: home }, signal: controller.signal }),
  ).rejects.toThrow();
  expect(controller.signal.aborted).toBe(true);
  cleaned();
});

test("a non-zero quota exit rejects otherwise valid output", async () => {
  reply("fail:" + output);
  await expect(read()).rejects.toThrow("Could not read the plan limits.");
  cleaned();
});

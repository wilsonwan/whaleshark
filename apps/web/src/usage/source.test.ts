import { customReadings } from "./custom";
import { machineOf } from "./usage-memory";
import { banked } from "./usage";
import { customLimitsFeature, type AgentLimits, type LimitWindow } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { sampleAgents } from "../sessions/mock";
import { appFailures, failed, ok } from "../sessions";
import { connectedState, liveSource, result, sessionEntity } from "../test/server";

const window: LimitWindow = {
  id: "~".repeat(64),
  label: "🐋".repeat(100),
  scope: "s".repeat(100),
  percentUsed: 99.9,
  lengthMs: 400 * 86_400_000,
  resetsAt: null,
};
const entry: AgentLimits = {
  agent: "fake",
  state: "ok",
  readAt: 123,
  spendReset: true,
  message: "🐋".repeat(400),
  limits: { banked: 1000, plan: "p".repeat(100), windows: [window] },
};

test("per-machine wire calls preserve params, entries, method errors and transport failures", async () => {
  const { source, fake } = await liveSource();
  for (const params of [{}, { refresh: true }, { refresh: false }]) {
    const limits = source.usageLimits(params);
    expect(fake.requests[0]).toMatchObject({ method: "usage.limits", params });
    fake.reply(result({ agents: [entry] }));
    expect(await limits).toEqual(ok({ agents: [entry] }));
  }
  const params = { agent: entry.agent };
  const spend = source.spendReset(params);
  expect(fake.requests[0]).toMatchObject({
    method: "usage.spendReset",
    params,
    options: { timeoutMs: 120_000 },
  });
  fake.reply(result(entry));
  expect(await spend).toEqual(ok(entry));
  for (const run of [() => source.usageLimits({}), () => source.spendReset(params)]) {
    const refused = run();
    fake.reply({ outcome: "error", code: "unsupported", message: "From this machine" });
    expect(await refused).toEqual(failed("From this machine", "unsupported"));
    for (const reason of ["connection_lost", "timeout", "invalid", "not_connected"] as const) {
      const lost = run();
      fake.reply({ outcome: "failure", reason });
      expect(await lost).toEqual(failed(appFailures[reason]));
    }
  }
  expect(fake.waiting()).toEqual([]);
  source.close();
});

test("live directory changes carry waits and settings, including null and absent values", async () => {
  const limitWait = { resetsAt: 55, action: "continue" };
  const defaults = { defaultPermissionMode: "ask", defaultProjectTrust: "ask" } as const;
  const { source, fake } = await liveSource({
    entities: [
      sessionEntity("s", 1, { limitWait }),
      {
        kind: "settings",
        id: "machine",
        seq: 1,
        data: { ...defaults, continueAfterLimit: true, snoozeUntilLimit: false },
      },
    ],
  });
  expect(source.getState()?.sessions[0]?.limitWait).toEqual(limitWait);
  expect(source.getState()?.settings).toEqual({
    ...defaults,
    continueAfterLimit: true,
    snoozeUntilLimit: false,
  });
  for (const change of [{ continueAfterLimit: false }, { snoozeUntilLimit: true }]) {
    const write = source.updateSettings(change);
    expect(fake.requests[0]?.method).toBe("settings.update");
    expect(fake.requests[0]?.params).toEqual(change);
    fake.reply(result({}));
    expect(await write).toEqual(ok(undefined));
  }
  expect(source.getState()?.settings?.continueAfterLimit).toBe(true);
  fake.changed(1, "e1", 1, 2, [
    sessionEntity("s", 2, { limitWait: null }),
    { kind: "settings", id: "machine", seq: 2, data: defaults },
  ]);
  expect(source.getState()?.sessions[0]).not.toHaveProperty("limitWait");
  expect(source.getState()?.settings).toEqual(defaults);
  source.close();
});

test("a reset requires both offers, a current matching reading and a ready, limits-capable agent", () => {
  const ready = { ...sampleAgents[0]!, id: "fake" };
  expect(banked(ready, entry)).toBe(1000);
  for (const state of ["missing", "outdated", "signed-out", "unknown"] as const)
    expect(banked({ ...ready, state }, entry)).toBe(0);
  for (const key of ["limits", "spendReset"])
    expect(banked({ ...ready, capabilities: { ...ready.capabilities, [key]: false } }, entry)).toBe(
      0,
    );
  for (const state of ["failed", "missing", "waiting"] as const)
    expect(banked(ready, { ...entry, state })).toBe(0);
  for (const change of [
    { agent: "other" },
    { spendReset: false },
    { limits: null },
    { limits: { ...entry.limits!, banked: null } },
    { limits: { ...entry.limits!, banked: 0 } },
  ])
    expect(banked(ready, { ...entry, ...change })).toBe(0);
  expect(banked(ready)).toBe(0);
});

test("custom limits need support and show the server's validation error", async () => {
  const params = { address: "https://limits.example.org", key: "sample-secret" };
  const old = await liveSource();
  for (const result of await Promise.all([
    old.source.customLimits({}),
    old.source.limitSource(),
    old.source.setLimitSource(params),
    old.source.enableLimitSource(false),
    old.source.disconnectLimitSource(),
  ]))
    expect(result).toMatchObject({ ok: false, failure: { code: "unsupported" } });
  expect(old.fake.waiting()).toEqual([]);
  old.source.close();

  const { source, fake } = await liveSource({
    state: connectedState(1, "0.0.0", [customLimitsFeature]),
  });
  const save = source.setLimitSource(params);
  expect(fake.requests[0]).toMatchObject({ method: "usage.setLimitSource", params });
  const message = "Expected a JSON object containing accounts.";
  fake.reply({ outcome: "error", code: "failed", message });
  expect(await save).toEqual(failed(message, "failed"));
  const read = source.customLimits({ refresh: true });
  expect(fake.requests[0]).toMatchObject({
    method: "usage.customLimits",
    params: { refresh: true },
  });
  fake.reply(result({ source: null }));
  expect(await read).toEqual(ok({ source: null }));
  source.close();
});

test("only computers that support custom limits can be waiting for their first reading", async () => {
  const bay = await liveSource({ state: connectedState(1, "0", [customLimitsFeature], "bay") });
  const coast = await liveSource({ state: connectedState(1, "0", [], "coast") });
  const machines = [
    machineOf(bay.source, "bay", "Bay")!,
    machineOf(coast.source, "coast", "Coast")!,
  ];
  expect(customReadings(machines).pending).toEqual(new Set(["bay"]));
  bay.source.close();
  coast.source.close();
});

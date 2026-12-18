import { banked } from "./usage";
import type { AgentLimits, LimitWindow } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { readOutcome } from "../desktop/server";
import { createMockSource, sampleAgents } from "../sessions/mock";
import { appFailures, failed, ok } from "../sessions/project-actions";
import { agent, liveSource, result, sessionEntity } from "../test/server";
import { project, session, T0 } from "../test/sessions";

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

test("the checked bridge accepts the largest list and rejects out-of-range results", () => {
  const read = (agents: AgentLimits[]) => readOutcome("usage.limits", result({ agents })).outcome;
  const largest = {
    ...entry,
    limits: { ...entry.limits!, windows: Array<LimitWindow>(16).fill(window) },
  };
  expect(read(Array<AgentLimits>(64).fill(largest))).toBe("result");
  expect(read(Array<AgentLimits>(65).fill(entry))).toBe("failure");
  expect(read([{ ...entry, message: entry.message + "x" }])).toBe("failure");
  for (const change of [
    { banked: 1001 },
    { banked: -1 },
    { plan: "p".repeat(101) },
    { windows: Array<LimitWindow>(17).fill(window) },
  ]) {
    expect(read([{ ...entry, limits: { ...entry.limits!, ...change } }])).toBe("failure");
  }
  for (const change of [
    { id: "🐋" },
    { id: "" },
    { id: window.id + "x" },
    { label: window.label + "x" },
    { scope: window.scope + "x" },
    { lengthMs: 59_999 },
    { lengthMs: window.lengthMs! + 1 },
    { percentUsed: -0.1 },
    { percentUsed: 100.1 },
    { percentUsed: 25.01 },
  ]) {
    const bad = { ...entry, limits: { ...entry.limits!, windows: [{ ...window, ...change }] } };
    expect(read([bad])).toBe("failure");
    expect(readOutcome("usage.spendReset", result(bad))).toEqual({
      outcome: "failure",
      reason: "invalid",
    });
  }
  expect(
    read([
      {
        ...entry,
        limits: { ...entry.limits!, windows: [{ ...window, lengthMs: 60_000, percentUsed: 0 }] },
      },
    ]),
  ).toBe("result");
  const name = "🐋".repeat(1024);
  const names = (value: string) =>
    readOutcome("agents.list", result({ agents: [agent("fake", value)] })).outcome;
  expect(names(name)).toBe("result");
  expect(names(name + "x")).toBe("failure");
  expect(
    readOutcome("usage.spendReset", {
      outcome: "error",
      code: "unsupported",
      message: "🐋".repeat(2001),
    }),
  ).toEqual({ outcome: "error", code: "unsupported", message: "🐋".repeat(2000) });
});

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

test("the scripted spend consumes only its agent's bank on one source and stops at zero", async () => {
  const sample = { projects: [], sessions: [] };
  const a = createMockSource(sample);
  const b = createMockSource(sample);
  const first = await a.usageLimits({});
  const other = await b.usageLimits({});
  const params = { agent: "sample-ready" };
  for (const banked of [1, 0])
    expect(await a.spendReset(params)).toMatchObject({ ok: true, value: { limits: { banked } } });
  expect((await a.spendReset(params)).ok).toBe(false);
  expect((await a.spendReset({ agent: "sample-careful" })).ok).toBe(false);
  expect(await b.usageLimits({})).toEqual(other);
  const later = await a.usageLimits({});
  expect(
    first.ok && first.value.agents.find((row) => row.agent === params.agent)?.limits?.banked,
  ).toBe(2);
  const rest = (rows: AgentLimits[]) => rows.filter((row) => row.agent !== params.agent);
  expect(first.ok && rest(first.value.agents)).toEqual(later.ok && rest(later.value.agents));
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

const ready = sampleAgents[0]!;

test.each(["limits", "spendReset"])("the scripted agent cannot spend without %s", async (key) => {
  const source = createMockSource(
    { projects: [], sessions: [] },
    { agents: [{ ...ready, capabilities: { ...ready.capabilities, [key]: false } }] },
  );
  expect((await source.spendReset({ agent: ready.id })).ok).toBe(false);
});

test.each(["message", "compaction"])(
  "a sample %s turn clears the previous wait as it starts",
  async (kind) => {
    const source = createMockSource({
      projects: [project("p1")],
      sessions: [session("a", { state: "error", limitWait: { action: "continue", resetsAt: T0 } })],
    });
    const result =
      kind === "message" ? await source.send("a", "Continue", "start") : await source.compact("a");
    expect(result.ok).toBe(true);
    expect(source.getState()?.sessions[0]?.state).toBe("working");
    expect(source.getState()?.sessions[0]?.limitWait).toBeUndefined();
  },
);

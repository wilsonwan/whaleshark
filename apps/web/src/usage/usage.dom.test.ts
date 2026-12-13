import type { AgentLimits } from "@whaleshark/protocol";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { listAgents } from "../new-session/agents";
import { createMockSource, sampleAgents, sampleSettings } from "../sessions/mock";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { createAgentSource, deferred } from "../test/agents";
import { project, session, T0 } from "../test/sessions";
import { usageOf } from "./usage";

const agent = sampleAgents[0]!;
const entry: AgentLimits = {
  agent: agent.id,
  state: "ok",
  spendReset: true,
  readAt: T0,
  limits: { banked: 2, plan: null, windows: [] },
  message: null,
};
const readings = (...agents: AgentLimits[]) => ok({ agents });

beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function open(...agents: AgentLimits[]) {
  const source = createAgentSource({ sessions: [], agents: [agent] });
  const read = vi.spyOn(source, "usageLimits").mockResolvedValue(readings(entry, ...agents));
  const spend = vi
    .spyOn(source, "spendReset")
    .mockResolvedValue(ok({ ...entry, limits: { ...entry.limits!, banked: 1 } }));
  const usage = usageOf(source);
  usage.show(1);
  await vi.advanceTimersByTimeAsync(0);
  expect(usage.offer(agent)).toBe(entry);
  return { source, usage, read, spend };
}

test("an uncertain spend needs a forced reading newer than the old one and no earlier than dispatch", async () => {
  const { usage, read, spend } = await open();
  spend.mockResolvedValue(failed("Timeout"));
  for (const delay of [0, 100]) {
    vi.setSystemTime(T0 + delay);
    await usage.spend(agent, entry);
    const check = async (readAt: number | null, forced: boolean) => {
      read.mockResolvedValueOnce(readings({ ...entry, readAt }));
      await usage.read(forced);
      expect(usage.spends.get(agent.id)?.state).toBe("uncertain");
      expect(usage.offer(agent)).toBeUndefined();
    };
    await check(T0 + 200, false);
    await check(null, true);
    await check(T0, true);
    if (delay) await check(T0 + delay - 1, true);
    read.mockResolvedValueOnce(readings({ ...entry, readAt: T0 + Math.max(1, delay) }));
    await usage.read(true);
    expect(usage.offer(agent)?.limits?.banked).toBe(2);
    await usage.read();
  }
  expect(spend).toHaveBeenCalledTimes(2);
});

test.each([10_000, 300_000])(
  "settling a spend preserves the sibling read due at %i ms",
  async (interval) => {
    const { usage, read } = await open({
      ...entry,
      agent: "other",
      state: interval === 10_000 ? "waiting" : "ok",
    });
    await vi.advanceTimersByTimeAsync(interval - 1000);
    await usage.spend(agent, entry);
    await vi.advanceTimersByTimeAsync(999);
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(read.mock.calls).toEqual([[{}], [{}]]);
  },
);

test("a read started during a spend cannot replace its result", async () => {
  const { usage, read } = await open();
  const pending = deferred<ReturnType<typeof readings>>();
  read.mockReturnValueOnce(pending.promise);
  const sent = usage.spend(agent, entry);
  const refresh = usage.read(true);
  await sent;
  pending.resolve(readings(entry));
  await refresh;
  expect(usage.offer(agent)?.limits?.banked).toBe(1);
});

test("a late read failure keeps only the newer spend result current", async () => {
  const sibling = { ...agent, id: "other" };
  const { usage, read } = await open({ ...entry, agent: sibling.id });
  expect(usage.offer(sibling)).toBeDefined();
  const pending = deferred<Outcome<{ agents: AgentLimits[] }>>();
  read.mockReturnValueOnce(pending.promise);
  const refresh = usage.read(true);
  await usage.spend(agent, entry);
  pending.resolve(failed("Busy"));
  await refresh;
  expect(usage.failure?.message).toBe("Busy");
  expect(usage.offer(sibling)).toBeUndefined();
  expect(usage.offer(agent)?.limits?.banked).toBe(1);
});

test("a waiting spend result brings the next read forward", async () => {
  const { usage, read, spend } = await open();
  spend.mockResolvedValueOnce(ok({ ...entry, state: "waiting" }));
  await usage.spend(agent, entry);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(read.mock.calls).toEqual([[{}], [{}]]);
});

test("only the listed agent and the current offer can dispatch a spend", async () => {
  const { source, usage, read, spend } = await open();
  await usage.spend(agent, { ...entry });
  source.listAgents.mockResolvedValueOnce(ok([{ ...agent }]));
  listAgents(source, true);
  await vi.advanceTimersByTimeAsync(0);
  await usage.spend(agent, entry);
  expect(spend).not.toHaveBeenCalled();
  read.mockResolvedValueOnce(failed("Busy"));
  await usage.read(true);
  expect(usage.offer(agent)).toBeUndefined();
});

test.each(["agent", "connection"])(
  "a spend reply for a different %s cannot confirm success",
  async (change) => {
    const { source, usage, spend } = await open();
    if (change === "agent") spend.mockResolvedValueOnce(ok({ ...entry, agent: "other" }));
    const sent = usage.spend(agent, entry);
    if (change === "connection") source.reconnect();
    await sent;
    expect(usage.spends.get(agent.id)?.state).toBe("uncertain");
    expect(usage.entries.get(agent.id)).toBe(entry);
  },
);

test("dispatch rejects duplicate and unavailable setting writes", async () => {
  const source = createMockSource({
    projects: [],
    sessions: [],
    settings: { ...sampleSettings, snoozeUntilLimit: undefined },
  });
  const write = vi.spyOn(source, "updateSettings");
  const usage = usageOf(source);
  usage.show(0);
  await Promise.all([
    usage.write("continueAfterLimit", true),
    usage.write("continueAfterLimit", false),
    usage.write("snoozeUntilLimit", true),
  ]);
  expect(write.mock.calls).toEqual([[{ continueAfterLimit: true }]]);
});

test.each(["limits", "spendReset"])("the scripted agent cannot spend without %s", async (key) => {
  const source = createMockSource(
    { projects: [], sessions: [] },
    { agents: [{ ...agent, capabilities: { ...agent.capabilities, [key]: false } }] },
  );
  expect((await source.spendReset({ agent: agent.id })).ok).toBe(false);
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

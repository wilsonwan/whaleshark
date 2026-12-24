import {
  agentStates,
  maxAgentTextLength,
  maxAgents,
  type AgentCapabilities,
  type OfferedMode,
} from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import type { AgentAdapter, AgentCheck, CheckOptions } from "./adapter.ts";
import { AgentChecks, checkCacheMs, checkMs } from "./agent-checks.ts";
import { AgentModes } from "./agent-modes.ts";
import { fullAccessOnly, TestClock } from "./test-sessions.ts";

interface Pending {
  options: CheckOptions;
  resolve: (check: AgentCheck) => void;
  reject: (error: unknown) => void;
}

const noCapabilities = {
  models: false,
  compact: false,
  contextUsage: false,
  limits: false,
  limitStop: false,
  spendReset: false,
  subagents: false,
  stopSubagent: false,
  relayedServers: false,
  steer: false,
  images: false,
  files: false,
  audio: false,
  sideChat: false,
  commands: false,
};

function adapterWith(
  id: string,
  name = `Agent ${id}`,
  permissionModes: readonly OfferedMode[] = fullAccessOnly,
  capabilities: Partial<AgentCapabilities> = {},
) {
  const pending: Pending[] = [];
  const adapter: AgentAdapter = {
    id,
    name,
    permissionModes,
    capabilities: { ...noCapabilities, ...capabilities },
    listModels: async () => [],
    open: () => Promise.reject(new Error("The test opens no session")),
    check: (options) =>
      new Promise((resolve, reject) => {
        pending.push({ options, resolve, reject });
      }),
  };
  return { adapter, pending };
}

function setup(adapters: readonly AgentAdapter[]) {
  const clock = new TestClock();
  const logs: string[] = [];
  let environmentReads = 0;
  const modes = new AgentModes(adapters, (line) => logs.push(line));
  const checks = new AgentChecks({
    adapters,
    modes,
    environment: async () => {
      environmentReads++;
      return { PATH: "/usr/bin" };
    },
    cacheMs: checkCacheMs,
    clock,
    log: (line) => logs.push(line),
  });
  return { checks, clock, logs, modes, environmentReads: () => environmentReads };
}

const ready: AgentCheck = { state: "ready", version: "1.2.3" };

async function settled(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

test("two calls within 10 seconds run one check, and the result is the same", async () => {
  const { adapter, pending } = adapterWith("one");
  const { checks, clock } = setup([adapter]);
  const first = checks.get(adapter);
  await settled();
  pending[0]?.resolve(ready);
  expect(await first).toEqual(ready);
  clock.advance(checkMs - 1);
  expect(await checks.get(adapter)).toEqual(ready);
  expect(pending).toHaveLength(1);
});

test("a call after 10 seconds runs a new check", async () => {
  const { adapter, pending } = adapterWith("one");
  const { checks, clock } = setup([adapter]);
  const first = checks.get(adapter);
  await settled();
  pending[0]?.resolve(ready);
  await first;
  clock.advance(checkMs);
  const second = checks.get(adapter);
  await settled();
  expect(pending).toHaveLength(2);
  pending[1]?.resolve({ state: "signed-out", version: "1.2.3", message: "Sign in." });
  expect(await second).toMatchObject({ state: "signed-out" });
});

test("ten concurrent lists run one check per agent", async () => {
  const one = adapterWith("one");
  const two = adapterWith("two");
  const { checks } = setup([one.adapter, two.adapter]);
  const lists = Array.from({ length: 10 }, () => checks.list());
  await settled();
  expect(one.pending).toHaveLength(1);
  expect(two.pending).toHaveLength(1);
  one.pending[0]?.resolve(ready);
  two.pending[0]?.resolve({ state: "missing", version: null, message: "Install it." });
  for (const list of await Promise.all(lists)) {
    expect(list).toEqual([
      {
        id: "one",
        name: "Agent one",
        state: "ready",
        version: "1.2.3",
        message: null,
        canWriteTitles: false,
        tools: false,
        permissionModes: fullAccessOnly,
        capabilities: noCapabilities,
      },
      {
        id: "two",
        name: "Agent two",
        state: "missing",
        version: null,
        message: "Install it.",
        canWriteTitles: false,
        tools: false,
        permissionModes: fullAccessOnly,
        capabilities: noCapabilities,
      },
    ]);
  }
});

test("the checks of different agents run at once", async () => {
  const one = adapterWith("one");
  const two = adapterWith("two");
  const { checks } = setup([one.adapter, two.adapter]);
  void checks.get(one.adapter);
  void checks.get(two.adapter);
  await settled();
  expect(one.pending).toHaveLength(1);
  expect(two.pending).toHaveLength(1);
});

test("shutdown aborts pending checks and cancels their timers", async () => {
  const { adapter, pending } = adapterWith("one");
  const { clock, checks } = setup([adapter]);
  const checking = checks.get(adapter);
  await settled();
  checks.close();
  await checking;
  expect(pending[0]?.options.signal.aborted).toBe(true);
  expect(clock.pending).toBe(0);
});

test("a check that passes 10 seconds is unknown, its signal is aborted, and a late answer is ignored", async () => {
  const { adapter, pending } = adapterWith("one");
  const { checks, clock, logs } = setup([adapter]);
  const result = checks.get(adapter);
  await settled();
  const options = pending[0]?.options as CheckOptions;
  expect(options.signal.aborted).toBe(false);
  clock.advance(checkMs);
  expect(await result).toMatchObject({ state: "unknown", version: null });
  expect(options.signal.aborted).toBe(true);
  expect(logs).toEqual(["The check of the agent one did not finish within 10 seconds"]);
  pending[0]?.resolve(ready);
  expect(await checks.get(adapter)).toMatchObject({ state: "unknown" });
});

test("a check that throws is unknown, and one line is logged without the check's output", async () => {
  const { adapter, pending } = adapterWith("one");
  const { checks, logs } = setup([adapter]);
  const result = checks.get(adapter);
  await settled();
  pending[0]?.reject(new Error("it broke"));
  expect(await result).toMatchObject({ state: "unknown", version: null });
  expect(logs).toEqual(['The check of the agent one failed: "it broke"']);
});

test("a check that throws while starting is unknown", async () => {
  const adapter: AgentAdapter = {
    id: "one",
    name: "One",
    permissionModes: fullAccessOnly,
    capabilities: noCapabilities,
    listModels: async () => [],
    open: () => Promise.reject(new Error("no")),
    check: () => {
      throw new Error("at once");
    },
  };
  const { checks } = setup([adapter]);
  expect(await checks.get(adapter)).toMatchObject({ state: "unknown" });
});

test("a check is given the environment and an unaborted signal", async () => {
  const { adapter, pending } = adapterWith("one");
  const { checks, environmentReads } = setup([adapter]);
  void checks.get(adapter);
  await settled();
  expect(pending[0]?.options.env).toEqual({ PATH: "/usr/bin" });
  expect(environmentReads()).toBe(1);
});

test.each(agentStates.filter((state) => state !== "ready"))(
  "the state %s passes through with its version and message",
  async (state) => {
    const { adapter, pending } = adapterWith("one");
    const { checks } = setup([adapter]);
    const list = checks.list();
    await settled();
    pending[0]?.resolve({ state, version: "9.9.9", message: `Message for ${state}` });
    expect(await list).toEqual([
      {
        id: "one",
        name: "Agent one",
        state,
        version: "9.9.9",
        message: `Message for ${state}`,
        canWriteTitles: false,
        tools: false,
        permissionModes: fullAccessOnly,
        capabilities: noCapabilities,
      },
    ]);
  },
);

test("each agent's capabilities pass through", async () => {
  const steering = adapterWith("one", "Agent one", fullAccessOnly, { steer: true });
  const plain = adapterWith("two");
  const { checks } = setup([steering.adapter, plain.adapter]);
  const list = checks.list();
  await settled();
  steering.pending[0]?.resolve({ state: "ready", version: null });
  plain.pending[0]?.resolve({ state: "ready", version: null });
  expect((await list).map((agent) => agent.capabilities)).toEqual([
    { ...noCapabilities, steer: true },
    noCapabilities,
  ]);
});

test("a ready agent has no message", async () => {
  const { adapter, pending } = adapterWith("one");
  const { checks } = setup([adapter]);
  const list = checks.list();
  await settled();
  pending[0]?.resolve({ state: "ready", version: null });
  expect(await list).toEqual([
    {
      id: "one",
      name: "Agent one",
      state: "ready",
      version: null,
      message: null,
      canWriteTitles: false,
      tools: false,
      permissionModes: fullAccessOnly,
      capabilities: noCapabilities,
    },
  ]);
});

test("each agent lists the modes it offers in ladder order, and none it has refused", async () => {
  const some: readonly OfferedMode[] = [
    { mode: "ask", enforcedBy: "agent" },
    { mode: "auto", enforcedBy: "agent" },
  ];
  const { adapter, pending } = adapterWith("one", "One", some);
  const { checks, modes } = setup([adapter]);
  const first = checks.list();
  await settled();
  pending[0]?.resolve(ready);
  expect((await first)[0]?.permissionModes).toEqual(some);
  modes.narrow("one", "auto", "Not on this plan.");
  expect((await checks.list())[0]?.permissionModes).toEqual([{ mode: "ask", enforcedBy: "agent" }]);
});

test("texts are cut to 1,024 characters, counted in code points", async () => {
  const long = "🐋".repeat(maxAgentTextLength + 5);
  const { adapter, pending } = adapterWith("one", long);
  const { checks } = setup([adapter]);
  const list = checks.list();
  await settled();
  pending[0]?.resolve({ state: "unknown", version: long, message: long });
  const [agent] = await list;
  for (const text of [agent?.name, agent?.version, agent?.message]) {
    expect(Array.from(text as string)).toHaveLength(maxAgentTextLength);
    expect(text?.endsWith("…")).toBe(true);
  }
});

test("a text within the limit is kept whole", async () => {
  const exact = "x".repeat(maxAgentTextLength);
  const { adapter, pending } = adapterWith("one");
  const { checks } = setup([adapter]);
  const list = checks.list();
  await settled();
  pending[0]?.resolve({ state: "unknown", version: null, message: exact });
  expect((await list)[0]?.message).toBe(exact);
});

test("at most 64 agents are listed", async () => {
  const adapters = Array.from({ length: maxAgents + 3 }, (_, index) => adapterWith(`a${index}`));
  const { checks } = setup(adapters.map(({ adapter }) => adapter));
  const list = checks.list();
  await settled();
  expect(adapters.filter(({ pending }) => pending.length > 0)).toHaveLength(maxAgents);
  for (const { pending } of adapters) pending[0]?.resolve(ready);
  expect(await list).toHaveLength(maxAgents);
});

test("a check that finds the state unknown logs one line without its message", async () => {
  const { adapter, pending } = adapterWith("one");
  const { checks, logs } = setup([adapter]);
  const result = checks.get(adapter);
  await settled();
  pending[0]?.resolve({ state: "unknown", version: null, message: "unreadable status" });
  expect(await result).toEqual({ state: "unknown", version: null, message: "unreadable status" });
  expect(logs).toEqual([
    "The check of the agent one could not tell whether it can start a session",
  ]);
});

test("a check that finds another state logs nothing", async () => {
  const { adapter, pending } = adapterWith("one");
  const { checks, logs } = setup([adapter]);
  const result = checks.get(adapter);
  await settled();
  pending[0]?.resolve({ state: "signed-out", version: "1.2.3", message: "sign in" });
  await result;
  expect(logs).toEqual([]);
});

test("forget waits for a pending check and shares a fresh check with its own deadline", async () => {
  const { adapter, pending } = adapterWith("one");
  const { clock, checks } = setup([adapter]);
  const old = checks.get(adapter);
  await settled();
  clock.advance(9999);
  checks.forget("one");
  const fresh = checks.get(adapter);
  expect(checks.get(adapter)).toBe(fresh);
  await settled();
  expect(pending).toHaveLength(1);
  clock.advance(1);
  expect((await old).state).toBe("unknown");
  await settled();
  expect(pending).toHaveLength(2);
  clock.advance(9999);
  pending[1].resolve(ready);
  expect(await fresh).toEqual(ready);
  pending[0].resolve({ state: "missing", version: null, message: "old" });
  await settled();
  expect(await checks.get(adapter)).toEqual(ready);
  checks.forget("one");
  const again = checks.get(adapter);
  await settled();
  expect(pending).toHaveLength(3);
  clock.advance(10000);
  expect((await again).state).toBe("unknown");
});

const installed: AgentCheck = { ...ready, signInUnknown: true };
const unconfirmed: AgentCheck = { ...installed, message: "not confirmed" };
const withKey: AgentCheck = { ...ready, message: "with a key" };
const signedOut: AgentCheck = { state: "signed-out", version: "1.2.3", message: "sign in" };
const said: AgentCheck = {
  state: "signed-out",
  version: "1.2.3",
  message: "You are not signed in to Agent one.",
};

test.each<[string, AgentCheck, "signed-in" | "signed-out", AgentCheck]>([
  ["an unknown sign-in is ready after one that worked", installed, "signed-in", ready],
  ["an unknown sign-in is signed out after a turn said so", installed, "signed-out", said],
  ["what was unknown is not said after a turn that worked", unconfirmed, "signed-in", ready],
  ["an API key is still named after a turn that worked", withKey, "signed-in", withKey],
  ["a program that claims a sign-in stays usable after a turn", ready, "signed-out", installed],
  ["a program that says signed out is believed", signedOut, "signed-in", signedOut],
])("%s", async (_, found, seen, shown) => {
  const { adapter, pending } = adapterWith("one");
  const { checks } = setup([adapter]);
  const look = async () => {
    const result = checks.get(adapter);
    await settled();
    pending.at(-1)?.resolve(found);
    return result;
  };
  expect(await look()).toEqual(found);
  checks.saw("one", seen);
  expect(await look()).toEqual(shown);
  checks.forget("one");
  expect(await look()).toEqual(found);
});

test("a sign-out that the program reports ends what an earlier turn showed", async () => {
  const { adapter, pending } = adapterWith("one");
  const { checks, clock } = setup([adapter]);
  checks.saw("one", "signed-in");
  for (const [found, shown] of [
    [installed, ready],
    [signedOut, signedOut],
    [installed, installed],
  ]) {
    clock.advance(checkCacheMs);
    const result = checks.get(adapter);
    await settled();
    pending.at(-1)?.resolve(found);
    expect(await result).toEqual(shown);
  }
});

test("an agent is checked again after the clock was put back", async () => {
  const { adapter, pending } = adapterWith("one");
  const { checks, clock } = setup([adapter]);
  const first = checks.get(adapter);
  await settled();
  pending[0]!.resolve(signedOut);
  await first;
  clock.jump(-1);
  const second = checks.get(adapter);
  await settled();
  expect(pending).toHaveLength(2);
  pending[1]!.resolve(ready);
  expect(await second).toEqual(ready);
});

test("the list says that a sign-in is unknown, and only then", async () => {
  const one = adapterWith("one");
  const two = adapterWith("two");
  const { checks } = setup([one.adapter, two.adapter]);
  const list = checks.list();
  await settled();
  one.pending[0]?.resolve(installed);
  two.pending[0]?.resolve(ready);
  const agents = await list;
  expect(agents[0]).toMatchObject({ state: "ready", signInUnknown: true, message: null });
  expect(agents[1]).not.toHaveProperty("signInUnknown");
  expect(agents[1]!.message).toBeNull();
});

test("the list says what is known of a sign-in", async () => {
  const { adapter, pending } = adapterWith("one");
  const { checks } = setup([adapter]);
  const list = checks.list();
  await settled();
  pending[0]?.resolve(unconfirmed);
  expect((await list)[0]).toMatchObject({ signInUnknown: true, message: "not confirmed" });
});

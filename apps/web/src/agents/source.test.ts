import { expect, test, vi } from "vite-plus/test";
import { type SetupEvent, ok } from "../sessions";
import { createMockSource, sampleAgents } from "../sessions/mock";
import { connectedState, liveSource, result } from "../test/server";
import { sampleSetup } from "./mock";

test("the server source carries the offers, run UUIDs, refusals and only current events", async () => {
  const { source, fake } = await liveSource();
  const agent = sampleAgents[2]!;
  const list = source.listAgents();
  fake.replyTo("agents.list", result({ agents: [agent] }));
  expect(await list).toEqual(ok([agent]));
  expect(agent.setup).toEqual(sampleSetup);
  const events: SetupEvent[] = [];
  const leave = source.subscribeSetup((event) => events.push(event));
  const params = { agent: agent.id, action: "install" } as const;
  const start = source.setupStart(params);
  expect(fake.requests[0]).toMatchObject({ method: "agents.setupStart", params });
  const run = {
    ...params,
    id: crypto.randomUUID(),
    started: 0,
    state: "running",
    ended: null,
    exitCode: null,
    check: null,
  } as const;
  fake.replyTo("agents.setupStart", result({ run }));
  expect(await start).toEqual(ok(run));
  const output = { run: run.id, text: "line", replace: true } as const;
  for (const connection of [2, 1]) {
    fake.emit({ kind: "event", connection, name: "agents.setupChanged", data: { run } });
    fake.emit({ kind: "event", connection, name: "agents.setupOutput", data: output });
  }
  leave();
  fake.emit({ kind: "event", connection: 1, name: "agents.setupOutput", data: output });
  expect(events).toMatchObject([
    { name: "agents.setupChanged", data: { run } },
    { name: "agents.setupOutput", data: output },
  ]);
  const runs = source.setupRuns();
  fake.replyTo("agents.setupRuns", result({ runs: [run] }));
  expect(await runs).toEqual(ok([run]));
  const send = source.setupInput({ run: run.id, text: "one" });
  const stop = source.setupStop({ run: run.id });
  expect(fake.requests.map((r) => r.params)).toEqual([
    { run: run.id, text: "one" },
    { run: run.id },
  ]);
  fake.replyTo("agents.setupInput", result({}));
  fake.replyTo("agents.setupStop", {
    outcome: "error",
    code: "unsupported",
    message: "Server refusal",
  });
  expect(await send).toEqual(ok(undefined));
  expect(await stop).toEqual({
    ok: false,
    failure: { code: "unsupported", message: "Server refusal" },
  });
});

test("sample installation and sign-in stream output and update only their source", async () => {
  vi.useFakeTimers();
  try {
    const source = createMockSource({ sessions: [], projects: [] });
    const events: SetupEvent[] = [];
    source.subscribeSetup((event) => events.push(event));
    const agent = "sample-missing";
    const start = await source.setupStart({ agent, action: "install" });
    if (!start.ok) throw new Error("Install refused");
    expect(await source.setupRuns()).toMatchObject({
      value: [{ ...start.value, text: "Downloading…\nInstalling…\n" }],
    });
    vi.runAllTimers();
    const login = await source.setupStart({ agent, action: "signIn" });
    if (!login.ok) throw new Error("Sign-in refused");
    expect(events).toMatchObject([
      { data: { run: start.value } },
      { data: { run: start.value.id, text: expect.any(String) } },
      { data: { text: "Installed.\n" } },
      { data: { run: { state: "succeeded", check: "signed-out" } } },
      { data: { run: login.value } },
      { data: { link: "https://example.org/sign-in" } },
      { name: "agents.setupStep", data: { run: login.value.id } },
    ]);
    expect(await source.setupInput({ run: login.value.id, text: "sample" })).toEqual(ok(undefined));
    expect(events.at(-1)).toMatchObject({ data: { run: { state: "succeeded", check: "ready" } } });
    expect(await source.listAgents()).toMatchObject({
      value: expect.arrayContaining([expect.objectContaining({ id: agent, state: "ready" })]),
    });
    expect(sampleAgents.find((a) => a.id === agent)?.state).toBe("missing");
    const retry = await source.setupStart({ agent, action: "signIn" });
    if (!retry.ok) throw new Error("Sign-in refused");
    await source.setupStop({ run: retry.value.id });
    expect(events.at(-1)).toMatchObject({ data: { run: { state: "stopped" } } });
  } finally {
    vi.useRealTimers();
  }
});

test("the sample keeps the last eight results for ten minutes", async () => {
  vi.useFakeTimers();
  try {
    const source = createMockSource({ sessions: [], projects: [] });
    const ids = [];
    for (let i = 0; i < 9; i++) {
      const start = await source.setupStart({ agent: "sample-ready", action: "signIn" });
      if (!start.ok) throw new Error("Start refused");
      ids.push(start.value.id);
      await source.setupStop({ run: start.value.id });
    }
    vi.advanceTimersByTime(599999);
    const listed = await source.setupRuns();
    if (!listed.ok) throw new Error("Listing refused");
    expect(listed.value.map((run) => run.id)).toEqual(ids.slice(1).reverse());
    vi.advanceTimersByTime(1);
    expect(await source.setupRuns()).toEqual(ok([]));
  } finally {
    vi.useRealTimers();
  }
});

test.each([true, false])(
  "release requests and results follow the server announcement (%s)",
  async (supported) => {
    const { source, fake } = await liveSource({
      state: connectedState(1, "1", supported ? ["agent-update-checks"] : []),
    });
    const list = source.listAgents(true, true);
    expect(fake.requests[0]?.params).toEqual(supported ? { checkUpdates: true } : {});
    const release = { latestVersion: "2.10.0", checkedAt: 1000, newer: true };
    fake.replyTo("agents.list", result({ agents: [{ ...sampleAgents[0]!, release }] }));
    const reply = await list;
    expect(reply.ok && reply.value[0]?.release).toEqual(supported ? release : undefined);
  },
);

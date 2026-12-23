import { expect, test } from "vite-plus/test";
import type { SetupRun } from "@whaleshark/protocol";
import { connectedState, flush, liveSource, result } from "../test/server";
import { Setups } from "./runs";

function running(agent: string, action: SetupRun["action"] = "signIn"): SetupRun {
  return {
    id: crypto.randomUUID(),
    agent,
    action,
    state: "running",
    started: 0,
    ended: null,
    check: null,
    exitCode: null,
  };
}

async function follow(initial: (SetupRun & { text?: string })[] = []) {
  const { source, fake } = await liveSource();
  const store = new Setups(source, "local");
  const stop = store.subscribe(() => {});
  fake.replyTo("agents.setupRuns", result({ runs: initial }));
  await flush();
  function changed(run: SetupRun) {
    fake.emit({ kind: "event", name: "agents.setupChanged", connection: 1, data: { run } });
  }
  function output(run: SetupRun, text: string, replace?: true) {
    fake.emit({
      kind: "event",
      name: "agents.setupOutput",
      connection: 1,
      data: { run: run.id, text, replace },
    });
  }
  async function start(run: SetupRun) {
    const pending = store.start({ agent: run.agent, action: run.action });
    fake.replyTo("agents.setupStart", result({ run }));
    const reply = await pending;
    if (!reply?.ok) throw new Error("Start failed");
    return reply.value;
  }
  return { store, fake, stop, changed, output, start };
}

test("two runs keep independent bounded histories, including replacements and the largest write", async () => {
  const { start, output, store } = await follow();
  const a = await start(running("first", "install"));
  const b = await start(running("second"));
  output(a.summary, "one\n10");
  output(b.summary, "before");
  output(a.summary, "%");
  output(a.summary, "20%", true);
  expect(a.text).toBe("one\n20%");
  expect(b.text).toBe("before");
  const chunk = "😀".repeat(16384);
  output(b.summary, chunk + "x", true);
  expect(b.text).toBe("before");
  output(b.summary, chunk, true);
  expect(b.text).toBe(chunk);
  for (let i = 0; i < 3; i++) output(b.summary, chunk);
  expect(b.text).toBe(chunk.repeat(4));
  output(b.summary, "?");
  expect(b.text).toBe(chunk.repeat(4).slice(2) + "?");
  expect(a.text).toBe("one\n20%");
  store.close(b);
  expect(b.text).toBe("");
  output(b.summary, "ignored");
  expect(b.text).toBe("");
});

test("all devices share four slots, one per agent and one installer, released on end", async () => {
  const install = running("first", "install");
  const { store, fake, changed } = await follow([install, running("second"), running("third")]);
  expect(store.reason("first", "signIn")).toContain("already");
  expect(store.reason("second", "install")).toContain("already");
  expect(store.reason("fourth", "install")).toContain("other installation");
  expect(store.reason("fourth", "signIn")).toBeNull();
  changed(running("fourth"));
  expect(store.reason("fifth", "signIn")).toContain("Four");
  expect((await store.start({ agent: "fifth", action: "signIn" }))?.ok).toBe(false);
  expect(fake.waiting()).toEqual([]);
  changed({ ...install, state: "succeeded", ended: 1, check: "ready" });
  expect(store.reason("fifth", "install")).toBeNull();
  expect(fake.waiting()).toEqual(["agents.list"]);
});

test("a server that queues installs takes another one, which leaves the four slots free", async () => {
  const waiting = { ...running("second", "install"), waiting: true as const };
  const { store, changed } = await follow([
    running("first", "install"),
    running("a"),
    running("b"),
  ]);
  expect(store.reason("second", "install", true)).toBeNull();
  changed(waiting);
  expect(store.reason("second", "install", true)).toContain("already");
  expect(store.reason("third", "signIn")).toBeNull();
  changed(running("c"));
  expect(store.reason("third", "install", true)).toBeNull();
});

test("anyone may stop an install, but not a sign-in of another connection", async () => {
  const install = running("first", "install");
  const { store, fake, changed } = await follow([install]);
  changed(running("second"));
  const [first, second] = store.active();
  void store.control(second!);
  void store.control(first!, { text: "one" });
  expect(fake.waiting()).toEqual([]);
  void store.control(first!);
  expect(fake.requests[0]?.params).toEqual({ run: install.id });
  fake.setState(connectedState(2));
  expect(first!.stopping).toBe(false);
});

test.each([
  ["session_busy", []],
  ["setup_busy", ["agents.setupRuns"]],
  ["invalid_params", ["agents.list"]],
  ["unsupported", ["agents.list"]],
  ["agent_unavailable", ["agents.list"]],
  ["unknown_agent", ["agents.list"]],
] as const)(
  "a %s refusal refreshes only the affected data, without retrying",
  async (code, requests) => {
    const { fake, store } = await follow();
    const pending = store.start({ agent: "future", action: "install" });
    fake.replyTo("agents.setupStart", { outcome: "error", code, message: "Agent refusal" });
    expect(await pending).toEqual({ ok: false, failure: { code, message: "Agent refusal" } });
    expect(fake.waiting()).toEqual(requests);
    if (code === "setup_busy") {
      fake.replyTo("agents.setupRuns", result({ runs: [running("other", "install")] }));
      await flush();
      expect(store.reason("future", "install")).toContain("other installation");
      expect(fake.waiting()).toEqual([]);
    }
  },
);

test.each(["not_found", "not_allowed"])(
  "%s takes away control even with a pending line",
  async (code) => {
    const { fake, store, start } = await follow();
    const run = await start(running("agent"));
    const pending = store.control(run, { text: "one" });
    await store.control(run, { text: "another" });
    expect(fake.waiting()).toEqual(["agents.setupInput"]);
    fake.replyTo("agents.setupInput", { outcome: "error", code, message: "No control" });
    await pending;
    expect(run.error).toBe("No control");
    await store.control(run);
    await store.control(run, { text: "again" });
    expect(fake.waiting()).toEqual(["agents.setupRuns"]);
  },
);

test("reconnect never replays a pending write or restores control from a late reply", async () => {
  const { fake, store, start } = await follow();
  const install = await start(running("first", "install"));
  const input = store.control(install, { text: "one" });
  const stop = store.control(install);
  const pending = store.start({ agent: "second", action: "signIn" });
  fake.setState(connectedState(2));
  fake.replyTo("agents.setupRuns", result({ runs: [install.summary] }, 2));
  fake.replyTo("agents.setupInput", result({}));
  fake.replyTo("agents.setupStop", { outcome: "error", code: "setup_busy", message: "stale" });
  fake.replyTo("agents.setupStart", result({ run: running("second") }));
  expect(await pending).toBeNull();
  await Promise.all([input, stop]);
  expect(install.owned).toBe(false);
  expect(install.error).toBeUndefined();
  expect(store.active()).toEqual([install]);
  expect(fake.waiting().filter((method) => method.startsWith("agents.setup"))).toEqual([]);
});

test("an end during a snapshot cannot be undone by its older running summary", async () => {
  const run = running("first", "install");
  const { store, fake, changed } = await follow([run]);
  store.refresh();
  changed({ ...run, state: "failed", ended: 7, check: "unknown" });
  fake.replyTo("agents.setupRuns", result({ runs: [run] }));
  await flush();
  expect(store.active()).toEqual([]);
  expect(store.reason("first", "install")).toBeNull();
});

test("a refresh replaces shared history, applies pending writes once and leaves later repeated lines intact", async () => {
  const run = running("first", "install");
  const { store, fake, output, stop } = await follow([run]);
  output(run, "one\n");
  store.refresh();
  output(run, "10");
  fake.replyTo("agents.setupRuns", result({ runs: [{ ...run, text: "one\n10" }] }));
  await flush();
  expect(store.active()[0]?.text).toBe("one\n10");
  store.refresh();
  fake.replyTo("agents.setupRuns", result({ runs: [{ ...run, text: "prefix\n10" }] }));
  output(run, "%");
  output(run, "20%", true);
  output(run, "\n");
  output(run, "working");
  output(run, "next", true);
  await flush();
  expect(store.active()[0]?.text).toBe("prefix\n20%\nnext");
  output(run, "next");
  expect(store.active()[0]?.text).toBe("prefix\n20%\nnextnext");
  stop();
  output(run, "ignored");
  expect(store.active()[0]?.text).toBe("prefix\n20%\nnextnext");
});

test("the first install snapshot already includes earlier output and later writes are appended", async () => {
  const run = running("first", "install");
  const { store, fake, output } = await follow();
  store.refresh();
  output(run, "early");
  fake.replyTo("agents.setupRuns", result({ runs: [{ ...run, text: "before early" }] }));
  await flush();
  expect(store.active()[0]?.text).toBe("before early");
  output(run, " and more");
  expect(store.active()[0]?.text).toBe("before early and more");
});

test("an already ended Start result requests a fresh agent check", async () => {
  const { start, fake, store } = await follow();
  const run = await start({ ...running("first"), state: "failed", check: "unknown", ended: 1 });
  expect(run.summary.state).toBe("failed");
  expect(store.active()).toEqual([]);
  expect(fake.waiting()).toEqual(["agents.list"]);
});

test("a repeated write following an unchanged snapshot is still output", async () => {
  const run = running("first", "install");
  const { store, fake, output } = await follow([{ ...run, text: "line\n" }]);
  store.refresh();
  fake.replyTo("agents.setupRuns", result({ runs: [{ ...run, text: "line\n" }] }));
  output(run, "line\n");
  await flush();
  expect(store.active()[0]?.text).toBe("line\nline\n");
});

test("a reconnect can repeat the last line immediately after the history arrives", async () => {
  const run = running("installer", "install");
  const { store, fake } = await follow([{ ...run, text: "step\n" }]);
  fake.setState(connectedState(2));
  fake.replyTo("agents.setupRuns", result({ runs: [{ ...run, text: "step\nstep\n" }] }, 2));
  fake.emit({
    kind: "event",
    connection: 2,
    name: "agents.setupOutput",
    data: { run: run.id, text: "step\n" },
  });
  await flush();
  expect(store.active()[0]?.text).toBe("step\nstep\nstep\n");
});

test("only writes after the reply extend its history", async () => {
  const run = running("installer", "install");
  const { store, fake, output } = await follow([{ ...run, text: "A" }]);
  store.refresh();
  output(run, "B");
  fake.replyTo("agents.setupRuns", result({ runs: [{ ...run, text: "AB" }] }));
  output(run, "C");
  await flush();
  expect(store.active()[0]?.text).toBe("ABC");
});

test("a reconnect restores the offline part even if the install ends in the same turn", async () => {
  const { store, fake, start, output } = await follow();
  const run = await start(running("installer", "install"));
  output(run.summary, "before ");
  fake.setState(connectedState(2));
  fake.replyTo(
    "agents.setupRuns",
    result({ runs: [{ ...run.summary, text: "before offline " }] }, 2),
  );
  fake.emit({
    kind: "event",
    connection: 2,
    name: "agents.setupOutput",
    data: { run: run.summary.id, text: "after" },
  });
  fake.emit({
    kind: "event",
    connection: 2,
    name: "agents.setupChanged",
    data: { run: { ...run.summary, state: "succeeded", check: "ready", ended: 7 } },
  });
  await flush();
  expect(run.summary.state).toBe("succeeded");
  expect(run.text).toBe("before offline after");
  expect(store.active()).toEqual([]);
});

test("a snapshot sent during Start cannot take away the newly acquired control", async () => {
  const { store, fake, start } = await follow();
  const pending = start(running("agent"));
  store.refresh();
  const run = await pending;
  fake.replyTo("agents.setupRuns", result({ runs: [] }));
  await flush();
  expect(store.active()).toEqual([run]);
  expect(run.owned).toBe(true);
});

test("an ended snapshot beats a pending Start reply", async () => {
  const { store, fake } = await follow();
  const run = running("agent");
  const start = store.start({ agent: run.agent, action: run.action });
  store.refresh();
  const end = { ...run, state: "stopped", check: "signed-out", ended: 5 };
  fake.replyTo("agents.setupRuns", result({ runs: [end] }));
  await flush();
  fake.replyTo("agents.setupStart", result({ run }));
  expect(await start).toMatchObject({ ok: true, value: { summary: end } });
  expect(fake.waiting()).toEqual(["agents.list"]);
  expect(store.active()).toEqual([]);
});

test("pending starts and stops cannot queue and a disconnected store refuses Start", async () => {
  const { store, fake, start } = await follow();
  const run = running("first");
  const started = start(run);
  const duplicate = store.start({ agent: "second", action: "signIn" });
  expect(fake.waiting()).toEqual([]);
  expect((await duplicate)?.ok).toBe(false);
  const item = await started;
  const stop = store.control(item);
  void store.control(item);
  expect(fake.waiting()).toEqual(["agents.setupStop"]);
  fake.replyTo("agents.setupStop", result({}));
  await stop;
  void store.control(item);
  fake.setState({ state: "connecting", socket: "", machine: "local" });
  const offline = store.start({ agent: "another", action: "install" });
  expect(fake.waiting()).toEqual([]);
  expect(await offline).toMatchObject({
    ok: false,
    failure: { message: "Connect first." },
  });
});

test("a pending read cannot hide a sign-in interrupted before Start replies", async () => {
  const { store, fake, changed, output } = await follow();
  const run = running("agent");
  const start = store.start({ agent: run.agent, action: run.action });
  store.refresh();
  changed(run);
  output(run, "private");
  fake.setState(connectedState(2));
  expect(await start).toMatchObject({
    ok: true,
    value: { interrupted: true, owned: false, text: "", summary: run },
  });
});

import { definition } from "./definition";
import { expect, test, vi } from "vite-plus/test";
import { connectedState, liveSource, restart } from "../test/server";
import { mockMcp, sampleDirectory } from "./mock";
import {
  outcome,
  signIn,
  stale,
  uncertain,
  unsupported,
  type Change,
  type Action,
  type Bridge,
} from "./source";
import { failed, ok } from "../sessions";

test.each([true, false])(
  "startup support (%s) controls the command and its concurrent-edit guard",
  async (supported) => {
    const directory = sampleDirectory();
    const { source, fake } = await liveSource({
      entities: [{ kind: "mcp", id: "machine", seq: 1, data: directory }],
    });
    const features = supported ? ["mcp-edits", "mcp-command-startup"] : ["mcp-edits"];
    fake.setState(connectedState(1, "0.0.0", features));
    const target = { connection: source.getConnection(), directory: source.getState()!.mcp! };
    const { transport } = definition(directory.servers[0]!);
    if (transport.kind !== "command") throw Error();
    const next = { ...transport, command: "follow", startWithSession: true };
    const sent = source.changeMcp!(target, {
      method: "mcp.update",
      params: { id: "docs", transport: next },
    });
    expect(fake.requests.at(-1)?.params).toStrictEqual({
      id: "docs",
      transport: supported ? next : { ...transport, command: "follow" },
      ifUnchanged: { transport: supported ? { ...transport, startWithSession: false } : transport },
    });
    fake.replyTo("mcp.update", { outcome: "error", code: "changed", message: "Changed." });
    expect((await sent).ok).toBe(false);
    source.close();
  },
);

test.each([true, false])(
  "a rename guards only the name with mcp-edits support (%s)",
  async (checked) => {
    const directory = sampleDirectory();
    const { source, fake } = await liveSource({
      entities: [{ kind: "mcp", id: "machine", seq: 1, data: directory }],
    });
    fake.setState(connectedState(1, "0.0.0", checked ? ["mcp-edits"] : []));
    const target = { connection: source.getConnection(), directory: source.getState()!.mcp! };
    const params = { id: "docs", name: "papers" };
    const sent = source.changeMcp!(target, { method: "mcp.update", params });
    expect(fake.requests.at(-1)?.params).toEqual(
      checked ? { ...params, ifUnchanged: { name: "docs" } } : params,
    );
    fake.replyTo("mcp.update", {
      outcome: "error",
      code: "changed",
      message: "Changed elsewhere.",
    });
    expect((await sent).ok).toBe(false);
    source.close();
  },
);

test("sync distinguishes missing, empty, populated and reset, and writes only to the reviewed connection", async () => {
  const { source, fake } = await liveSource();
  expect(source.getState()?.mcp).toBeUndefined();
  const changed = vi.fn();
  source.subscribe(changed);
  const empty = { servers: [], switches: [] };
  fake.changed(1, "e1", 1, 2, [{ kind: "mcp", id: "machine", seq: 2, data: empty }]);
  expect(changed).toHaveBeenCalledWith(expect.objectContaining({ mcp: empty }));
  const directory = sampleDirectory();
  fake.changed(1, "e1", 2, 3, [{ kind: "mcp", id: "machine", seq: 3, data: directory }]);
  expect(source.getState()?.mcp).toEqual(directory);
  expect(fake.waiting().filter((m) => m.startsWith("mcp."))).toEqual([]);
  const target = { connection: source.getConnection(), directory };
  const remove = { method: "mcp.remove", params: { id: "docs" } } as const;
  expect(await source.changeMcp!({ ...target, directory: empty }, remove)).toEqual(failed(stale));
  const sent = source.changeMcp!(target, remove);
  expect(fake.requests.at(-1)).toMatchObject({ ...remove, options: { connection: 1 } });
  fake.replyTo("mcp.remove", { outcome: "failure", reason: "timeout" });
  expect(await sent).toEqual(failed(uncertain, "uncertain"));
  await restart(fake);
  expect(source.getState()?.mcp).toBeUndefined();
  expect(changed).toHaveBeenCalledWith(expect.objectContaining({ mcp: null }));
  expect(await source.changeMcp!(target, remove)).toEqual(failed(stale));
  expect(fake.waiting()).not.toContain("mcp.remove");
  source.close();
});

test("credential errors discard code and message, other messages stop at 2000 code points", () => {
  const echo = { outcome: "error", code: "untrusted", message: "🐋".repeat(2001) } as const;
  expect(JSON.stringify(outcome("mcp.setSecret", echo))).not.toMatch(/untrusted|🐋/u);
  expect(outcome("mcp.setSecret", { ...echo, code: "unknown_method" })).toEqual(
    failed(unsupported, "unknown_method"),
  );
  expect(outcome("mcp.update", echo)).toEqual(failed("🐋".repeat(2000)));
});

test.each([
  "signed_in",
  "cancelled",
  "timed_out",
  "authentication_failed",
  "issuer_missing",
  "untrusted",
  "limit_reached",
])("native sign-in filters progress and result %s", async (result) => {
  const off = vi.fn(),
    cancel = vi.fn(),
    progress = vi.fn();
  let send: (value: unknown) => void = () => {};
  const api: Bridge = {
    start: vi.fn(async () => result),
    cancel,
    onProgress(listener) {
      send = listener;
      return off;
    },
  };
  const controller = new AbortController();
  const reply = signIn(api, "local", {
    method: "signIn",
    server: "tasks",
    signal: controller.signal,
    progress,
  });
  expect(api.start).toHaveBeenCalledExactlyOnceWith("local", "tasks");
  for (const [machine, server, stage] of [
    ["local", "other", "waiting"],
    ["000000000001", "tasks", "waiting"],
    ["local", "tasks", "untrusted"],
    ["local", "tasks", "waiting"],
  ])
    send({ machine, server, stage });
  expect(progress).toHaveBeenCalledExactlyOnceWith("waiting");
  if (result === "cancelled") controller.abort();
  const value = await reply;
  expect(value.ok).toBe(result === "signed_in");
  expect(JSON.stringify(value)).not.toContain("untrusted");
  if (result === "signed_in") expect(value).toEqual(ok(undefined));
  if (result === "timed_out") expect(JSON.stringify(value)).toContain("expired");
  expect(off).toHaveBeenCalledOnce();
  controller.abort();
  expect(cancel).toHaveBeenCalledTimes(result === "cancelled" ? 1 : 0);
});

test("method refusals suggest a remedy without changing the directory", () => {
  for (const [code, remedy] of [
    ["conflict", "different server name"],
    ["not_found", "Reload"],
    ["limit_reached", "Default"],
    ["invalid_params", "64 KiB"],
  ] as const) {
    const response = outcome("mcp.update", {
      outcome: "error",
      code,
      message: "Reduce to 64 KiB.",
    });
    expect(!response.ok && response.failure.message).toContain(remedy);
  }
});

test("mock enforces server and switch limits and still allows resetting at capacity", async () => {
  let directory = sampleDirectory();
  const send = mockMcp(
    () => directory,
    (next) => {
      directory = next;
    },
  );
  const change = (action: Change) => send({ connection: { source: "sample" }, directory }, action);
  const add = (name: string) =>
    change({ method: "mcp.add", params: { ...definition(directory.servers[0]!), name } });
  directory.servers = Array.from({ length: 49 }, (_, i) => ({
    ...directory.servers[0]!,
    id: "s" + i,
    name: "server" + i,
  }));
  expect((await add("last")).ok).toBe(true);
  expect((await add("overflow")).ok).toBe(false);
  expect(directory.servers.length).toBe(50);
  directory.switches = Array.from({ length: 999 }, (_, i) => ({
    server: "s0",
    scope: "project",
    id: "p" + i,
    on: true,
  }));
  const set = (id: string, on: boolean | null) =>
    change({ method: "mcp.setSwitch", params: { server: "s0", scope: "project", id, on } });
  expect((await set("a".repeat(64), true)).ok).toBe(true);
  expect((await set("extra", false)).ok).toBe(false);
  expect((await set("p0", false)).ok).toBe(true);
  expect((await set("p0", null)).ok).toBe(true);
  expect((await set("a".repeat(65), true)).ok).toBe(false);
  expect((await set("", true)).ok).toBe(false);
  expect((await set("a", true)).ok).toBe(true);
  expect(directory.switches.length).toBe(1000);
});

test("sample sign-in keeps missing secrets first and the sample retains only set flags", async () => {
  vi.useFakeTimers();
  try {
    let directory = sampleDirectory();
    const send = mockMcp(
      () => directory,
      (next) => {
        directory = next;
      },
    );
    const change = (action: Action) =>
      send({ connection: { source: "sample" }, directory }, action);
    const status = () => directory.servers[1]!.status;
    await change({
      method: "mcp.update",
      params: {
        id: "tasks",
        transport: {
          kind: "http",
          url: "https://localhost/",
          auth: "oauth",
          secretHeaders: ["X-Key"],
          headers: {},
        },
      },
    });
    expect(status()).toBe("needs-secret");
    const login = change({
      method: "signIn",
      server: "tasks",
      signal: new AbortController().signal,
      progress: vi.fn(),
    });
    await vi.runAllTimersAsync();
    expect((await login).ok).toBe(true);
    expect(status()).toBe("needs-secret");
    await change({
      method: "mcp.setSecret",
      params: { id: "tasks", kind: "header", name: "X-Key", value: "secret-fixture" },
    });
    expect(status()).toBe("ok");
    expect(JSON.stringify(directory)).not.toContain("secret-fixture");
    await change({ method: "mcp.signOut", params: { server: "tasks" } });
    expect(status()).toBe("needs-sign-in");
  } finally {
    vi.useRealTimers();
  }
});

test("a missing credential target gives fixed reload guidance without echoing the reply", () => {
  const reply = outcome("mcp.setSecret", {
    outcome: "error",
    code: "not_found",
    message: "echo-from-fixture",
  });
  expect(reply.ok).toBe(false);
  if (!reply.ok) {
    expect(reply.failure.message).toMatch(/server.*no longer.*connection.*reload/i);
    expect(reply.failure.message).not.toContain("echo-from-fixture");
  }
});
test("capacity errors distinguish servers from switch overrides", () => {
  const refusal = { outcome: "error", code: "limit_reached", message: "full" } as const;
  expect(outcome("mcp.add", refusal)).toMatchObject({
    failure: { message: expect.stringMatching(/50 servers.*remove/i) },
  });
  expect(outcome("mcp.setSwitch", refusal)).toMatchObject({
    failure: { message: expect.stringMatching(/1,000.*default/i) },
  });
});

test("sample import expires after ten minutes, starts off without overrides and refuses conflicts", async () => {
  const { createMockSource } = await import("../sessions/mock");
  const source = createMockSource({ projects: [], sessions: [] });
  const target = () => ({ connection: source.getConnection(), directory: source.getState()!.mcp! });
  async function scan() {
    const result = await source.scanMcp!(target());
    const row = result.ok && result.value.found[0];
    if (!row || !("id" in row)) throw Error();
    return [row.id];
  }
  vi.useFakeTimers();
  try {
    const expired = await scan();
    vi.advanceTimersByTime(600000);
    expect(await source.importMcp!(target(), expired)).toEqual(
      ok({ servers: [{ id: expired[0], error: "not_found" }] }),
    );
    const found = await scan();
    expect(await source.importMcp!(target(), found)).toMatchObject({
      value: { servers: [{ server: { enabled: false, status: "needs-secret" } }] },
    });
    expect(target().directory.switches).toEqual([]);
    expect(await source.importMcp!(target(), found)).toEqual(
      ok({ servers: [{ id: found[0], error: "conflict" }] }),
    );
  } finally {
    vi.useRealTimers();
  }
});

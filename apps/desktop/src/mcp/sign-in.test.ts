import { encodeMessage, methods as protocol } from "@whaleshark/protocol";
import { randomBytes } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { readdirSync, readFileSync } from "node:fs";
import { get } from "node:http";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { FakeSocket } from "../fake-socket";
import { installMcpSignInBridge, installServerBridge, type ServerIpc } from "../server-bridge";
import { mcpSignInChannels as channels, serverChannels } from "../server-channels";
import { connectionNumbers, ServerConnection } from "../server-connection";
import { MachineRegistry } from "../ssh/machines";
import { MachineStore } from "../ssh/store";
import { entry, temporaryFolder } from "../ssh/test-support";
import * as receiver from "./receiver";
import type { Browser } from "./sign-in";

const remote = entry.id;
const issuer = "https://identity.example";
const tokenEndpoint = issuer + "/token";
const secret = () => randomBytes(32).toString("base64url");
type Handler = (event: unknown, ...args: unknown[]) => unknown;
let folder: Awaited<ReturnType<typeof temporaryFolder>>;
let cleanup: () => void;
beforeEach(async () => {
  folder = await temporaryFolder();
  vi.stubEnv("HOME", folder.path);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
});
afterEach(async () => {
  cleanup();
  await vi.advanceTimersByTimeAsync(0);
  const timers = vi.getTimerCount();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await folder.remove();
  expect(timers).toBe(0);
});

async function setup(empty = false) {
  const log: string[] = [];
  const secrets: string[] = [issuer];
  const messages: unknown[] = [];
  const handlers = new Map<string, Handler>();
  const ipc: ServerIpc = {
    on: (name, handler) => handlers.set(name, handler as Handler),
    handle: (name, handler) => handlers.set(name, handler as Handler),
  };
  const contents = Object.assign(new EventEmitter(), {
    mainFrame: {},
    isDestroyed: vi.fn(() => false),
    send: (channel: string, value: unknown) => messages.push([channel, value]),
  });
  const window = Object.assign(new EventEmitter(), {
    webContents: contents,
    isDestroyed: vi.fn(() => false),
  });
  const own = { sender: contents, senderFrame: contents.mainFrame };
  const sockets = new Map<string, FakeSocket>();
  const events = new EventEmitter();
  const nextConnection = connectionNumbers();
  const link = (machine: string) =>
    new ServerConnection({
      socket: join(folder.path, machine),
      machine,
      nextConnection,
      app: { name: "test", version: "1" },
      log: (line) => log.push(line),
      openCarrier: (callbacks) => {
        const socket = new FakeSocket(callbacks);
        sockets.set(machine, socket);
        return {
          unsentBytes: () => 0,
          close: () => {
            socket.closed = true;
          },
          write: (bytes) => {
            socket.write(bytes);
            events.emit("write");
          },
        };
      },
    });
  const store = new MachineStore(folder.path);
  store.write({ machines: empty ? [] : [entry] });
  const registry = new MachineRegistry({
    local: empty ? undefined : link("local"),
    store,
    connect: ({ id }) => link(id),
    gate: { refresh: async () => ({ ok: true }) },
    describe: async () => ({ hostname: "test", user: "test", port: 22 }),
  });
  const links = registry.server;
  const machines = registry.machines;
  const browser = {
    confirm: vi.fn<Browser["confirm"]>(async () => true),
    open: vi.fn<Browser["open"]>(async () => {}),
  };
  installServerBridge(ipc, window, links);
  const shutdown = installMcpSignInBridge(ipc, window, machines, links, browser);
  cleanup = () => {
    shutdown();
    registry.close();
    const files = readdirSync(folder.path).map((file) =>
      readFileSync(join(folder.path, file), "utf8"),
    );
    const output = JSON.stringify([log, messages, files]);
    expect(secrets.some((value) => output.includes(value))).toBe(false);
  };
  registry.start();
  for (const socket of sockets.values()) socket.hello();
  await vi.advanceTimersByTimeAsync(0);

  function invoke(channel: string, event: unknown, ...args: unknown[]) {
    return handlers.get(channel)!(event, ...args);
  }
  const start = async (machine = remote, server = "docs") => {
    const answer = await invoke(channels.start, own, machine, server);
    messages.push(answer);
    return answer;
  };
  const cancel = (machine = remote, server = "docs") =>
    invoke(channels.cancel, own, machine, server);
  async function begin(machine = remote, server = "docs") {
    const socket = sockets.get(machine)!;
    const count = socket.requests().length;
    const done = start(machine, server);
    const signal = AbortSignal.timeout(2000);
    const request = () =>
      socket
        .requests()
        .slice(count)
        .find(
          (r) =>
            r.method === "mcp.signInStart" &&
            protocol["mcp.signInStart"].params.parse(r.params).server === server,
        );
    while (!request()) await once(events, "write", { signal });
    const { id, params } = request()!;
    const { redirect } = protocol["mcp.signInStart"].params.parse(params);
    const state = secret();
    const code = secret();
    secrets.push(redirect, state, code);
    const authorizationUrl =
      issuer + "/authorize?" + new URLSearchParams({ state, redirect_uri: redirect });
    const grant = async (change: Record<string, unknown> = {}, bytes?: number) => {
      const result = {
        issuer,
        tokenEndpoint,
        authorizationUrl,
        confirmClientSecret: false,
        ...change,
      };
      const reply = { type: "reply" as const, id, result };
      if (bytes !== undefined) {
        const padded = { ...reply, result: { ...result, padding: "" } };
        padded.result.padding = "x".repeat(bytes - encodeMessage(padded).length);
        expect(encodeMessage(padded).length).toBe(bytes);
        socket.send(padded);
      } else socket.send(reply);
      await vi.advanceTimersByTimeAsync(0);
    };
    function refuse(error: string) {
      socket.send({ type: "reply", id, error: { code: error, message: code } });
    }
    const visit = (params: Record<string, string> = { state, code }) =>
      new Promise<number | undefined>((resolve, reject) => {
        get(redirect + "?" + new URLSearchParams(params), { agent: false }, (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode));
        }).on("error", reject);
      });
    const methods = () =>
      socket
        .requests()
        .slice(count)
        .map((r) => r.method);
    return { done, grant, refuse, visit, methods, authorizationUrl, socket, state, code };
  }
  return {
    start,
    begin,
    cancel,
    invoke,
    own,
    contents,
    window,
    links,
    machines,
    messages,
    sockets,
    browser,
    shutdown,
  };
}

test("only the current main frame can start or cancel a well-formed pair", async () => {
  const { invoke, own, window, contents, begin, cancel, browser, sockets } = await setup();
  const bad = [
    [own, "local"],
    [own, "local", "docs", 1],
    [own, null, "docs"],
    [own, "local", ""],
    [own, "local", {}],
    [own, remote, "a".repeat(65)],
    [own, remote, "a/b"],
    [own, remote, "ü"],
    [own, "LOCAL", "docs"],
    [own, remote.toUpperCase(), "docs"],
    [own, remote.slice(1), "docs"],
    [own, remote + "a", "docs"],
    [{ ...own, sender: {} }, remote, "docs"],
    [{ ...own, senderFrame: null }, remote, "docs"],
    [{ ...own, senderFrame: {} }, remote, "docs"],
    [own, remote, "docs", null],
  ] as const;
  for (const [event, ...args] of bad)
    expect(invoke(channels.start, event, ...args)).toBeUndefined();
  for (const target of [window, contents]) {
    target.isDestroyed.mockReturnValueOnce(true);
    expect(invoke(channels.start, own, remote, "docs")).toBeUndefined();
  }
  for (const method of ["mcp.signInStart", "mcp.signInFinish", "mcp.signInCancel"])
    expect(
      invoke(serverChannels.request, own, method, { server: "docs" }, undefined, remote, 2),
    ).toBeUndefined();
  for (const socket of sockets.values()) expect(socket.requests()).toHaveLength(0);
  const attempt = await begin();
  for (const [event, ...args] of bad) invoke(channels.cancel, event, ...args);
  cancel("local");
  cancel(remote, "other");
  await attempt.grant();
  expect(browser.open).toHaveBeenCalledTimes(1);
  cancel();
  cancel();
  expect(await attempt.done).toBe("cancelled");
  expect(attempt.methods()).toEqual(["mcp.signInStart", "mcp.signInCancel"]);
});

test("no saved machine, a missing link and an inactive one never open a connection", async () => {
  const { start, sockets } = await setup(true);
  expect(await start()).toBe("not_connected");
  expect(await start("local")).toBe("not_connected");
  expect(sockets.size).toBe(0);
});

test("explicit targets can share a server id across filters and finish only on their original links", async () => {
  const { begin, browser, messages, machines, cancel } = await setup();
  const first = await begin();
  const other = await begin("local");
  let confirm!: (answer: boolean) => void;
  browser.confirm.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        confirm = resolve;
      }),
  );
  await first.grant({ confirmClientSecret: true });
  expect(browser.confirm.mock.calls[0]?.slice(0, 2)).toEqual([issuer, tokenEndpoint]);
  expect(browser.open).not.toHaveBeenCalled();
  expect(await first.visit()).toBe(404);
  machines.choose(remote);
  confirm(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(browser.open.mock.calls[0]?.[0] === first.authorizationUrl).toBe(true);
  await other.grant();
  machines.choose("local");
  cancel("local");
  expect(await other.done).toBe("cancelled");
  expect(other.methods()).toEqual(["mcp.signInStart", "mcp.signInCancel"]);
  expect(await first.visit({ state: other.state, code: other.code })).toBe(404);
  expect(first.methods()).toEqual(["mcp.signInStart"]);
  expect(await first.visit()).toBe(200);
  const finish = first.socket.requests().at(-1)!;
  expect(first.methods()).toEqual(["mcp.signInStart", "mcp.signInFinish"]);
  const params = protocol["mcp.signInFinish"].params.parse(finish.params);
  expect(
    params.server === "docs" && params.code === first.code && params.state === first.state,
  ).toBe(true);
  first.socket.send({ type: "reply", id: finish.id, result: {} });
  expect(await first.done).toBe("signed_in");
  expect(
    messages
      .filter(Array.isArray)
      .filter(([name, value]) => name === channels.progress && value.machine === remote),
  ).toEqual(
    ["starting", "confirming", "waiting", "exchanging"].map((stage) => [
      channels.progress,
      { machine: remote, server: "docs", stage },
    ]),
  );
  await expect(first.visit()).rejects.toMatchObject({ code: "ECONNREFUSED" });
});

test("four attempts reserve slots before binding and a duplicate owns no cancellation", async () => {
  const { start, cancel, sockets } = await setup();
  const servers = ["a", "B-_0".repeat(16), "c", "d"];
  const jobs = servers.map((server) => start(remote, server));
  expect(await start(remote, "a")).toBe("conflict");
  expect(await start("local", "a")).toBe("limit_reached");
  for (const server of servers) cancel(remote, server);
  expect(await Promise.all(jobs)).toEqual(servers.map(() => "cancelled"));
  await vi.advanceTimersByTimeAsync(0);
  expect(sockets.get(remote)!.requests()).toHaveLength(0);
});

test.each([
  "invalid_params",
  "not_found",
  "unknown_method",
  "authentication_failed",
  "unsupported",
  "timed_out",
  "limit_reached",
  "conflict",
  "unexpected",
])("a start refusal gives a fixed outcome for %s", async (reason) => {
  const { begin, browser } = await setup();
  const attempt = await begin();
  attempt.refuse(reason);
  expect(await attempt.done).toBe(reason === "unexpected" ? "failed" : reason);
  expect(attempt.methods()).toEqual(["mcp.signInStart"]);
  expect(browser.open).not.toHaveBeenCalled();
  await expect(attempt.visit()).rejects.toMatchObject({ code: "ECONNREFUSED" });
});

test.each(["unsafe", "invalid", "redirect", "decline", "open", "provider"])(
  "cancels only the initiating attempt on %s",
  async (cause) => {
    const { begin, browser } = await setup();
    const attempt = await begin();
    const change: Record<string, unknown> = { confirmClientSecret: true };
    if (cause === "unsafe") change.issuer = "https://127.1";
    if (cause === "invalid") change.authorizationUrl = "http://bad.example/";
    if (cause === "redirect")
      change.authorizationUrl = attempt.authorizationUrl.replace("callback", "other");
    if (cause === "decline") browser.confirm.mockResolvedValueOnce(false);
    if (cause === "open") browser.open.mockRejectedValueOnce(new Error(attempt.code));
    await attempt.grant(change);
    if (cause === "provider")
      expect(
        await attempt.visit({
          state: attempt.state,
          error: "denied",
          error_description: attempt.code,
        }),
      ).toBe(200);
    expect(await attempt.done).toBe(
      cause === "decline" ? "cancelled" : cause === "provider" ? "authentication_failed" : "failed",
    );
    expect(browser.open).toHaveBeenCalledTimes(["provider", "open"].includes(cause) ? 1 : 0);
    expect(browser.confirm).toHaveBeenCalledTimes(
      ["provider", "open", "decline"].includes(cause) ? 1 : 0,
    );
    expect(attempt.methods()).toEqual(["mcp.signInStart", "mcp.signInCancel"]);
    await expect(attempt.visit()).rejects.toMatchObject({ code: "ECONNREFUSED" });
  },
);

test.each([
  "did-start-navigation",
  "did-navigate",
  "render-process-gone",
  "destroyed",
  "closed",
  "shutdown",
  "frame",
])("a lost page during confirmation suppresses a late opener and outcome on %s", async (event) => {
  const { begin, browser, contents, window, shutdown } = await setup();
  const attempt = await begin();
  let confirm!: (answer: boolean) => void;
  browser.confirm.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        confirm = resolve;
      }),
  );
  await attempt.grant({ confirmClientSecret: true });
  contents.emit("did-start-navigation", { isMainFrame: false });
  expect(browser.confirm.mock.calls[0]![2].aborted).toBe(false);
  if (event === "closed") window.emit(event);
  else if (event === "shutdown") shutdown();
  else if (event === "frame") contents.mainFrame = {};
  else contents.emit(event, { isMainFrame: true });
  confirm(true);
  expect(await attempt.done).toBeUndefined();
  expect(browser.confirm.mock.calls[0]![2].aborted).toBe(true);
  expect(browser.open).not.toHaveBeenCalled();
  expect(attempt.methods()).toEqual(["mcp.signInStart", "mcp.signInCancel"]);
});

test.each(["disconnect", "replace", "remove", "lost"])(
  "a route change never writes to a replacement on %s",
  async (action) => {
    const { begin, browser, machines, sockets, start } = await setup();
    const attempt = await begin();
    await attempt.grant();
    if (action === "replace")
      expect(machines.save({ ...entry, host: "changed.example" }).ok).toBe(true);
    if (action === "remove") expect(machines.remove(remote).ok).toBe(true);
    if (action === "lost") attempt.socket.end();
    if (action === "disconnect") {
      machines.disconnect(remote);
      expect(await start()).toBe("not_connected");
      expect(sockets.get(remote) === attempt.socket).toBe(true);
      machines.connect(remote);
    }
    expect(await attempt.done).toBe("connection_lost");
    const next = sockets.get(remote)!;
    if (next !== attempt.socket) {
      next.hello();
      await vi.advanceTimersByTimeAsync(0);
      expect(next.requests()).toHaveLength(0);
    }
    await expect(attempt.visit()).rejects.toMatchObject({ code: "ECONNREFUSED" });
    expect(attempt.methods()).toEqual(["mcp.signInStart"]);
    expect(browser.open).toHaveBeenCalledTimes(1);
  },
);

test("switching sign-in targets during discovery cancels the old pair and drops its late reply", async () => {
  const { begin, browser, cancel } = await setup();
  const first = await begin();
  cancel();
  const second = await begin("local");
  await first.grant();
  expect(await first.done).toBe("cancelled");
  expect(browser.open).not.toHaveBeenCalled();
  await second.grant();
  expect(browser.open.mock.calls[0]?.[0] === second.authorizationUrl).toBe(true);
  expect(first.methods()).toEqual(["mcp.signInStart", "mcp.signInCancel"]);
  cancel("local");
  expect(await second.done).toBe("cancelled");
});

test.each(["cancel", "timeout", "error", "deadline"])(
  "during exchange a %s cannot replay or publish late success",
  async (action) => {
    const { begin, cancel } = await setup();
    const attempt = await begin();
    await attempt.grant();
    if (action === "deadline") await vi.advanceTimersByTimeAsync(599_999);
    expect(await attempt.visit()).toBe(200);
    const finish = attempt.socket.requests().at(-1)!;
    if (action === "error")
      attempt.socket.send({
        type: "reply",
        id: finish.id,
        error: { code: "authentication_failed", message: attempt.code },
      });
    else if (action === "cancel") cancel();
    else await vi.advanceTimersByTimeAsync(action === "deadline" ? 1 : 30_000);
    expect(await attempt.done).toBe(
      action === "cancel"
        ? "cancelled"
        : action === "error"
          ? "authentication_failed"
          : "timed_out",
    );
    attempt.socket.send({ type: "reply", id: finish.id, result: {} });
    await vi.advanceTimersByTimeAsync(0);
    expect(attempt.methods()).toEqual([
      "mcp.signInStart",
      "mcp.signInFinish",
      ...(action === "error" ? [] : ["mcp.signInCancel"]),
    ]);
  },
);

test("discovery gets exactly 135 seconds", async () => {
  const { begin, browser } = await setup();
  const attempt = await begin();
  await vi.advanceTimersByTimeAsync(134_999);
  expect(attempt.methods()).toEqual(["mcp.signInStart"]);
  await vi.advanceTimersByTimeAsync(1);
  expect(await attempt.done).toBe("timed_out");
  await attempt.grant();
  expect(attempt.methods()).toEqual(["mcp.signInStart", "mcp.signInCancel"]);
  expect(browser.open).not.toHaveBeenCalled();
});

test("cancel drops a pending discovery and bounds the cancellation reply to thirty seconds", async () => {
  const { begin, cancel } = await setup();
  const first = await begin();
  cancel();
  expect(await first.done).toBe("cancelled");
  await vi.advanceTimersByTimeAsync(29_999);
  expect(vi.getTimerCount()).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.getTimerCount()).toBe(0);
});

test("the remaining deadline bounds cleanup while the browser opener is unresolved", async () => {
  const { begin, browser, cancel } = await setup();
  const attempt = await begin();
  let opened!: () => void;
  browser.open.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        opened = resolve;
      }),
  );
  await attempt.grant();
  await vi.advanceTimersByTimeAsync(599_999);
  cancel();
  expect(await attempt.done).toBe("cancelled");
  opened();
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.getTimerCount()).toBe(0);
  expect(attempt.methods()).toEqual(["mcp.signInStart", "mcp.signInCancel"]);
});

test.each(["machine", "connection"])(
  "a mismatched reply %s cannot advance the attempt",
  async (field) => {
    const { start, links, browser } = await setup();
    const request = vi.spyOn(links, "request").mockResolvedValueOnce({
      outcome: "result",
      machine: field === "machine" ? "local" : remote,
      connection: field === "connection" ? 1 : 2,
      result: {},
    });
    expect(await start()).toBe("connection_lost");
    expect(request).toHaveBeenCalledTimes(1);
    expect(browser.open).not.toHaveBeenCalled();
  },
);

test("the app checks the returned state itself before any further dispatch", async () => {
  const { begin } = await setup();
  const listen = receiver.listen;
  vi.spyOn(receiver, "listen").mockImplementationOnce(async (signal) => {
    const bound = await listen(signal);
    return { redirect: bound.redirect, wait: async () => ({ state: secret(), code: secret() }) };
  });
  const attempt = await begin();
  await attempt.grant();
  expect(await attempt.done).toBe("authentication_failed");
  expect(attempt.methods()).toEqual(["mcp.signInStart"]);
});

test("failed binding and malformed redirects release the slot before any dispatch", async () => {
  const { start, sockets } = await setup();
  const mocked = vi.spyOn(receiver, "listen").mockRejectedValueOnce(new Error(secret()));
  expect(await start()).toBe("failed");
  for (const port of ["0", "01", "65536"]) {
    mocked.mockResolvedValueOnce({
      redirect: "http://127.0.0.1:" + port + "/mcp/callback",
      wait: async () => undefined,
    });
    expect(await start()).toBe("failed");
  }
  expect(sockets.get(remote)!.requests()).toHaveLength(0);
});

test.each([32768, 32769])(
  "the complete start reply includes framing and unknown fields at %i bytes",
  async (bytes) => {
    const { begin, browser, cancel } = await setup();
    const attempt = await begin();
    await attempt.grant({}, bytes);
    expect(browser.open.mock.calls.length).toBe(bytes === 32768 ? 1 : 0);
    if (bytes === 32768) cancel();
    expect(await attempt.done).toBe(bytes === 32768 ? "cancelled" : "failed");
    expect(attempt.methods()).toEqual(["mcp.signInStart", "mcp.signInCancel"]);
    await expect(attempt.visit()).rejects.toMatchObject({ code: "ECONNREFUSED" });
  },
);

test("an oversized start refusal fails without cancelling another sign-in", async () => {
  const { begin, browser } = await setup();
  const attempt = await begin();
  const { id } = attempt.socket.requests().at(-1)!;
  attempt.socket.send({
    type: "reply",
    id,
    error: { code: "conflict", message: "x".repeat(32768) },
  });
  expect(await attempt.done).toBe("failed");
  expect(attempt.methods()).toEqual(["mcp.signInStart"]);
  expect(browser.open).not.toHaveBeenCalled();
});

test.each(["route", "connection"])("changing only the %s retires the callback", async (field) => {
  const { begin, machines } = await setup();
  const attempt = await begin();
  await attempt.grant();
  const list = machines.list();
  const machine = list.find((item) => item.id === remote)!;
  if (machine.state.state !== "connected") throw new Error("Expected a live link");
  if (field === "route") machine.route++;
  else machine.state = { ...machine.state, connection: machine.state.connection + 1 };
  vi.spyOn(machines, "list").mockReturnValue(list);
  machines.choose(remote);
  await expect(attempt.visit()).rejects.toMatchObject({ code: "ECONNREFUSED" });
  expect(await attempt.done).toBe("connection_lost");
  expect(attempt.methods()).toEqual(["mcp.signInStart"]);
});

test("a duplicate below capacity leaves the original attempt waiting", async () => {
  const { begin, start, cancel } = await setup();
  const attempt = await begin();
  await attempt.grant();
  const duplicate = start();
  await vi.advanceTimersByTimeAsync(0);
  expect(attempt.methods()).toEqual(["mcp.signInStart"]);
  expect(await duplicate).toBe("conflict");
  cancel();
  expect(await attempt.done).toBe("cancelled");
  expect(attempt.methods()).toEqual(["mcp.signInStart", "mcp.signInCancel"]);
});

test("shutdown closes a waiting callback and cancels once", async () => {
  const { begin, shutdown } = await setup();
  const attempt = await begin();
  await attempt.grant();
  shutdown();
  await expect(attempt.visit()).rejects.toMatchObject({ code: "ECONNREFUSED" });
  expect(await attempt.done).toBeUndefined();
  expect(attempt.methods()).toEqual(["mcp.signInStart", "mcp.signInCancel"]);
});

test("at the deadline cancellation sends once and retains no reply timer", async () => {
  const { begin } = await setup();
  const attempt = await begin();
  await attempt.grant();
  await vi.advanceTimersByTimeAsync(599_999);
  expect(attempt.methods()).toEqual(["mcp.signInStart"]);
  await vi.advanceTimersByTimeAsync(1);
  expect(attempt.methods()).toEqual(["mcp.signInStart", "mcp.signInCancel"]);
  expect(vi.getTimerCount()).toBe(0);
  expect(await attempt.done).toBe("timed_out");
  await expect(attempt.visit()).rejects.toMatchObject({ code: "ECONNREFUSED" });
});

test("success unsubscribes from machines without cancelling", async () => {
  const { begin, machines } = await setup();
  const subscribe = machines.onChange.bind(machines);
  const removed = vi.fn();
  vi.spyOn(machines, "onChange").mockImplementation((listener) => {
    const unsubscribe = subscribe(listener);
    return () => {
      unsubscribe();
      removed();
    };
  });
  const attempt = await begin();
  await attempt.grant();
  expect(await attempt.visit()).toBe(200);
  expect(removed).not.toHaveBeenCalled();
  const { id } = attempt.socket.requests().at(-1)!;
  attempt.socket.send({ type: "reply", id, result: {} });
  expect(await attempt.done).toBe("signed_in");
  expect(removed).toHaveBeenCalledTimes(1);
  expect(attempt.methods()).toEqual(["mcp.signInStart", "mcp.signInFinish"]);
});

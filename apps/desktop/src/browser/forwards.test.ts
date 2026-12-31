import { once, EventEmitter } from "node:events";
import { existsSync, writeFileSync } from "node:fs";
import { connect, createServer, type Server, type ServerOpts, type Socket } from "node:net";
import { duplexPair, PassThrough, Readable, getDefaultHighWaterMark } from "node:stream";
import {
  encodeMessage,
  encodeStreamControl,
  encodeStreamData,
  MessageReader,
  preamble,
  protocolMajor,
  streamWindow,
  type Message,
  type StreamFrame,
  type StreamControl,
} from "@whaleshark/protocol";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { platformFor } from "../platform";
import { ServerConnection } from "../server-connection";
import { sshCarrier } from "../ssh/carrier";
import { forcedOptions, sshSpawnOptions } from "../ssh/command";
import { MachineRegistry } from "../ssh/machines";
import { MachineStore } from "../ssh/store";
import { entry, fakeSpawn, temporaryFolder } from "../ssh/test-support";
import { FakeSocket } from "../fake-socket";
import { attach } from "../ssh/windows-forward-peer";
import { Forwards } from "./forwards";

const target = { machine: entry.id, session: "s/1", route: 1 };
const create = { ...target, action: "create", remote: 80, connection: 1 };
const bytes = Buffer.from([0, 255, 128, 26, 10, 13]);
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const clean of cleanups.splice(0).reverse()) await clean();
});
const session = (id: string, archivedAt: number | null = null) => ({
  kind: "session",
  id,
  seq: 1,
  data: {
    agent: "fake",
    project: "p",
    title: "s",
    state: "idle",
    created: 1,
    lastActivity: 1,
    archivedAt,
  },
});
const policy = (allowPortForwardStreams?: boolean) => ({
  kind: "settings",
  id: "machine",
  seq: 1,
  data: { defaultPermissionMode: "full", defaultProjectTrust: "ask", allowPortForwardStreams },
});
const entities = [session("s/1"), session("s/2"), session("s/3"), policy(true)];

class Listener extends EventEmitter {
  port = 0;
  listening = false;
  listen(options: { host: string; port: number; exclusive: boolean }) {
    expect(options).toEqual({ host: "127.0.0.1", port: options.port, exclusive: true });
    this.port = options.port;
  }
  address() {
    return { address: "127.0.0.1", port: this.port };
  }
  close() {
    this.listening = false;
  }
  bound(port = this.port) {
    this.port = port;
    this.listening = true;
    this.emit("listening");
  }
  fail() {
    this.emit("error", new Error("private failure"));
  }
}

async function fixture(
  windows = true,
  fake = false,
  features = ["portForwardStreams"],
  initial = entities,
  byServer = windows,
) {
  const { path, remove } = await temporaryFolder();
  cleanups.push(remove);
  const store = new MachineStore(path);
  store.write({ machines: [entry] });
  const control = path + "/test%.ctl";
  const platform = platformFor(windows ? "win32" : "linux");
  const { spawn, spawned } = fakeSpawn();
  const env = {
    HOME: path,
    SSH_ASKPASS: "private",
    DISPLAY: "private",
    WHALESHARK_ASKPASS_TOKEN: "private",
  };
  const saved = vi.fn(() => entry);
  const openssh = vi.fn(async () => ({ ok: true as const, program: "checked" }));
  const launcher = vi.fn(async () => ["launch", "--"]);
  const sockets: Socket[] = [];
  let output: (() => Readable) | undefined;
  const carrier = sshCarrier({
    platform,
    entry: saved,
    openssh,
    control: () => ({ ok: true, path: control }),
    launcher,
    env,
    hint: async () => undefined,
    log: vi.fn(),
    spawn: ((...args: Parameters<typeof spawn>) => {
      const child = spawn(...args);
      if (args[1]?.includes("-W"))
        Object.assign(child, { stdin: new PassThrough(), stdout: output?.() ?? new PassThrough() });
      return child;
    }) as typeof spawn,
  });
  const connection = new ServerConnection({
    openCarrier: carrier,
    machine: entry.id,
    socket: "test",
    app: { name: "test", version: "1.0.0" },
    portForwardStreams: byServer,
  });
  const registry = new MachineRegistry({
    store,
    gate: { refresh: async () => ({ ok: true }) },
    connect: () => connection,
    describe: async () => ({ error: "unused" }),
  });
  const listeners: Listener[] = [];
  const log = vi.fn();
  const open = vi.fn();
  const events = new EventEmitter();
  const forwards = new Forwards({
    registry,
    commands: new WeakMap([[connection, carrier.setup]]),
    platform,
    log,
    open,
    changed: (revision) => events.emit("change", revision),
    server: fake
      ? () => {
          const l = new Listener();
          listeners.push(l);
          return l as unknown as Server;
        }
      : (options: ServerOpts) =>
          createServer(options, (socket) => {
            sockets.push(socket);
          }),
  });
  cleanups.push(() => {
    forwards.close();
    registry.close();
  });
  const request = (value: unknown) => forwards.request(value);
  async function list(scope = target) {
    const result = await request({ ...scope, action: "list" });
    if (!result || typeof result === "number") throw Error("No snapshot");
    return result;
  }
  async function listening(port = 80) {
    for (;;) {
      const row = (await list()).rows.find((r) => r.remote === port);
      if (row?.state === "open") return row;
      if (row?.state !== "starting") throw Error("Not starting");
      await once(events, "change", { signal: AbortSignal.timeout(3000) });
    }
  }
  let reader = new MessageReader();
  const frames: StreamFrame[] = [];
  const messages: Message[] = [];
  const master = () => spawned[0]!.child;
  let link = master;
  function receive() {
    for (const chunk of link().written.splice(0)) {
      reader.push(chunk);
      for (let item = reader.next(); item; item = reader.next()) {
        if (item.kind !== "message") throw Error(item.kind);
        messages.push(item.message);
        if (item.message.type === "hello") reader.helloAccepted();
      }
    }
    return frames;
  }
  function reply(seq = 1, rows = initial) {
    receive();
    const request = messages.filter((m) => m.type === "request").at(-1)!;
    link().out(
      encodeMessage({
        type: "reply",
        id: request.id,
        result: { epoch: "e", seq, reset: true, entities: rows },
      }),
    );
    return tick();
  }
  function change(previous: number, rows: unknown[]) {
    link().out(
      encodeMessage({
        type: "event",
        name: "directory.changed",
        data: { epoch: "e", previous, seq: previous + 1, entities: rows },
      }),
    );
  }
  async function hello(offers = features) {
    await tick();
    const child = spawned.at(-1)!.child;
    link = () => child;
    reader = new MessageReader({
      onStream(frame) {
        frames.push(frame);
        return true;
      },
    });
    child.out(
      "WHALESHARK-ATTACH 1 ok\n",
      preamble,
      encodeMessage({
        type: "hello",
        protocol: protocolMajor,
        features: offers,
        app: { name: "test", version: "1.0.0" },
      }),
    );
    await tick();
    await list();
    await reply();
  }
  const send = (frame: StreamControl) => link().out(encodeStreamControl(frame));
  async function client(port = 80) {
    const row = await listening(port);
    const socket = connect(row.local!, "127.0.0.1");
    socket.on("error", () => {});
    cleanups.push(() => socket.destroy());
    await once(socket, "connect", { signal: AbortSignal.timeout(3000) });
    await tick();
    return socket;
  }
  registry.start();
  await hello();
  return {
    sockets,
    output: (make: () => Readable) => {
      output = make;
    },
    saved,
    openssh,
    launcher,
    control,
    env,
    master,
    registry,
    connection,
    spawned,
    carrier,
    log,
    open,
    events,
    forwards,
    list,
    request,
    listening,
    receive,
    send,
    reply,
    hello,
    change,
    client,
    listeners,
    messages,
  };
}

test("an agent opens the server port through this session even when the local port differs", async () => {
  const f = await fixture(true, true, ["portForwardStreams", "portForwardFamily"]);
  const url = "http://[::1]:5050/index?q=1#part";
  const signal = new AbortController().signal;
  const selected = f.forwards.selectAgent(target, 1, url, signal);
  await tick();
  expect((await f.list()).rows).toMatchObject([{ remote: 5050, family: 6, state: "starting" }]);
  f.listeners[0]!.fail();
  f.listeners[1]!.bound(6060);
  const choice = await selected;
  expect(choice?.url.href).toBe("http://127.0.0.1:6060/index?q=1#part");
  expect(choice?.serverOrigin).toBe("http://[::1]:5050");
  expect(choice?.current()).toBe(true);
  const second = await f.forwards.selectAgent(target, 1, url, signal);
  choice?.release?.();
  expect(second?.current()).toBe(true);
  second?.release?.();
  expect(choice?.current()).toBe(false);
  expect((await f.list()).rows).toEqual([]);
});

test("an agent leaves the person's existing forward intact and releases a cancelled bind", async () => {
  const f = await fixture(false, true);
  await f.request(create);
  f.listeners[0]!.bound(4040);
  const controller = new AbortController();
  const choice = await f.forwards.selectAgent(target, 1, "http://localhost/", controller.signal);
  expect(choice?.url.port).toBe("4040");
  choice?.release?.();
  expect((await f.list()).rows).toMatchObject([{ remote: 80 }]);
  const pending = f.forwards.selectAgent(target, 1, "http://localhost:5555", controller.signal);
  await tick();
  controller.abort();
  expect(await pending).toBeUndefined();
  expect((await f.list()).rows).toMatchObject([{ remote: 80 }]);
});

test("only a current session can reserve a valid remote port and open the current bind", async () => {
  const f = await fixture(false, true);
  for (const remote of [0, -1, 0.5, 80.5, 65536, NaN, Infinity, "80", null])
    expect(await f.request({ ...create, remote })).toBeUndefined();
  for (const values of [
    { session: "" },
    { session: "s" },
    { session: "a".repeat(201) },
    { machine: "local" },
    { machine: "ABCDEF012345" },
    { connection: 2 },
    { route: 0 },
    { route: 2 },
    { host: "x" },
    { url: "file:///" },
    { local: 3 },
    { command: "x" },
    { action: "stream" },
  ])
    expect(await f.request({ ...create, ...values })).toBeUndefined();
  expect(f.listeners).toHaveLength(0);
  const id = await f.request(create);
  expect(await f.request(create)).toBe(id);
  expect((await f.list()).rows[0]?.state).toBe("starting");
  expect(f.listeners[0]?.port).toBe(0);
  f.listeners[0]!.bound(12345);
  const row = await f.listening();
  const open = { ...target, action: "open", id, generation: row.generation };
  for (const values of [{ session: "s/2" }, { url: "x" }, { id: 0 }, { generation: 0 }])
    await f.request({ ...open, ...values });
  expect(f.open).not.toHaveBeenCalled();
  await f.request(open);
  expect(f.open).toHaveBeenCalledExactlyOnceWith(target, 1, "80");
  const close = { ...target, action: "close", id };
  await f.request(close);
  expect(f.listeners[0]?.listening).toBe(false);
  expect(await f.request(create)).not.toBe(id);
  await f.request(close);
  await f.request(open);
  expect((await f.list()).rows).toHaveLength(1);
  expect(f.open).toHaveBeenCalledTimes(1);
  expect(f.log.mock.calls.flat()).toEqual([
    "Forward 0123456789ab remote=80 created",
    "Forward 0123456789ab remote=80 local=12345 closed",
    "Forward 0123456789ab remote=80 created",
  ]);
});

test("exclusive preference, fallback, privileged allocation, failed reservations, limits and Retry", async () => {
  const f = await fixture(false, true);
  const id = await f.request({ ...create, remote: 65535 });
  expect(f.listeners[0]?.port).toBe(65535);
  f.listeners[0]!.fail();
  expect(f.listeners[1]?.port).toBe(0);
  f.listeners[1]!.bound(1023);
  expect(f.listeners[1]?.listening).toBe(false);
  expect((await f.list()).rows[0]).toMatchObject({ state: "failed", reason: "bind" });
  const retry = { ...target, id, connection: 1, action: "retry" };
  await f.request(retry);
  f.listeners[2]!.fail();
  f.listeners[3]!.fail();
  await f.request(retry);
  f.listeners[4]!.bound();
  for (let remote = 1024; remote < 1032; remote++) {
    const first = await f.request({ ...create, remote });
    const second = await f.request({ ...create, remote, session: "s/2" });
    if (remote === 1031) {
      expect(first).toBeUndefined();
      expect(second).toBeTypeOf("number");
    }
  }
  expect((await f.list()).limit).toBe("session");
  expect((await f.list({ ...target, session: "s/3" })).limit).toBe("machine");
  expect(await f.request({ ...create, session: "s/3" })).toBeUndefined();
  await f.request({ ...target, action: "close", id });
  expect(await f.request({ ...create, session: "s/3" })).toBeTypeOf("number");
});

test.each(["update", "forwarding_disabled", "syncing"])(
  "main refuses %s on Windows",
  async (reason) => {
    const f = await fixture(true, true, reason === "update" ? [] : undefined, [
      session("s/1"),
      policy(reason === "syncing" ? undefined : false),
    ]);
    expect((await f.list()).reason).toBe(reason);
    expect(await f.request(create)).toBeUndefined();
    expect(f.listeners).toHaveLength(0);
  },
);

test("idle archive, gaps, stale snapshots and withdrawal invalidate outstanding binds", async () => {
  const f = await fixture(true, true);
  const id = await f.request(create);
  f.change(1, [policy(false)]);
  f.listeners[0]!.bound(4000);
  expect(f.listeners[0]!.listening).toBe(false);
  f.change(2, [policy(true)]);
  expect((await f.list()).rows[0]?.state).toBe("failed");
  await f.request({ ...target, id, action: "retry", connection: 1 });
  f.listeners[1]!.bound(5000);
  f.change(5, []);
  expect(f.listeners[1]!.listening).toBe(false);
  expect((await f.list()).rows[0]?.state).toBe("waiting");
  void f.connection.directory.subscribe();
  await f.reply(4);
  expect((await f.list()).rows[0]?.state).toBe("waiting");
  void f.connection.directory.subscribe();
  await f.reply(6);
  expect(f.listeners[2]!.port).toBe(5000);
  f.listeners[2]!.bound();
  void f.connection.directory.subscribe();
  f.change(6, [session("s/1", 1)]);
  expect(f.listeners[2]!.listening).toBe(false);
  f.change(7, [session("s/1")]);
  await f.reply(8);
  expect((await f.list()).rows).toEqual([]);
});

test.each([4, 6])(
  "a server forward keeps IPv%s separate from automatic forwarding",
  async (family) => {
    const f = await fixture(true, false, ["portForwardStreams", "portForwardFamily"]);
    const id = await f.request({ ...create, family });
    await f.client();
    await vi.waitFor(() =>
      expect(f.receive()).toEqual([{ type: "open", stream: 1, session: "s/1", port: 80, family }]),
    );
    expect(await f.request(create)).not.toBe(id);
  },
);

test("an older server can still forward a port but cannot choose for explicit addresses", async () => {
  const f = await fixture(true, true);
  expect(await f.request({ ...create, family: 4 })).toBeUndefined();
  expect(await f.request({ ...create, family: 6 })).toBeUndefined();
  expect(await f.request(create)).toBeDefined();
});

test("on Linux the server connects to the port where the app's own key allows no forwarding", async () => {
  const f = await fixture(false, false, undefined, undefined, true);
  await f.request(create);
  const socket = await f.client();
  socket.write(bytes);
  await vi.waitFor(() =>
    expect(f.receive()).toEqual([{ type: "open", stream: 1, session: "s/1", port: 80 }]),
  );
  f.send({ type: "result", stream: 1, code: "ok" });
  await vi.waitFor(() =>
    expect(f.receive()).toContainEqual({ type: "data", stream: 1, data: Uint8Array.from(bytes) }),
  );
  expect(f.spawned).toHaveLength(1);
});

test("Windows credits, half-close, stale streams, refusal and cancellation use only attach", async () => {
  const f = await fixture();
  const id = await f.request(create);
  f.send({ type: "open", session: "s/1", stream: 42, port: 80 });
  const socket = await f.client();
  socket.write(bytes);
  expect(f.receive()).toEqual([{ type: "open", stream: 1, session: "s/1", port: 80 }]);
  f.send({ type: "result", stream: 42, code: "ok" });
  await tick();
  expect(f.receive()).toHaveLength(1);
  f.send({ type: "result", stream: 1, code: "ok" });
  await vi.waitFor(() =>
    expect(f.receive()).toContainEqual({ type: "data", stream: 1, data: Uint8Array.from(bytes) }),
  );
  const got = once(socket, "data");
  f.master().out(encodeStreamData(1, bytes));
  expect((await got)[0]).toEqual(bytes);
  expect(f.receive()).toContainEqual({ type: "credit", stream: 1, bytes: bytes.length });
  socket.end();
  await vi.waitFor(() => expect(f.receive()).toContainEqual({ type: "end", stream: 1 }));
  f.send({ type: "credit", stream: 1, bytes: bytes.length });
  f.send({ type: "end", stream: 1 });
  await f.client();
  f.send({ type: "result", stream: 2, code: "connect_failed" });
  await tick();
  expect((await f.listening()).reason).toBe("connect_failed");
  const other = await f.client();
  f.send({ type: "result", stream: 3, code: "ok" });
  await tick();
  expect((await f.listening()).reason).toBeNull();
  other.write(Buffer.alloc(streamWindow * 2));
  function sent() {
    return f
      .receive()
      .reduce(
        (n, frame) => (frame.type === "data" && frame.stream === 3 ? n + frame.data.length : n),
        0,
      );
  }
  await vi.waitFor(() => expect(sent()).toBe(streamWindow));
  await tick();
  expect(sent()).toBe(streamWindow);
  f.send({ type: "credit", stream: 3, bytes: streamWindow });
  await vi.waitFor(() => expect(sent()).toBe(streamWindow * 2));
  await f.request({ ...target, action: "close", id });
  expect(f.receive()).toContainEqual({ type: "reset", stream: 3 });
  expect(f.spawned).toHaveLength(1);
  expect(f.log).toHaveBeenCalledTimes(2);
});

test("Linux runs one non-interactive multiplex client per accept with bounded binary pipes", async () => {
  const f = await fixture(false, false, undefined, [session("s/1"), policy(false)]);
  writeFileSync(f.control, "");
  await f.request(create);
  const socket = await f.client();
  const { command, args, options, child } = f.spawned[1]!;
  expect(command).toBe("launch");
  expect(args).toEqual([
    "--",
    "checked",
    "-F",
    "none",
    ...forcedOptions(f.control, false, true),
    "-W",
    "127.0.0.1:80",
    "--",
    entry.host,
  ]);
  expect(args).toContain("ProxyCommand=false");
  expect(args).toContain("ControlPath=" + f.control.replace("%", "%%"));
  expect(options).toEqual(sshSpawnOptions(f.env));
  expect(options.env?.SSH_ASKPASS_REQUIRE).toBe("never");
  const input = child.stdin as unknown as PassThrough;
  const output = child.stdout as unknown as PassThrough;
  const read = once(input, "data");
  socket.write(bytes);
  expect((await read)[0]).toEqual(bytes);
  const back = once(socket, "data");
  output.write(bytes);
  expect((await back)[0]).toEqual(bytes);
  const second = await f.client();
  expect(f.spawned).toHaveLength(3);
  child.err("a".repeat(4095));
  expect(child.signals).toEqual([]);
  child.err("b");
  expect(child.signals).toEqual(["SIGKILL"]);
  expect(existsSync(f.control)).toBe(true);
  f.spawned[2]!.child.end(255);
  await vi.waitFor(() => expect(second.destroyed).toBe(true));
  expect(f.receive()).toEqual([]);
  expect(f.spawned).toHaveLength(3);
  expect(existsSync(f.control)).toBe(true);
  expect(f.log).toHaveBeenCalledTimes(1);
});

test("Linux discards expired and cancelled queue work and waits for reaping before a new master", async () => {
  const f = await fixture(false);
  await f.request(create);
  await f.listening();
  let release!: () => void;
  const gate = f.carrier.setup(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const pending = await f.client();
  await vi.advanceTimersByTimeAsync(10000);
  expect((await f.listening()).reason).toBe("timed_out");
  f.openssh.mockClear();
  release();
  await gate;
  await tick();
  expect(f.openssh).not.toHaveBeenCalled();
  expect(f.spawned).toHaveLength(1);
  vi.useRealTimers();
  await vi.waitFor(() => expect(pending.destroyed).toBe(true));
  await f.client();
  const running = f.spawned[1]!.child;
  running.endsOn = [];
  const blocked = f.carrier.setup(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  await f.client();
  f.master().end(1);
  expect(running.signals).toEqual(["SIGKILL"]);
  f.connection.retry();
  release();
  await blocked;
  await tick();
  expect(f.spawned).toHaveLength(2);
  running.end(1);
  await tick();
  expect(f.spawned).toHaveLength(3);
  expect(f.spawned[2]!.args).not.toContain("-W");
});

test("exit during output drain cuts traffic, same-route reconnect moves a busy address and rejects stale Open", async () => {
  const f = await fixture();
  const id = await f.request(create);
  const old = await f.listening();
  const socket = await f.client();
  f.send({ type: "result", stream: 1, code: "ok" });
  const master = f.master();
  master.exitCode = 1;
  master.emit("exit", 1, null);
  expect((await f.list()).rows[0]?.state).toBe("waiting");
  expect(await f.request({ ...create, remote: 81 })).toBeUndefined();
  const other = createServer();
  cleanups.push(() => other.close());
  await once(other.listen(old.local!, "127.0.0.1"), "listening");
  await vi.waitFor(() => expect(socket.destroyed).toBe(true));
  master.emit("close", 1, null);
  expect(f.connection.state.state).toBe("connected");
  expect(await f.request(create)).toBeUndefined();
  f.connection.retry();
  await f.hello();
  const remade = await f.listening();
  expect(remade.local).not.toBe(old.local);
  expect(remade.generation).not.toBe(old.generation);
  await f.request({ ...target, action: "open", id, generation: old.generation });
  expect(f.open).not.toHaveBeenCalled();
  const named = { name: "new", hostName: "box", archivedSessions: 0 };
  f.change(1, [{ kind: "machine", id: "machine", seq: 2, data: named }]);
  await tick();
  expect((await f.list()).name).toBe("new");
  expect((await f.listening()).generation).toBe(remade.generation);
  f.registry.disconnect(entry.id);
  expect(await f.request({ ...target, action: "list" })).toBeUndefined();
  expect(f.log.mock.calls.map(([line]) => line.split(" ").at(-1))).toEqual([
    "created",
    "remade",
    "closed",
  ]);
});

test("Windows cancels pending and live streams, times out at 15 seconds and refreshes a refusal", async () => {
  const f = await fixture();
  const id = await f.request(create);
  await f.listening();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await f.client();
  await vi.advanceTimersByTimeAsync(14999);
  expect(f.receive()).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(f.receive()).toContainEqual({ type: "reset", stream: 1 });
  f.send({ type: "result", stream: 1, code: "ok" });
  expect((await f.listening()).reason).toBe("timed_out");
  await f.client();
  await f.client();
  await f.client();
  f.send({ type: "result", stream: 2, code: "ok" });
  await f.request({ ...create, remote: 81 });
  f.send({ type: "result", stream: 3, code: "forwarding_disabled" });
  await tick();
  expect(f.receive()).toEqual(
    expect.arrayContaining([
      { type: "reset", stream: 2 },
      { type: "reset", stream: 4 },
    ]),
  );
  expect(f.messages.filter((m) => m.type === "request")).toHaveLength(2);
  expect(await f.request(create)).toBeUndefined();
  await f.reply(2);
  expect((await f.list()).rows.map((r) => r.reason)).toEqual([
    "forwarding_disabled",
    "forwarding_disabled",
  ]);
  await f.request({ ...target, action: "retry", connection: 1, id });
  await f.client();
  f.send({ type: "result", stream: 5, code: "session_archived" });
  await tick();
  expect((await f.list()).rows).toEqual([]);
});

test("a Windows session shares sixteen starts and releases them on Close", async () => {
  const f = await fixture();
  const id = await f.request(create);
  await f.request({ ...create, remote: 81 });
  for (let i = 0; i < 16; i++) await f.client();
  await f.client(81);
  expect(f.receive()).toHaveLength(16);
  expect((await f.listening(81)).reason).toBe("limit_reached");
  await f.request({ ...target, id, action: "close" });
  await tick();
  await f.client(81);
  expect(f.receive().filter((frame) => frame.type === "open")).toHaveLength(17);
});

test.each(["route", "remove", "quit", "absent"])("%s retires every record", async (mode) => {
  const f = await fixture(false, true);
  await f.request(create);
  f.listeners[0]!.bound(4000);
  if (mode === "route") f.registry.save({ ...entry, host: "different" });
  if (mode === "remove") f.registry.remove(entry.id);
  if (mode === "quit") f.forwards.close();
  if (mode === "absent") {
    void f.connection.directory.subscribe();
    await f.reply(2, [policy(true)]);
  }
  expect(f.listeners[0]!.listening).toBe(false);
  expect(f.log).toHaveBeenLastCalledWith("Forward 0123456789ab remote=80 local=4000 closed");
  expect(await f.request(create)).toBeUndefined();
});

test("64 Linux streams include 16 queued per port and cancelled work until it leaves setup", async () => {
  const f = await fixture(false);
  const first = await f.request(create);
  for (let remote = 81; remote <= 84; remote++) await f.request({ ...create, remote });
  let release!: () => void;
  const queued = f.carrier.setup(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  for (let port = 80; port <= 83; port++) {
    for (let i = 0; i < 16; i++) await f.client(port);
    await f.client(port);
    expect((await f.listening(port)).reason).toBe("limit_reached");
  }
  await f.request({ ...target, action: "close", id: first });
  await f.client(84);
  expect((await f.listening(84)).reason).toBe("limit_reached");
  expect(f.spawned).toHaveLength(1);
  release();
  await queued;
  await tick();
  expect(f.spawned).toHaveLength(49);
  await f.client(84);
  expect(f.spawned).toHaveLength(50);
});

test("a Windows refusal for a missing session retires just that session", async () => {
  const f = await fixture();
  await f.request(create);
  await f.request({ ...create, session: "s/2" });
  await f.client();
  f.send({ type: "result", stream: 1, code: "not_found" });
  await tick();
  expect((await f.list()).rows).toEqual([]);
  expect((await f.list({ ...target, session: "s/2" })).rows).toHaveLength(1);
});

test("the Windows client resumes when a write completes below the drain threshold", async () => {
  const f = await fixture();
  await f.request(create);
  const socket = await f.client();
  const input = f.master().stdin;
  let complete!: () => void;
  const write = input.write;
  Object.assign(input, {
    writableLength: 1024 * 1024,
    write(data: Uint8Array, done: () => void) {
      complete = done;
      return write(data);
    },
  });
  f.send({ type: "result", stream: 1, code: "ok" });
  socket.write(bytes);
  const ping = f.connection.request("ping", {});
  await tick();
  expect(f.receive()).toHaveLength(1);
  Object.assign(input, { writableLength: 0 });
  complete();
  await vi.waitFor(() =>
    expect(f.receive()).toContainEqual({ type: "data", stream: 1, data: Uint8Array.from(bytes) }),
  );
  f.master().out(
    encodeMessage({
      type: "reply",
      id: f.messages.filter((m) => m.type === "request").at(-1)!.id,
      result: {},
    }),
  );
  expect(await ping).toMatchObject({ outcome: "result" });
});

test("64 reservations across four machines block a fifth until one retires", async () => {
  const { path, remove } = await temporaryFolder();
  cleanups.push(remove);
  const entries = Array.from({ length: 5 }, (_, i) => ({
    ...entry,
    id: i.toString().padStart(12, "0"),
    name: "Machine " + i,
  }));
  const store = new MachineStore(path);
  store.write({ machines: entries });
  const peers: FakeSocket[] = [];
  const registry = new MachineRegistry({
    store,
    gate: { refresh: async () => ({ ok: true }) },
    describe: async () => ({ error: "unused" }),
    connect: ({ id }) =>
      new ServerConnection({
        machine: id,
        socket: "test",
        app: { name: "test", version: "1.0.0" },
        openCarrier: (events) => {
          const peer = new FakeSocket(events);
          peers.push(peer);
          return {
            write: (data) => peer.write(data),
            unsentBytes: () => 0,
            close: () => peer.end(),
          };
        },
      }),
  });
  const forwards = new Forwards({
    registry,
    platform: platformFor("linux"),
    commands: new WeakMap(),
    log: vi.fn(),
    open: vi.fn(),
    changed: vi.fn(),
    server: () => new Listener() as unknown as Server,
  });
  cleanups.push(() => {
    forwards.close();
    registry.close();
  });
  registry.start();
  for (const peer of peers) peer.hello();
  await tick();
  const rows = registry.list();
  const commands = rows.map(({ id, route }) => ({ ...create, machine: id, route }));
  for (const [i, peer] of peers.entries()) {
    registry.target(rows[i]!.id)!.connection.directory.watch();
    peer.send({
      type: "reply",
      id: peer.requests()[0]!.id,
      result: { epoch: "test", seq: 1, reset: true, entities },
    });
  }
  await tick();
  for (const command of commands.slice(0, 4)) {
    for (const session of ["s/1", "s/2"])
      for (let port = 1; port <= 8; port++) {
        expect(await forwards.request({ ...command, session, remote: port })).toBeTypeOf("number");
      }
  }
  expect(await forwards.request(commands[4])).toBeUndefined();
  expect(
    await forwards.request({
      ...target,
      machine: rows[4]!.id,
      route: rows[4]!.route,
      action: "list",
    }),
  ).toMatchObject({ limit: "app" });
  registry.remove(rows[0]!.id);
  expect(await forwards.request(commands[4])).toBeTypeOf("number");
});

test("the Windows stdio peer echoes through a fallback listener while ordinary calls continue", async () => {
  const host = "127.0.0.1";
  const server = createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.pipe(socket);
  });
  cleanups.push(() => server.close());
  await once(server.listen(0, host), "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("No address");
  const { path, remove } = await temporaryFolder();
  cleanups.push(remove);
  const store = new MachineStore(path);
  store.write({ machines: [entry] });
  const { spawn, spawned } = fakeSpawn();
  const [client, peer] = duplexPair();
  const platform = platformFor("win32");
  const carrier = sshCarrier({
    platform,
    spawn,
    entry: () => entry,
    env: { HOME: path },
    openssh: async () => ({ ok: true, program: "checked" }),
    control: () => ({ ok: true, path: undefined }),
    hint: async () => undefined,
    log: vi.fn(),
  });
  const connection = new ServerConnection({
    machine: entry.id,
    app: { name: "app", version: "1.0.0" },
    socket: "test",
    openCarrier: carrier,
    portForwardStreams: true,
  });
  const registry = new MachineRegistry({
    store,
    connect: () => connection,
    gate: { refresh: async () => ({ ok: true }) },
    describe: async () => ({ error: "unused" }),
  });
  const forwards = new Forwards({
    registry,
    platform,
    commands: new WeakMap(),
    log: vi.fn(),
    open: vi.fn(),
    changed: vi.fn(),
  });
  cleanups.push(() => {
    forwards.close();
    registry.close();
    client.destroy();
    peer.destroy();
  });
  connection.directory.watch();
  registry.start();
  await tick();
  const master = spawned[0]!.child;
  Object.assign(master.stdin, {
    write: (data: Uint8Array, done: () => void) => client.write(data, done),
  });
  client.on("data", (chunk) => master.out(chunk));
  attach(peer, [address.port], () => {
    peer.destroy();
    master.end(1);
  });
  await vi.waitFor(() => expect(connection.directory.session("fixture")).toBe("present"));
  await forwards.request({ ...create, session: "fixture", remote: address.port });
  let port = 0;
  await vi.waitFor(async () => {
    const snapshot = await forwards.request({ ...target, session: "fixture", action: "list" });
    if (snapshot && typeof snapshot !== "number") port = snapshot.rows[0]?.local ?? 0;
    expect(port).toBeGreaterThan(1023);
  });
  expect(port).not.toBe(address.port);
  const socket = connect(port, host);
  cleanups.push(() => socket.destroy());
  const echo = once(socket, "data", { signal: AbortSignal.timeout(3000) });
  socket.write(bytes);
  expect(await connection.request("ping", {})).toMatchObject({ outcome: "result" });
  expect((await echo)[0]).toEqual(bytes);
  expect(await connection.request("ping", {})).toMatchObject({ outcome: "result" });
  const closed = once(socket, "close", { signal: AbortSignal.timeout(3000) });
  expect(await connection.request("ping", {})).toMatchObject({ outcome: "failure" });
  await closed;
});

test("Linux waits for the outstanding pipe write and cancels a long transfer on archive", async () => {
  const f = await fixture(false);
  await f.request(create);
  const client = await f.client();
  const child = f.spawned[1]!.child;
  const input = child.stdin as unknown as PassThrough;
  const writes: number[] = [];
  const callbacks: (() => void)[] = [];
  Object.assign(input, {
    write(data: Buffer, done: () => void) {
      writes.push(data.length);
      callbacks.push(done);
      return false;
    },
  });
  client.write(Buffer.alloc(256 * 1024));
  await vi.waitFor(() => expect(writes.length).toBe(1));
  await tick();
  expect(writes).toHaveLength(1);
  expect(writes[0]).toBeLessThanOrEqual(64 * 1024);
  callbacks.shift()!();
  await vi.waitFor(() => expect(writes.length).toBe(2));
  f.change(1, [session("s/1", 42)]);
  expect(child.signals).toEqual(["SIGKILL"]);
  callbacks.shift()!();
  expect(writes).toHaveLength(2);
  await vi.waitFor(() => expect(client.destroyed).toBe(true));
});

test("a changed Windows policy stops a live transfer and a pending open without touching ordinary requests", async () => {
  const f = await fixture();
  const event = vi.fn();
  f.registry.server.attachPage({ state: vi.fn(), event });
  const raw = { type: "open", stream: 1, session: "s/1", port: 80 };
  expect(await f.registry.server.request("portForwardStreams", raw, {}, entry.id, 1)).toMatchObject(
    { code: "unknown_method" },
  );
  expect(await f.registry.server.upload(raw, new ArrayBuffer(1), 1, entry.id, 1)).toMatchObject({
    code: "invalid_params",
  });
  expect(await f.registry.server.request("terminals.input", raw, {}, entry.id, 1)).toMatchObject({
    code: "invalid_params",
  });
  await f.request(create);
  await f.client();
  await f.client();
  f.send({ type: "result", stream: 1, code: "ok" });
  f.master().out(encodeStreamData(1, bytes));
  expect(event).not.toHaveBeenCalled();
  f.change(1, [policy(false)]);
  expect(f.receive()).toEqual(
    expect.arrayContaining([
      { type: "reset", stream: 1 },
      { type: "reset", stream: 2 },
    ]),
  );
  f.send({ type: "result", stream: 2, code: "ok" });
  expect((await f.list()).rows[0]).toMatchObject({
    state: "failed",
    reason: "forwarding_disabled",
  });
  expect(await f.request(create)).toBeUndefined();
  expect(f.connection.liveConnection).toBe(1);
});

test.each(["archive", "absence"])(
  "recovery remembers %s even if the session returns in the same batch",
  async (mode) => {
    const f = await fixture(false, true);
    await f.request(create);
    await f.request({ ...create, session: "s/2" });
    f.listeners[0]!.bound(4000);
    f.listeners[1]!.bound(4001);
    f.change(4, []);
    void f.connection.directory.subscribe();
    const snapshot = f.reply(5, mode === "archive" ? entities : [session("s/2"), policy(true)]);
    if (mode === "archive") f.change(5, [session("s/1", 42)]);
    f.change(mode === "archive" ? 6 : 5, [session("s/1")]);
    await snapshot;
    expect((await f.list()).rows).toEqual([]);
    expect(f.listeners.map((l) => l.port)).toEqual([4000, 4001, 4001]);
    expect(await f.request(create)).toBeTypeOf("number");
  },
);

test.each(["snapshot", "event"])(
  "a disabled recovery %s requires Retry after forwarding returns",
  async (mode) => {
    const f = await fixture(true, true);
    const id = await f.request(create);
    f.listeners[0]!.bound(4000);
    f.change(4, []);
    void f.connection.directory.subscribe();
    const snapshot = f.reply(5, [session("s/1"), policy(mode !== "snapshot")]);
    if (mode === "event") f.change(5, [policy(false)]);
    f.change(mode === "event" ? 6 : 5, [policy(true)]);
    await snapshot;
    expect((await f.list()).rows[0]).toMatchObject({
      state: "failed",
      reason: "forwarding_disabled",
    });
    expect(f.listeners).toHaveLength(1);
    expect(await f.request({ ...target, action: "retry", id, connection: 1 })).toBe(id);
    f.listeners[1]!.bound();
    expect((await f.listening()).local).toBe(4000);
  },
);

test("a busy previous fallback leads back to the requested unprivileged port", async () => {
  const f = await fixture(false, true);
  await f.request({ ...create, remote: 42000 });
  f.listeners[0]!.fail();
  expect(f.listeners[1]!.port).toBe(0);
  f.listeners[1]!.bound(43000);
  f.change(4, []);
  void f.connection.directory.subscribe();
  await f.reply(5);
  f.listeners[2]!.fail();
  expect(f.listeners.slice(2).map((l) => l.port)).toEqual([43000, 42000]);
  f.listeners[3]!.bound();
  expect((await f.listening(42000)).local).toBe(42000);
});

test("the desktop sends a forwarding setting only when the machine publishes it", async () => {
  const f = await fixture(false, true, [], [session("s/1"), policy()]);
  const update = () =>
    f.registry.server.request(
      "settings.update",
      { allowPortForwardStreams: true },
      {},
      entry.id,
      1,
    );
  const rejected = update();
  await tick();
  f.receive();
  expect(
    f.messages.filter((m) => m.type === "request" && m.method === "settings.update"),
  ).toHaveLength(0);
  expect(await rejected).toMatchObject({ outcome: "error", code: "invalid_params" });
  f.change(1, [policy(false)]);
  const accepted = update();
  await tick();
  f.receive();
  const request = f.messages.filter((m) => m.type === "request").at(-1)!;
  expect(request).toMatchObject({
    method: "settings.update",
    params: { allowPortForwardStreams: true },
  });
  f.master().out(encodeMessage({ type: "reply", id: request.id, result: {} }));
  expect(await accepted).toMatchObject({ outcome: "result" });
});

test("Linux rejects a different saved machine before spawn", async () => {
  const f = await fixture(false);
  await f.request(create);
  f.saved.mockReturnValue({ ...entry, id: "111111111111" });
  await f.client();
  expect(f.spawned).toHaveLength(1);
  expect((await f.listening()).reason).toBe("connect_failed");
});

test.each(["openssh", "launcher"] as const)(
  "Linux stops after the %s wait when the record closes",
  async (step) => {
    const f = await fixture(false);
    const id = await f.request(create);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    f.openssh.mockClear();
    f.launcher.mockClear();
    f.saved.mockClear();
    if (step === "openssh")
      f.openssh.mockImplementationOnce(async () => {
        await gate;
        return { ok: true, program: "checked" };
      });
    else
      f.launcher.mockImplementationOnce(async () => {
        await gate;
        return ["launch", "--"];
      });
    await f.client();
    expect(f[step]).toHaveBeenCalled();
    await f.request({ ...target, id, action: "close" });
    release();
    await tick();
    if (step === "openssh") expect(f.launcher).not.toHaveBeenCalled();
    expect(f.saved).not.toHaveBeenCalled();
    expect(f.spawned).toHaveLength(1);
  },
);

test("Linux delivers a slow first response after SSH accepts the request", async () => {
  const f = await fixture(false);
  await f.request(create);
  await f.listening();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const socket = await f.client();
  const child = f.spawned[1]!.child;
  const request = Buffer.from("GET / HTTP/1.0\r\n\r\n");
  const sent = once(child.stdin as unknown as PassThrough, "data");
  socket.write(request);
  expect((await sent)[0]).toEqual(request);
  await vi.advanceTimersByTimeAsync(12_000);
  expect(child.signals).toEqual([]);
  expect((await f.listening()).reason).toBeNull();
  const response = Buffer.from("HTTP/1.0 200 OK\r\nContent-Length: 2\r\n\r\nOK");
  const received = once(socket, "data", { signal: AbortSignal.timeout(3000) });
  (child.stdout as unknown as PassThrough).write(response);
  expect((await received)[0]).toEqual(response);
});

test("Linux times out a silent multiplex client but keeps a responding one", async () => {
  const f = await fixture(false);
  await f.request(create);
  await f.listening();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  await f.client();
  const other = await f.client();
  const data = once(other, "data", { signal: AbortSignal.timeout(3000) });
  (f.spawned[2]!.child.stdout as unknown as PassThrough).write(bytes);
  await data;
  await vi.advanceTimersByTimeAsync(9999);
  expect(f.spawned[1]!.child.signals).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  await tick();
  expect(f.spawned[1]!.child.signals).toEqual(["SIGKILL"]);
  expect(f.spawned[2]!.child.signals).toEqual([]);
  expect((await f.listening()).reason).toBe("timed_out");
});

test("a clean SSH exit releases its slot even when the client holds its write half open", async () => {
  const f = await fixture(false);
  await f.request(create);
  const port = (await f.listening()).local!;
  for (let i = 0; i < 16; i++) {
    const client = connect({ port, host: "127.0.0.1", allowHalfOpen: true });
    cleanups.push(() => client.destroy());
    client.resume();
    const ended = once(client, "end", { signal: AbortSignal.timeout(3000) });
    await once(client, "connect", { signal: AbortSignal.timeout(3000) });
    await tick();
    f.spawned[i + 1]!.child.end(0);
    await ended;
  }
  await f.client();
  expect(f.spawned).toHaveLength(18);
  expect((await f.listening()).reason).toBeNull();
});

test.each(["input", "output"])(
  "Linux counts buffered %s with the held write against 64 KiB",
  async (direction) => {
    const f = await fixture(false);
    await f.request(create);
    const size = 64 * 1024;
    const previous = getDefaultHighWaterMark(false);
    let producing = false;
    f.output(
      () =>
        new Readable({
          read() {
            if (producing) this.push(Buffer.alloc(size));
          },
        }),
    );
    const client = await f.client();
    expect(getDefaultHighWaterMark(false)).toBe(previous);
    const socket = f.sockets[0]!;
    const child = f.spawned[1]!.child;
    const source = direction === "input" ? socket : (child.stdout as unknown as Readable);
    const destination = direction === "input" ? child.stdin : socket;
    const writes: number[] = [];
    Object.assign(destination, {
      write(data: Buffer) {
        writes.push(data.length);
        return false;
      },
    });
    if (direction === "input") client.write(Buffer.alloc(4 * size));
    else {
      producing = true;
      source.push(Buffer.alloc(size));
    }
    await vi.waitFor(() => expect(writes).toHaveLength(1));
    await tick();
    expect(writes[0]! + source.readableLength).toBeLessThanOrEqual(size);
  },
);

test("disconnect while announcing a start prevents the bind", async () => {
  const f = await fixture(false, true);
  let listen;
  f.events.once("change", () => {
    listen = vi.spyOn(f.listeners[0]!, "listen");
    f.registry.disconnect(entry.id);
  });
  await f.request({ ...create, remote: 42000 });
  expect(listen).not.toHaveBeenCalled();
  expect(f.listeners).toHaveLength(1);
});

test("late bind results and sockets cannot replace a reconnected listener", async () => {
  const f = await fixture(false, true);
  await f.request({ ...create, remote: 42000 });
  const old = f.listeners[0]!;
  f.change(4, []);
  void f.connection.directory.subscribe();
  await f.reply(5);
  const replacement = f.listeners[1]!;
  old.fail();
  expect(f.listeners).toHaveLength(2);
  replacement.bound();
  const current = await f.listening(42000);
  old.bound(43000);
  expect(old.listening).toBe(false);
  const socket = new PassThrough();
  old.emit("connection", socket);
  expect(socket.destroyed).toBe(true);
  expect(await f.listening(42000)).toEqual(current);
  expect(f.spawned).toHaveLength(1);
});

test("a recovery snapshot covering both events keeps an archive and a policy withdrawal effective", async () => {
  const f = await fixture(true, true);
  await f.request(create);
  await f.request({ ...create, session: "s/2" });
  f.change(4, []);
  void f.connection.directory.subscribe();
  f.change(5, [session("s/1", 42), policy(false)]);
  f.change(6, [session("s/1"), policy(true)]);
  await f.reply(7);
  expect((await f.list()).rows).toEqual([]);
  expect((await f.list({ ...target, session: "s/2" })).rows[0]?.reason).toBe("forwarding_disabled");
  expect(f.listeners).toHaveLength(2);
});

test("Linux restores the default buffer size after a failed spawn", async () => {
  const f = await fixture(false);
  await f.request(create);
  const previous = getDefaultHighWaterMark(false);
  f.output(() => {
    throw Error("spawn failed");
  });
  await f.client();
  expect(getDefaultHighWaterMark(false)).toBe(previous);
  expect((await f.listening()).reason).toBe("connect_failed");
});

test("Linux stops an oversized child read before writing to the client", async () => {
  const f = await fixture(false);
  await f.request(create);
  await f.client();
  const child = f.spawned[1]!.child;
  const write = vi.spyOn(f.sockets[0]!, "write");
  (child.stdout as unknown as PassThrough).write(Buffer.alloc(64 * 1024 + 1));
  await tick();
  expect(child.signals).toEqual(["SIGKILL"]);
  expect(write).not.toHaveBeenCalled();
});

test.each([true, false])(
  "a choice pins the session, route and live listener on Windows=%s",
  async (windows) => {
    const f = await fixture(windows, true);
    const choose = (text: string) => f.forwards.select(target, 1, text);
    expect(choose("80")).toBeUndefined();
    const id = await f.request(create);
    expect(choose("80")).toBeUndefined();
    f.listeners[0]!.bound(43889);
    const first = choose("00080")!;
    expect(first.preview).toBe(false);
    expect(first.url.href).toBe("http://127.0.0.1:43889/");
    expect(first.remoteOrigin).toBe("http://localhost");
    expect(choose("http://[::1]:43889/")).toBeUndefined();
    expect(choose("https://localhost:43889/a?x#b")?.url.href).toBe("https://127.0.0.1:43889/a?x#b");
    for (const text of ["http://127.0.0.1/", "43889", "0", "65536", "-1", " 80", "000080"])
      expect(choose(text)).toBeUndefined();
    expect(f.forwards.select({ ...target, session: "s/2" }, 1, "80")).toBeUndefined();
    expect(f.forwards.select({ ...target, route: 2 }, 1, "80")).toBeUndefined();
    expect(f.forwards.select(target, 2, "80")).toBeUndefined();
    expect(first.current()).toBe(true);
    f.listeners[0]!.listening = false;
    expect(first.current()).toBe(false);
    expect(choose("80")).toBeUndefined();
    f.listeners[0]!.listening = true;
    if (windows) {
      f.change(1, [policy(false)]);
      expect(first.current()).toBe(false);
      expect(choose("80")).toBeUndefined();
      f.change(2, [policy(true)]);
      await f.request({ ...target, action: "retry", connection: 1, id });
    } else {
      await f.request({ ...target, action: "close", id });
      await f.request(create);
    }
    f.listeners[1]!.bound(43889);
    expect(first.current()).toBe(false);
    expect(choose("80")?.current()).toBe(true);
  },
);

test("local choices stop when another session reserves their port and cannot open on Windows", async () => {
  const f = await fixture(false, true);
  const original = f.registry.target.bind(f.registry);
  const local = { ...target, machine: "local" };
  const client = { machine: "local", liveConnection: 7, directory: f.connection.directory };
  vi.spyOn(f.registry, "target").mockImplementation((id) =>
    id === "local"
      ? { ...original(target.machine)!, connection: client as ServerConnection }
      : original(id),
  );
  for (const value of ["0", "65536", "1e3", "000001"])
    expect(f.forwards.select(local, 7, value)).toBeUndefined();
  expect(f.forwards.select(local, 7, "1")?.url.port).toBe("1");
  expect(f.forwards.select(local, 7, "65535")?.url.port).toBe("65535");
  const ipv6 = "http://[::1]:5173/path";
  expect(f.forwards.select(local, 7, ipv6)?.url.href).toBe(ipv6);
  const choice = f.forwards.select(local, 7, "5173")!;
  expect(choice.current()).toBe(true);
  await f.request({ ...create, session: "s/2", remote: 5173 });
  expect(choice.current()).toBe(false);
  f.listeners[0]!.fail();
  f.listeners[1]!.bound(42001);
  expect(f.forwards.select(local, 7, "http://localhost:42001/")).toBeUndefined();
  expect(f.forwards.select(local, 7, "5173")).toBeDefined();
  const windows = await fixture(true, true);
  const link = windows.registry.target(target.machine)!;
  vi.spyOn(windows.registry, "target").mockReturnValue({
    ...link,
    connection: client as ServerConnection,
  });
  expect(windows.forwards.select(local, 7, "5173")).toBeUndefined();
});

test.each(["linux", "win32"] as const)("ports of the server of this computer on %s", async (os) => {
  const { path, remove } = await temporaryFolder();
  cleanups.push(remove);
  const connection = new ServerConnection({
    openCarrier: () => ({ write: () => {}, unsentBytes: () => 0, close: () => {} }),
    socket: "test",
    app: { name: "test", version: "1.0.0" },
  });
  const registry = new MachineRegistry({
    local: connection,
    store: new MachineStore(path),
    gate: { refresh: async () => ({ ok: true }) },
    connect: () => connection,
    describe: async () => ({ error: "unused" }),
  });
  const forwards = new Forwards({
    registry,
    platform: platformFor(os),
    commands: new WeakMap(),
    log: vi.fn(),
    open: vi.fn(),
    changed: vi.fn(),
  });
  cleanups.push(() => {
    forwards.close();
    registry.close();
  });
  const { route } = registry.target("local")!;
  const list = await forwards.request({ machine: "local", route, session: "s1", action: "list" });
  if (os === "linux") expect(list).toBeUndefined();
  else expect(list).toMatchObject({ machine: "local", windows: true, reason: "offline" });
});

test.each([true, false])(
  "a forwarded page offers the preview negotiated with its computer on Windows=%s",
  async (windows) => {
    const f = await fixture(windows, true, ["portForwardStreams", "browserPreview"]);
    await f.request(create);
    f.listeners[0]!.bound(43889);
    expect(f.forwards.select(target, 1, "80")?.preview).toBe(true);
  },
);

test("SSH sends IPv6 loopback to the multiplex client and keeps IPv4 on a separate listener", async () => {
  const f = await fixture(false);
  writeFileSync(f.control, "");
  const id = await f.request({ ...create, family: 6 });
  expect(id).toBeDefined();
  await f.client();
  const { args } = f.spawned[1]!;
  expect(args.slice(args.indexOf("-W"), args.indexOf("-W") + 2)).toEqual(["-W", "[::1]:80"]);
  expect(await f.request(create)).not.toBe(id);
  expect(await f.request({ ...create, family: 6 })).toBe(id);
  const { rows } = await f.list();
  expect(rows).toHaveLength(2);
  const first = rows[0]!;
  expect(first.family).toBe(6);
  await f.request({ ...target, action: "open", id, generation: first.generation });
  expect(f.open).toHaveBeenCalledWith(target, 1, "http://127.0.0.1:" + first.local);
});

test("the desktop reports when a connection needs server forwarding even with an older server", async () => {
  const f = await fixture(false, true, [], entities, true);
  expect(f.connection.state).toMatchObject({ state: "connected", forwardByServer: true });
  expect((await f.list()).reason).toBe("update");
});

test("opening a failed forward again retries it after forwarding returns", async () => {
  const f = await fixture(true, true);
  const id = await f.request(create);
  f.listeners[0]!.bound(4000);
  f.change(1, [policy(false)]);
  expect((await f.list()).rows[0]?.state).toBe("failed");
  f.change(2, [policy(true)]);
  expect(await f.request(create)).toBe(id);
  expect(f.listeners).toHaveLength(2);
  f.listeners[1]!.bound();
  expect((await f.listening()).local).toBe(4000);
});

test("browsing uses the live session even when forwarding is disabled", async () => {
  const f = await fixture(true, true);
  await f.list();
  f.change(1, [policy(false)]);
  const url = new URL("https://example.test/");
  const choice = f.forwards.website(target, 1, url);
  expect(choice?.current()).toBe(true);
  expect(choice?.browser).toBeUndefined();
  expect(f.forwards.website({ ...target, route: 2 }, 1, url)).toBeUndefined();
  expect(f.forwards.website({ ...target, session: "missing" }, 1, url)).toBeUndefined();
  expect(f.forwards.website(target, 2, url)).toBeUndefined();
  expect(f.listeners).toHaveLength(0);
});

import { BuiltInSsh } from "./phones/built-in-ssh.ts";
import { temporaryFolder } from "./test-support.ts";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { MethodError } from "./method-error.ts";
import { EventEmitter, once } from "node:events";
import { createServer, type Socket, type SocketConstructorOpts } from "node:net";
import {
  ClientConnection,
  ForwardStreams,
  type ForwardRequest,
  encodeFrame,
  encodeStreamControl,
  encodeStreamData,
  phoneSshPort,
  type ForwardEndpoint,
  type KnownEvent,
} from "@whaleshark/protocol";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { ServerConnection } from "./connection.ts";
import { memoryDatabase, setupHandlers } from "./test-connection.ts";
import { TestClock, testAdapter } from "./test-sessions.ts";
import type { ForwardSocketFactory } from "./forward-socket.ts";
import { loopback, PortForwards } from "./port-forwards.ts";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

class FakeSocket extends EventEmitter {
  options: SocketConstructorOpts;
  target?: unknown;
  destroyed = false;
  written: Uint8Array[] = [];
  finish?: (error?: Error) => void;
  constructor(options: SocketConstructorOpts) {
    super();
    this.options = options;
  }
  connect(target: unknown) {
    this.target = target;
  }
  end(done: () => void) {
    done();
  }
  pause() {}
  resume() {}
  destroy() {
    this.destroyed = true;
  }
  write(bytes: Uint8Array, done: (error?: Error) => void) {
    this.written.push(bytes);
    this.finish = done;
    this.emit("write");
  }
}

function endpoint(data?: Uint8Array) {
  const received: Buffer[] = [];
  let destroyed = 0;
  let offset = 0;
  let ended = false;
  let finish!: () => void;
  const closed = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const io: ForwardEndpoint = {
    readSize: 16384,
    read: (limit, done) => {
      if (!data) return;
      if (offset === data.length) return done(null);
      const bytes = data.subarray(offset, offset + limit);
      offset += bytes.length;
      done(bytes);
    },
    write: (bytes, done) => {
      received.push(Buffer.from(bytes));
      done();
    },
    end: (done) => {
      ended = true;
      done();
    },
    destroy: () => {
      destroyed++;
      finish();
    },
  };
  return { io, closed, received, ended: () => ended, destroyed: () => destroyed };
}

function setup(real = false) {
  const db = memoryDatabase();
  cleanup.push(() => db.close());
  const project = "3b9e1f4a-62c8-4d0e-a7b5-8c1d2e3f4a5b";
  db.prepare("INSERT INTO projects (id,name,path,trust) VALUES (?,?,?,?)").run(
    project,
    "api",
    "/nonexistent/api",
    "trusted",
  );
  const sockets: FakeSocket[] = [];
  const factory: ForwardSocketFactory = (options) => {
    const socket = new FakeSocket(options);
    sockets.push(socket);
    return socket as unknown as Socket;
  };
  const clock = new TestClock();
  const logs: string[] = [];
  const log = (line: string) => logs.push(line);
  const agent = testAdapter();
  const handlers = setupHandlers({
    virtualFolders: ["/nonexistent/api"],
    db,
    log,
    adapters: [agent.adapter],
    sessionClock: clock,
    forwardSocket: real ? undefined : factory,
  });
  function connect(legacy = false) {
    const events: KnownEvent[] = [];
    const app = { name: "test-peer", version: "1" };
    const client: ClientConnection = new ClientConnection({
      app,
      write: (bytes) => server.receive(bytes),
      close: () => server.closed(),
      unsentBytes: () => 0,
      portForwardStreams: { schedule: (work) => setImmediate(work) },
      onEvent: (event) => events.push(event),
    });
    let failed = false;
    const sent: Uint8Array[] = [];
    const server: ServerConnection = new ServerConnection({
      handlers,
      app,
      log,
      io: {
        write: (bytes) => {
          if (failed) throw new Error("private carrier error");
          sent.push(bytes);
          client.receive(bytes);
        },
        unsentBytes: () => 0,
        close: () => client.streamClosed(),
        destroy: () => client.streamClosed(),
      },
    });
    if (legacy)
      client.hello.features = client.hello.features.filter((name) => name !== "portForwardFamily");
    server.open();
    client.open();
    cleanup.push(() => client.close());
    const start = async () =>
      (await client.call("sessions.start", { project, agent: "test" })).session.id;
    const open = (session: string, port = 1, source = endpoint()) => ({
      ...source,
      ...client.openPortForward(session, port, source.io),
    });
    return {
      open,
      start,
      client,
      server,
      sent,
      events,
      failWrites: () => {
        failed = true;
      },
    };
  }
  return { ...connect(), connect, sockets, logs, clock, db, agent, handlers };
}

test("only a valid new open for a local unarchived session can dial", async () => {
  const { start, open, client, server, sockets, sent } = setup();
  const session = await start();
  expect(await open("other-machine:" + session).result).toBe("not_found");
  await client.call("sessions.archive", { session, archived: true });
  expect(await open(session).result).toBe("session_archived");
  await client.call("sessions.archive", { session, archived: false });
  for (const [i, change] of [
    { host: "localhost" },
    { family: "4" },
    { family: 5 },
    { path: "x" },
    { machine: "x" },
    { command: "x" },
    { port: 0 },
    { port: 65536 },
    { port: 1.5 },
    { session: "" },
    { session: "x".repeat(201) },
  ].entries()) {
    const stream = i + 3;
    const invalid = encodeFrame(
      3,
      Buffer.from(JSON.stringify({ type: "open", stream, session, port: 1, ...change })),
    );
    server.receive(invalid);
    expect(sent.at(-1)).toEqual(
      encodeStreamControl({ type: "result", stream, code: "invalid_params" }),
    );
    server.receive(encodeStreamControl({ type: "open", stream, session, port: 1 }));
  }
  expect(sockets).toHaveLength(0);
  const peer = setup();
  const id = await peer.start();
  for (const port of [1, 65535]) {
    const stream = peer.open(id, port);
    const socket = peer.sockets.at(-1)!;
    expect(socket.target).toEqual({
      host: "localhost",
      lookup: loopback,
      autoSelectFamily: true,
      port,
    });
    expect(socket.options.allowHalfOpen).toBe(true);
    socket.emit("error", new Error("private target"));
    expect(await stream.result).toBe("connect_failed");
    expect(socket.destroyed).toBe(true);
    expect(stream.destroyed()).toBe(1);
  }
  expect(peer.logs.join(" ")).not.toMatch(/private target|65535|127\.0\.0\.1/);
});

test("deadline, delayed callbacks, resets and connection loss release waits without replay", async () => {
  const { clock, open, sockets, client, start, connect } = setup();
  const session = await start();
  const first = open(session);
  clock.advance(9999);
  expect(sockets[0].destroyed).toBe(false);
  clock.advance(1);
  expect(await first.result).toBe("timed_out");
  sockets[0].emit("connect");
  const before = clock.pending;
  const late = open(session);
  clock.jump(10000);
  sockets[1].emit("connect");
  expect(await late.result).toBe("timed_out");
  const cancelled = open(session);
  cancelled.reset();
  cancelled.reset();
  sockets[2].emit("connect");
  expect(await cancelled.result).toBe("reset");
  const live = open(session);
  sockets[3].emit("connect");
  expect(await live.result).toBe("ok");
  const lost = open(session);
  client.close();
  expect(await lost.result).toBe("reset");
  expect(live.destroyed()).toBe(1);
  expect(sockets.every((socket) => socket.destroyed)).toBe(true);
  expect(clock.pending).toBe(before);
  await connect().client.call("ping");
  expect(sockets).toHaveLength(5);
});

test("discovery can be turned off without dropping a forward or preventing a manual address", async () => {
  const { open, start, client, sockets, connect } = setup();
  const session = await start();
  const live = open(session, 4321);
  sockets[0].emit("connect");
  expect(await live.result).toBe("ok");
  await connect().client.call("settings.update", { discoverSessionPorts: false });
  expect(await client.call("ports.list", { session })).toEqual({ ports: [] });
  const manual = open(session, 8080);
  sockets[1].emit("connect");
  expect(await manual.result).toBe("ok");
  expect(sockets[1].target).toMatchObject({ port: 8080 });
  expect(live.destroyed()).toBe(0);
  expect(sockets.some((socket) => socket.destroyed)).toBe(false);
});

test("a committed policy change cancels every client, rollback and unrelated changes preserve them", async () => {
  const { open, start, client, sockets, db, connect, events, logs } = setup();
  const session = await start();
  const peer = connect();
  await client.call("directory.subscribe");
  const live = open(session);
  const pending = peer.open(session);
  sockets[0].emit("connect");
  expect(await live.result).toBe("ok");
  db.exec(
    "CREATE TEMP TRIGGER refuse BEFORE INSERT ON settings BEGIN SELECT RAISE(ABORT, 'full'); END",
  );
  await expect(
    client.call("settings.update", { allowPortForwardStreams: false }),
  ).rejects.toThrow();
  db.exec("DROP TRIGGER refuse");
  await peer.client.call("settings.update", { worktreeIdleDays: 4 });
  expect(sockets.some((socket) => socket.destroyed)).toBe(false);
  await peer.client.call("settings.update", { allowPortForwardStreams: false });
  expect(await pending.result).toBe("reset");
  expect(live.destroyed()).toBe(1);
  expect(sockets.every((socket) => socket.destroyed)).toBe(true);
  expect(await open("missing").result).toBe("forwarding_disabled");
  expect(events.at(-1)).toMatchObject({
    name: "directory.changed",
    data: {
      entities: [
        {
          kind: "settings",
          id: "machine",
          data: { allowPortForwardStreams: false, worktreeIdleDays: 4 },
        },
      ],
    },
  });
  expect(logs).toContain("Set the setting allowPortForwardStreams");
  await client.call("settings.update", { allowPortForwardStreams: true });
  sockets[1].emit("connect");
  expect(sockets).toHaveLength(2);
  const again = peer.open(session);
  sockets[2].emit("connect");
  expect(await again.result).toBe("ok");
});

test("archive from a different connection retires both live and connecting streams across unarchive", async () => {
  const { open, start, sockets, connect, server } = setup();
  const session = await start();
  const other = connect();
  const live = open(session);
  const pending = other.open(session);
  sockets[0].emit("connect");
  const unaffected = open(await start());
  sockets[2].emit("connect");
  expect(await unaffected.result).toBe("ok");
  await other.client.call("sessions.archive", { session, archived: true });
  expect(sockets[2].destroyed).toBe(false);
  expect(unaffected.destroyed()).toBe(0);
  await other.client.call("sessions.archive", { session, archived: false });
  sockets[1].emit("connect");
  expect(await pending.result).toBe("reset");
  expect(live.destroyed()).toBe(1);
  const next = open(session);
  const waiting = open(session);
  sockets[3].emit("connect");
  server.stop(true);
  expect(next.destroyed()).toBe(1);
  expect(await waiting.result).toBe("reset");
  expect(sockets.every((socket) => socket.destroyed)).toBe(true);
});

test("connecting and closing sockets occupy 16 session slots and 64 machine slots until close", async () => {
  const { open, start, connect, sockets } = setup();
  const peer = connect();
  const first = await start();
  const held = open(first);
  for (let i = 1; i < 16; i++) peer.open(first, i + 1);
  expect(await open(first).result).toBe("limit_reached");
  held.reset();
  expect(await open(first).result).toBe("limit_reached");
  expect(sockets).toHaveLength(16);
  sockets[0].emit("close");
  open(first);
  for (let j = 0; j < 3; j++) {
    const session = await start();
    for (let i = 0; i < 16; i++) open(session);
  }
  const next = await start();
  expect(await peer.open(next).result).toBe("limit_reached");
  expect(sockets).toHaveLength(65);
  sockets[1].emit("error", new Error());
  expect(await peer.open(next).result).toBe("limit_reached");
  sockets[1].emit("close");
  const last = peer.open(next);
  sockets[65].emit("connect");
  expect(await last.result).toBe("ok");
});

test("early data and duplicate opens reset only their own stream and never redial", async () => {
  const { server, start, open, sockets } = setup();
  const session = await start();
  const first = open(session);
  const second = open(session);
  const duplicate = encodeStreamControl({ type: "open", stream: 2, port: 1, session });
  server.receive(Buffer.concat([encodeStreamData(1, Buffer.of(7)), duplicate, duplicate]));
  expect(await first.result).toBe("reset");
  expect(await second.result).toBe("reset");
  expect(sockets).toHaveLength(2);
  expect(server.state).toBe("open");
});

test.each([true, false])(
  "byte-exact loopback traffic, service speaks and half-closes first %s",
  async (first) => {
    const { start, open, logs } = setup(true);
    const session = await start();
    const payload = Buffer.from(Array.from({ length: 160011 }, (_, i) => i % 256));
    const response = Buffer.concat([Buffer.from("private response"), payload]);
    const received: Buffer[] = [];
    const peers = new Set<Socket>();
    const service = createServer({ allowHalfOpen: true }, (socket) => {
      peers.add(socket);
      socket.on("error", () => {});
      socket.once("close", () => peers.delete(socket));
      socket.on("data", (bytes: Buffer) => received.push(bytes));
      if (first) socket.end(response);
      else socket.once("end", () => socket.end(response));
    });
    cleanup.push(() => {
      for (const peer of peers) peer.destroy();
      service.close();
    });
    service.listen(0, "127.0.0.1");
    await once(service, "listening");
    const address = service.address();
    if (!address || typeof address === "string") throw new Error("Missing test listener");
    const page = endpoint(payload);
    if (first) {
      const read = page.io.read.bind(page.io);
      const end = page.io.end.bind(page.io);
      let start: (() => void) | undefined;
      page.io.read = (limit, done) => {
        if (page.ended()) read(limit, done);
        else start = () => read(limit, done);
      };
      page.io.end = (done) => {
        end(done);
        start?.();
      };
    }
    const stream = open(session, address.port, page);
    expect(await stream.result).toBe("ok");
    const closed = once(service, "close", { signal: AbortSignal.timeout(4000) });
    service.close();
    await Promise.all([stream.closed, closed]);
    expect(stream.ended()).toBe(true);
    expect(Buffer.concat(stream.received).equals(response)).toBe(true);
    expect(Buffer.concat(received).equals(payload)).toBe(true);
    expect(logs.join(" ")).not.toContain("private response");
  },
);

test("an IPv6 link reaches only the IPv6 program when both share a port", async () => {
  const { client, start, connect } = setup(true);
  const session = await start();
  const four = createServer((socket) => socket.resume().end("four"));
  const six = createServer((socket) => socket.resume().end("six"));
  cleanup.push(
    () => four.close(),
    () => six.close(),
  );
  four.listen(0, "127.0.0.1");
  await once(four, "listening");
  const address = four.address();
  if (!address || typeof address === "string") throw new Error("Missing test listener");
  six.listen(address.port, "::1");
  await once(six, "listening");
  const older = connect(true);
  const automatic = older.open(session, address.port, endpoint(Buffer.of(1)));
  expect(await automatic.result).toBe("ok");
  await automatic.closed;
  expect(Buffer.concat(automatic.received).toString()).toBe("four");
  const source = endpoint(Buffer.of(1));
  const handle = client.openPortForward(session, address.port, source.io, 6);
  expect(await handle.result).toBe("ok");
  await source.closed;
  expect(Buffer.concat(source.received).toString()).toBe("six");
  six.close();
  await once(six, "close");
  expect(await client.openPortForward(session, address.port, endpoint().io, 6).result).toBe(
    "connect_failed",
  );
});

test("a stream reaches a program that listens on ::1 only, and is refused where none listens", async () => {
  const { client, open, start } = setup(true);
  const session = await start();
  const service = createServer((socket) => socket.resume().end("hello"));
  cleanup.push(() => service.close());
  service.listen(0, "::1");
  await once(service, "listening");
  const address = service.address();
  if (!address || typeof address === "string") throw new Error("Missing test listener");
  const stream = open(session, address.port, endpoint(new Uint8Array(1)));
  expect(await stream.result).toBe("ok");
  await stream.closed;
  expect(Buffer.concat(stream.received).toString()).toBe("hello");
  const ipv4 = client.openPortForward(session, address.port, endpoint().io, 4);
  expect(await ipv4.result).toBe("connect_failed");
  service.close();
  await once(service, "close");
  expect(await open(session, address.port).result).toBe("connect_failed");
});

test("a stalled destination leaves terminal input, cancellation, directory changes and a second stream usable", async () => {
  const { open, client, sockets, start, events, handlers, logs } = setup();
  const session = await start();
  const typed: string[] = [];
  handlers["terminals.input"] = ({ data }) => {
    typed.push(data);
    return {};
  };
  await client.call("directory.subscribe");
  const slow = open(session, 1, endpoint(new Uint8Array(65536)));
  const fast = open(session, 2, endpoint(Buffer.of(7)));
  sockets[0].emit("connect");
  sockets[1].emit("connect");
  await once(sockets[1], "write", { signal: AbortSignal.timeout(2000) });
  expect(sockets[0].written).toHaveLength(1);
  expect(sockets[1].written).toEqual([Uint8Array.of(7)]);
  sockets[1].finish?.();
  await client.call("terminals.input", { terminal: "example", data: "typed" });
  expect(typed).toEqual(["typed"]);
  const cancelled = open(session);
  cancelled.reset();
  expect(await cancelled.result).toBe("reset");
  await client.call("settings.update", { worktreeIdleDays: 7 });
  expect(events.at(-1)?.name).toBe("directory.changed");
  sockets[0].finish?.(new Error("private local write error"));
  expect(slow.destroyed()).toBe(1);
  expect(sockets[0].written).toHaveLength(1);
  expect(fast.destroyed()).toBe(0);
  expect(logs.join(" ")).not.toContain("private local write error");
  sockets[1].emit("error", new Error("error"));
  expect(fast.destroyed()).toBe(1);
});

test("a stopped turn and agent exit preserve the idle session and its forward", async () => {
  const { open, client, start, agent, sockets } = setup();
  const session = await start();
  const link = open(session);
  sockets[0].emit("connect");
  await client.call("sessions.send", { session, text: "go" });
  await new Promise((resolve) => setImmediate(resolve));
  expect(agent.last().turns).toEqual(["go"]);
  const stopping = client.call("sessions.stop", { session });
  agent.report({ type: "turn-ended", outcome: "interrupted" });
  await stopping;
  agent.report({ type: "exited", code: 0, signal: null });
  expect(sockets[0].destroyed).toBe(false);
  expect(link.destroyed()).toBe(0);
});

test("a failed result write cancels the dial, its siblings and both client waits", async () => {
  const { open, start, sockets, failWrites, logs, client } = setup();
  const session = await start();
  const live = open(session);
  sockets[0].emit("connect");
  expect(await live.result).toBe("ok");
  const waiting = open(session);
  const another = open(session);
  failWrites();
  sockets[1].emit("connect");
  sockets[2].emit("connect");
  expect(sockets.every((socket) => socket.destroyed)).toBe(true);
  expect(logs.join(" ")).not.toMatch(/test-peer|private carrier error/);
  expect(client.end?.kind).toBe("closed");
  expect(live.destroyed()).toBe(1);
  expect(await waiting.result).toBe("reset");
  expect(await another.result).toBe("reset");
});

test("skipped stream numbers, peer resets and late callbacks produce no reply or second dial", async () => {
  const { start, server, sockets, sent, clock } = setup();
  const session = await start();
  const dial = (stream: number) =>
    server.receive(encodeStreamControl({ type: "open", stream, session, port: 1 }));
  sent.length = 0;
  dial(10);
  dial(9);
  expect(sockets).toHaveLength(1);
  server.receive(encodeStreamControl({ type: "reset", stream: 10 }));
  sockets[0].emit("connect");
  sockets[0].emit("error", new Error());
  expect(sent).toEqual([]);
  dial(11);
  clock.advance(10000);
  sockets[1].emit("connect");
  sockets[1].emit("error", new Error());
  expect(sent).toEqual([encodeStreamControl({ type: "result", stream: 11, code: "timed_out" })]);
});

function manager(factory: ForwardSocketFactory) {
  const clock = new TestClock();
  const state = { allowed: true, archived: false, missing: false };
  const forwards = new PortForwards({
    clock,
    socket: factory,
    allowed: () => state.allowed,
    sessions: {
      check: () => {
        if (state.missing) throw new MethodError("not_found", "missing");
      },
      isArchived: () => state.archived,
    },
    fail: (error) => {
      throw error;
    },
  });
  const open = () => {
    const abort = new AbortController();
    const results: string[] = [];
    const request: ForwardRequest = {
      signal: abort.signal,
      accept: () => results.push("ok"),
      reset: () => abort.abort(),
      refuse: (code) => {
        results.push(code);
        abort.abort();
      },
    };
    forwards.open({ type: "open", stream: 1, session: "s", port: 1 }, request);
    return results;
  };
  return { clock, state, open };
}

test.each([
  ["allowed", "forwarding_disabled"],
  ["archived", "session_archived"],
  ["missing", "not_found"],
] as const)("connect rechecks %s before success", (key, code) => {
  const socket = new FakeSocket({});
  const { open, state, clock } = manager(() => socket as unknown as Socket);
  const results = open();
  state[key] = !state[key];
  socket.emit("connect");
  expect(results).toEqual([code]);
  expect(socket.destroyed).toBe(true);
  expect(clock.pending).toBe(0);
});

test.each(["factory", "connect"])(
  "a synchronous %s failure releases every reservation and timer",
  (where) => {
    let attempts = 0;
    const { open, clock } = manager((options) => {
      attempts++;
      if (where === "factory") throw new Error();
      const socket = new FakeSocket(options);
      socket.connect = () => {
        throw new Error();
      };
      socket.destroy = () => socket.emit("close");
      return socket as unknown as Socket;
    });
    for (let i = 0; i < 17; i++) {
      expect(open()).toEqual(["connect_failed"]);
      expect(clock.pending).toBe(0);
    }
    expect(attempts).toBe(17);
  },
);

test("reset releases ready and coalesced buffers while a destination callback is still held", async () => {
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void;
  const turns: (() => void)[] = [];
  const streams = new ForwardStreams({
    write: () => {},
    unsentBytes: () => 262144 - 10,
    schedule: (work) => turns.push(work),
    cut: () => {
      throw new Error();
    },
  });
  const input = endpoint();
  let ready!: WeakRef<Uint8Array>;
  let finish!: () => void;
  input.io.read = (limit, done) => {
    const bytes = new Uint8Array(limit);
    ready = new WeakRef(bytes);
    done(bytes);
  };
  input.io.write = (_, done) => {
    finish = done;
  };
  const handle = streams.open({ type: "open", session: "s", port: 1 }, input.io);
  streams.receive({ type: "result", stream: 1, code: "ok" });
  turns.shift()!();
  streams.receive({ type: "data", stream: 1, data: Uint8Array.of(1) });
  const set = vi.spyOn(Uint8Array.prototype, "set");
  let waiting: WeakRef<Uint8Array>;
  try {
    streams.receive({ type: "data", stream: 1, data: new Uint8Array(16384) });
    waiting = new WeakRef(set.mock.contexts[0] as Uint8Array);
  } finally {
    set.mockRestore();
  }
  handle.reset();
  await new Promise((resolve) => setImmediate(resolve));
  collect();
  expect(ready.deref()).toBeUndefined();
  expect(waiting.deref()).toBeUndefined();
  finish();
  expect(input.destroyed()).toBe(1);
});

test("a closed loopback socket holds its stream slot until the last credit arrives", async () => {
  const { start, server, sockets, sent } = setup();
  const session = await start();
  const dial = (stream: number) =>
    server.receive(encodeStreamControl({ type: "open", stream, session, port: 1 }));
  for (let stream = 1; stream <= 16; stream++) dial(stream);
  const socket = sockets[0];
  socket.emit("connect");
  await new Promise((resolve) => setImmediate(resolve));
  socket.options.onread!.callback.call(socket as unknown as Socket, 1, Buffer.of(9));
  await new Promise((resolve) => setImmediate(resolve));
  expect(sent.at(-1)).toEqual(encodeStreamData(1, Uint8Array.of(9)));
  socket.emit("end");
  await new Promise((resolve) => setImmediate(resolve));
  server.receive(encodeStreamControl({ type: "end", stream: 1 }));
  Object.assign(socket, { writableFinished: true });
  socket.emit("close");
  dial(17);
  expect(sent.at(-1)).toEqual(
    encodeStreamControl({ type: "result", stream: 17, code: "limit_reached" }),
  );
  server.receive(encodeStreamControl({ type: "credit", stream: 1, bytes: 1 }));
  dial(18);
  expect(sockets).toHaveLength(17);
});

test("a stream for a phone dials one port, needs no session, and outlives the switch for forwarding", async () => {
  const { client, server, sockets, sent, open, start } = setup();
  const phone = () => {
    const source = endpoint();
    return { ...source, ...client.openPhones(source.io) };
  };
  const first = phone();
  expect(sockets[0].target).toEqual({
    host: "127.0.0.1",
    family: 4,
    autoSelectFamily: false,
    port: phoneSshPort,
  });
  sockets[0].emit("connect");
  expect(await first.result).toBe("ok");
  const forward = open(await start());
  await client.call("settings.update", { allowPortForwardStreams: false });
  expect(await forward.result).toBe("reset");
  expect(first.destroyed()).toBe(0);
  const second = phone();
  sockets[2].emit("error", new Error("nothing there"));
  expect(await second.result).toBe("connect_failed");
  server.receive(
    encodeFrame(3, Buffer.from(JSON.stringify({ type: "open-phones", stream: 9, port: 22 }))),
  );
  expect(sent.at(-1)).toEqual(
    encodeStreamControl({ type: "result", stream: 9, code: "invalid_params" }),
  );
  expect(sockets).toHaveLength(3);
});

test("phones take no more than their share of the streams", async () => {
  const { client, sockets } = setup();
  const phones = Array.from({ length: 33 }, () => client.openPhones(endpoint().io));
  expect(await phones[32]!.result).toBe("limit_reached");
  expect(sockets).toHaveLength(32);
});

function openPhones(server: BuiltInSsh, socket?: ForwardSocketFactory) {
  const controller = new AbortController();
  const forwards = new PortForwards({
    builtInSsh: server,
    clock: new TestClock(),
    socket,
    allowed: () => false,
    sessions: { check: () => {}, isArchived: () => false },
    fail: (error) => {
      throw error;
    },
  });
  return new Promise<ForwardEndpoint | string>((resolve) =>
    forwards.open(
      { type: "open-phones", stream: 1 },
      {
        signal: controller.signal,
        reset: () => controller.abort(),
        refuse: (code) => {
          controller.abort();
          resolve(code);
        },
        accept: resolve,
      },
    ),
  );
}

test("open-phones fails closed when the private host key cannot be read", async () => {
  const server = new BuiltInSsh({
    dataDir: "unused",
    log: () => {},
    files: {
      read() {
        throw new Error("Unreadable");
      },
      create: () => {},
      replace: () => {},
    },
  });
  const socket = vi.fn<ForwardSocketFactory>();
  await server.start();
  try {
    expect(await openPhones(server, socket)).toBe("connect_failed");
    expect(socket).not.toHaveBeenCalled();
  } finally {
    await server.stop();
  }
});

test("open-phones reaches only the owned listener, even if another server already has the port", async () => {
  const folder = await temporaryFolder();
  const options = { dataDir: folder.path, log: () => {} };
  const owner = new BuiltInSsh({ ...options, port: 0 });
  const accepted = vi.fn();
  const other = createServer((socket) => {
    accepted();
    socket.destroy();
  }).listen(0, "127.0.0.1");
  try {
    await once(other, "listening");
    await owner.start();
    const result = await openPhones(owner);
    if (typeof result === "string") throw new Error(result);
    try {
      const first = await new Promise<Uint8Array | null>((resolve) =>
        result.read(result.readSize, resolve),
      );
      expect(Buffer.from(first!).toString()).toContain("SSH-2.0-Whaleshark");
    } finally {
      result.destroy();
    }
    await owner.stop();
    expect(await openPhones(owner)).toBe("connect_failed");
    const address = other.address();
    if (!address || typeof address === "string") throw new Error("No port");
    const failed = new BuiltInSsh({ ...options, port: address.port });
    await failed.start();
    try {
      expect(await openPhones(failed)).toBe("connect_failed");
      expect(accepted).not.toHaveBeenCalled();
    } finally {
      await failed.stop();
    }
  } finally {
    other.close();
    await owner.stop();
    await folder.remove();
  }
});

import {
  encodeDataFrame,
  maxDataBytes,
  maxUploadTransfer,
  attachmentsUploadParamsSchema,
  maxFileBytes,
  maxUploadUnsentBytes,
  preamble,
  protocolMajor,
  uploadTimeLimitMs,
} from "@whaleshark/protocol";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import {
  backoffWait,
  firstWaitMs,
  helloTimeoutMs,
  longestWaitMs,
  maxUnackedBytes,
  maxRequestTimeoutMs,
  maxTimedOutRequests,
  maxUnackedEvents,
  requestTimeoutMs,
  ServerConnection,
  stableMs,
  type ServerEvent,
} from "./server-connection";
import { FakeSocket } from "./fake-socket";
import type { ConnectionState } from "./server-state";

function setup({ random = () => 0 }: { random?: () => number } = {}) {
  const sockets: FakeSocket[] = [];
  const states: ConnectionState[] = [];
  const events: ServerEvent[] = [];
  const log: string[] = [];
  const connection = new ServerConnection({
    socket: "~/.whaleshark/server.sock",
    app: { name: "whaleshark-desktop", version: "0.0.0" },
    random,
    log: (line) => log.push(line),
    openCarrier: (carrierEvents) => {
      const socket = new FakeSocket(carrierEvents);
      sockets.push(socket);
      return {
        write: (bytes) => socket.write(bytes),
        unsentBytes: () => socket.unsent,
        close: () => {
          socket.closed = true;
        },
      };
    },
  });
  connection.attachPage({
    state: (state) => states.push(state),
    event: (event) => events.push(event),
  });
  connection.start();
  const last = () => sockets.at(-1)!;
  return { connection, sockets, states, events, log, last };
}

/** Lets promise callbacks run, without moving the clock. */
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("hello and states", () => {
  test("a server's hello with the same major gives connected, with its version and connection 1", async () => {
    const { connection, last, states } = setup();
    expect(connection.state.state).toBe("connecting");
    last().hello(protocolMajor, "2.0.0");
    await settle();
    expect(connection.state).toEqual({
      state: "connected",
      connection: 1,
      server: { name: "whaleshark-server", version: "2.0.0" },
      protocol: protocolMajor,
      features: [],
      socket: "~/.whaleshark/server.sock",
      machine: "local",
    });
    expect(states).toEqual([connection.state]);
    const hello = last().received[0];
    expect(hello).toEqual({
      type: "hello",
      protocol: protocolMajor,
      features: ["dictation", "schedule-checks", "clientRequests", "browserActions"],
      app: { name: "whaleshark-desktop", version: "0.0.0" },
    });
  });

  test("a different major followed by bye with incompatible gives incompatible", async () => {
    const { connection, last } = setup();
    last().hello(protocolMajor + 1, "3.0.0");
    last().send({ type: "bye", reason: "incompatible", message: "No" });
    await settle();
    expect(connection.state).toMatchObject({
      state: "incompatible",
      server: { version: "3.0.0" },
      serverProtocol: protocolMajor + 1,
      appProtocol: protocolMajor,
    });
    // The app said bye too, and closed its side.
    expect(last().received.at(-1)).toMatchObject({ type: "bye", reason: "incompatible" });
    expect(last().closed).toBe(true);
  });

  test("an app version that differs with the same major still connects", async () => {
    const { connection, last } = setup();
    last().hello(protocolMajor, "99.1.0");
    await settle();
    expect(connection.state).toMatchObject({ state: "connected", server: { version: "99.1.0" } });
  });

  test("no hello within 10 seconds gives unavailable, and the app tries again", async () => {
    const { connection, last, sockets } = setup();
    last().accept();
    last().events.data(preamble);
    await vi.advanceTimersByTimeAsync(helloTimeoutMs - 1);
    expect(connection.state.state).toBe("connecting");
    await vi.advanceTimersByTimeAsync(1);
    expect(connection.state).toMatchObject({
      state: "unavailable",
      message: "The server did not send its hello within 10 seconds",
      connectedBefore: false,
    });
    expect(sockets[0]!.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(firstWaitMs);
    expect(sockets).toHaveLength(2);
  });

  test("each change of state is logged as one line, and a retry in the same state is not reported", async () => {
    const { last, states, log } = setup();
    last().events.failed({ code: "ENOENT", message: "connect ENOENT" });
    await vi.advanceTimersByTimeAsync(firstWaitMs);
    last().events.failed({ code: "ECONNREFUSED", message: "connect ECONNREFUSED" });
    expect(states.map((state) => state.state)).toEqual(["not-running"]);
    expect(log).toEqual([
      "Server connection: connecting to ~/.whaleshark/server.sock",
      "Server connection: no server is running at ~/.whaleshark/server.sock",
    ]);
  });
});

describe("connect failures", () => {
  test("an unexpected error shows its code and the shortened path, never the system's message", () => {
    const { connection, last } = setup();
    last().events.failed({
      code: "EPROTOTYPE",
      message: "connect EPROTOTYPE /home/someone/.whaleshark/server.sock",
    });
    expect(connection.state).toMatchObject({
      state: "unavailable",
      message: "Cannot connect to ~/.whaleshark/server.sock (EPROTOTYPE)",
    });
    expect(JSON.stringify(connection.state)).not.toContain("/home/");
  });

  test("an error with no code says only that it cannot connect", () => {
    const { connection, last } = setup();
    last().events.failed({ message: "Something at /home/someone failed" });
    expect(connection.state).toMatchObject({
      message: "Cannot connect to ~/.whaleshark/server.sock",
    });
  });

  test.each(["ENOENT", "ECONNREFUSED"])("%s gives not-running", (code) => {
    const { connection, last } = setup();
    last().events.failed({ code, message: `connect ${code}` });
    expect(connection.state).toMatchObject({ state: "not-running", connectedBefore: false });
  });

  test.each([
    ["EACCES", "Permission denied"],
    ["ENOTSOCK", "is not a socket"],
    ["ENAMETOOLONG", "too long"],
    ["EIO", "Cannot connect to ~/.whaleshark/server.sock (EIO)"],
  ])("%s gives unavailable with a message", (code, words) => {
    const { connection, last } = setup();
    last().events.failed({
      code,
      message: code === "ENAMETOOLONG" ? "The socket path is too long" : "something broke",
    });
    expect(connection.state.state).toBe("unavailable");
    expect(connection.state.state === "unavailable" && connection.state.message).toContain(words);
  });

  test.each([
    ["busy", "The server is busy: The server already has 256 connections"],
    ["protocol_error", "The server reported a protocol error: The server could not read"],
  ])(
    "bye with %s gives unavailable with a message, and the app keeps trying",
    async (reason, message) => {
      const { connection, last, sockets } = setup();
      last().hello();
      last().send({
        type: "bye",
        reason,
        message:
          reason === "busy"
            ? "The server already has 256 connections"
            : "The server could not read",
      });
      await settle();
      expect(connection.state).toMatchObject({ state: "unavailable", message });
      await vi.advanceTimersByTimeAsync(firstWaitMs);
      expect(sockets).toHaveLength(2);
    },
  );
});

describe("back-off", () => {
  /** Fails every attempt for the given time, and returns the waits between attempts. */
  async function waitsWhileFailing(
    context: ReturnType<typeof setup>,
    ms: number,
    fail = (socket: FakeSocket) => socket.events.failed({ code: "ENOENT", message: "gone" }),
  ) {
    const from = context.sockets.length - 1;
    fail(context.last());
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const count = context.sockets.length;
      await vi.advanceTimersByTimeAsync(10);
      if (context.sockets.length > count) fail(context.last());
    }
    const times = context.sockets.slice(from).map((socket) => socket.openedAt);
    return times.slice(1).map((time, index) => time - times[index]!);
  }

  test("waits 250 ms, doubling to 5 seconds", async () => {
    const context = setup();
    const waits = await waitsWhileFailing(context, 30_000);
    expect(waits.slice(0, 8)).toEqual([250, 500, 1000, 2000, 4000, 5000, 5000, 5000]);
  });

  test("a wait is shortened by at most 20% at random", () => {
    for (const failures of [1, 2, 3, 4, 5, 6, 10]) {
      const full = Math.min(firstWaitMs * 2 ** (failures - 1), longestWaitMs);
      for (const random of [0, 0.5, 0.999]) {
        const wait = backoffWait(failures, random);
        expect(wait).toBeLessThanOrEqual(full);
        expect(wait).toBeGreaterThanOrEqual(full * 0.8);
      }
    }
  });

  /** Fails the open attempt the given number of times, and waits for the next attempt. */
  async function failTimes(context: ReturnType<typeof setup>, times: number) {
    for (let failed = 0; failed < times; failed++) {
      const count = context.sockets.length;
      context.last().events.failed({ code: "ENOENT", message: "gone" });
      while (context.sockets.length === count) await vi.advanceTimersByTimeAsync(10);
    }
  }

  test("the waits reset after a connection stays open for 10 seconds", async () => {
    const context = setup();
    await failTimes(context, 4);
    context.last().hello();
    await vi.advanceTimersByTimeAsync(stableMs);
    const before = context.sockets.length;
    context.last().end();
    await vi.advanceTimersByTimeAsync(firstWaitMs);
    expect(context.sockets).toHaveLength(before + 1);
  });

  test("the waits do not reset after a connection that closes sooner", async () => {
    const context = setup();
    await failTimes(context, 4);
    context.last().hello();
    await vi.advanceTimersByTimeAsync(stableMs - 1);
    const before = context.sockets.length;
    context.last().end();
    // Four failures, then a fifth: the wait goes on doubling, to 4 seconds.
    await vi.advanceTimersByTimeAsync(4000 - 1);
    expect(context.sockets).toHaveLength(before);
    await vi.advanceTimersByTimeAsync(1);
    expect(context.sockets).toHaveLength(before + 1);
  });

  test("a lost connection keeps its state until the next attempt's outcome", async () => {
    const context = setup();
    context.last().hello();
    await vi.advanceTimersByTimeAsync(stableMs);
    context.last().end();
    expect(context.connection.state.state).toBe("connected");
    await vi.advanceTimersByTimeAsync(firstWaitMs);
    context.last().events.failed({ code: "EACCES", message: "denied" });
    expect(context.connection.state).toMatchObject({
      state: "unavailable",
      connectedBefore: true,
    });
  });

  test("try again attempts at once and resets the waits", async () => {
    const context = setup();
    await waitsWhileFailing(context, 8000);
    const before = context.sockets.length;
    context.connection.retry();
    expect(context.sockets).toHaveLength(before + 1);
    context.last().events.failed({ code: "ENOENT", message: "gone" });
    await vi.advanceTimersByTimeAsync(firstWaitMs);
    expect(context.sockets).toHaveLength(before + 2);
  });

  test("try again while an attempt is open makes no second attempt", () => {
    const context = setup();
    context.connection.retry();
    expect(context.sockets).toHaveLength(1);
  });

  test("incompatible retries only at 5 seconds", async () => {
    const context = setup();
    const incompatible = (socket: FakeSocket) => {
      socket.hello(protocolMajor + 1);
      socket.send({ type: "bye", reason: "incompatible", message: "No" });
    };
    const waits = await waitsWhileFailing(context, 21_000, incompatible);
    expect(waits).toEqual([5000, 5000, 5000, 5000]);
    expect(context.states.map((state) => state.state)).toEqual(["incompatible"]);
  });
});

describe("stopping", () => {
  test("bye with stopping gives not-running, a retry at 250 ms, and connection 2 on success", async () => {
    const context = setup();
    context.last().hello();
    await settle();
    // A connection shorter than 10 seconds, after failures, still retries at the shortest wait.
    context.last().send({ type: "bye", reason: "stopping", message: "The server is stopping" });
    expect(context.connection.state).toMatchObject({
      state: "not-running",
      connectedBefore: true,
    });
    await vi.advanceTimersByTimeAsync(firstWaitMs - 1);
    expect(context.sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(context.sockets).toHaveLength(2);
    context.last().hello();
    await settle();
    expect(context.connection.state).toMatchObject({ state: "connected", connection: 2 });
  });
});

describe("requests", () => {
  async function connected() {
    const context = setup();
    context.last().hello();
    await settle();
    return context;
  }

  test("a method not in the table, and invalid params, are answered without sending", async () => {
    const { connection, last } = await connected();
    expect(await connection.request("files.delete", {})).toEqual({
      outcome: "error",
      machine: "local",
      code: "unknown_method",
      message: "This app has no such method",
    });
    expect(await connection.request(42, {})).toMatchObject({ code: "unknown_method" });
    expect(await connection.request("__proto__", {})).toMatchObject({ code: "unknown_method" });
    expect(
      await connection.request("directory.subscribe", { cursor: { epoch: "", seq: -1 } }),
    ).toMatchObject({ outcome: "error", code: "invalid_params" });
    expect(await connection.request("ping", "not an object")).toMatchObject({
      code: "invalid_params",
    });
    expect(last().requests()).toEqual([]);
  });

  test("a request is sent and its result returned with the connection number", async () => {
    const { connection, last } = await connected();
    const outcome = connection.request("ping", {});
    await settle();
    const [request] = last().requests();
    expect(request).toMatchObject({ method: "ping", params: {} });
    last().send({ type: "reply", id: request!.id, result: {} });
    expect(await outcome).toEqual({
      outcome: "result",
      connection: 1,
      machine: "local",
      result: {},
    });
  });

  test("a server error is returned with its code and message", async () => {
    const { connection, last } = await connected();
    const outcome = connection.request("ping", {});
    await settle();
    const [request] = last().requests();
    last().send({
      type: "reply",
      id: request!.id,
      error: { code: "internal", message: "Broken" },
    });
    expect(await outcome).toEqual({
      outcome: "error",
      machine: "local",
      code: "internal",
      message: "Broken",
    });
  });

  test("a request with no connection gives not_connected", async () => {
    const { connection, last } = setup();
    expect(await connection.request("ping", {})).toEqual({
      outcome: "failure",
      machine: "local",
      reason: "not_connected",
    });
    last().events.failed({ code: "ENOENT", message: "gone" });
    expect(await connection.request("ping", {})).toMatchObject({ reason: "not_connected" });
  });

  test("a request cut by a lost connection gives connection_lost", async () => {
    const { connection, last } = await connected();
    const outcome = connection.request("ping", {});
    await settle();
    last().end();
    expect(await outcome).toEqual({
      outcome: "failure",
      machine: "local",
      reason: "connection_lost",
    });
    expect(await connection.request("ping", {})).toMatchObject({ reason: "not_connected" });
  });

  test("a request with no reply for 30 seconds gives timeout, and the connection stays open", async () => {
    const { connection, last } = await connected();
    const outcome = connection.request("ping", {});
    await vi.advanceTimersByTimeAsync(requestTimeoutMs);
    expect(await outcome).toEqual({ outcome: "failure", machine: "local", reason: "timeout" });
    expect(last().closed).toBe(false);
    expect(connection.state).toMatchObject({ state: "connected", connection: 1 });
    const next = connection.request("ping", {});
    await settle();
    last().send({ type: "reply", id: last().requests()[1]!.id, result: {} });
    expect(await next).toMatchObject({ outcome: "result" });
  });

  test("a request waits as long as its options ask, from the default up to the most", async () => {
    const { connection, last } = await connected();
    const slow = connection.request("ping", {}, { timeoutMs: 135_000 });
    await vi.advanceTimersByTimeAsync(requestTimeoutMs);
    last().send({ type: "reply", id: last().requests()[0]!.id, result: {} });
    expect(await slow).toMatchObject({ outcome: "result" });
    const late = connection.request("ping", {}, { timeoutMs: 135_000 });
    let outcome: unknown;
    void late.then((value) => (outcome = value));
    await vi.advanceTimersByTimeAsync(135_000 - 1);
    expect(outcome).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome).toEqual({ outcome: "failure", machine: "local", reason: "timeout" });
  });

  test("a time limit outside the range, or not a whole number, gives the default", async () => {
    const { connection } = await connected();
    for (const options of [
      { timeoutMs: requestTimeoutMs - 1 },
      { timeoutMs: maxRequestTimeoutMs + 1 },
      { timeoutMs: 60_000.5 },
      { timeoutMs: "60000" },
      "60000",
      null,
    ]) {
      const outcome = connection.request("ping", {}, options);
      await vi.advanceTimersByTimeAsync(requestTimeoutMs);
      expect(await outcome).toEqual({ outcome: "failure", machine: "local", reason: "timeout" });
    }
  });

  test("a late reply to a request that timed out is ignored", async () => {
    const { connection, last } = await connected();
    const outcome = connection.request("ping", {});
    await vi.advanceTimersByTimeAsync(requestTimeoutMs);
    expect(await outcome).toEqual({ outcome: "failure", machine: "local", reason: "timeout" });
    last().send({ type: "reply", id: last().requests()[0]!.id, result: {} });
    await settle();
    expect(connection.state).toMatchObject({ state: "connected", connection: 1 });
    expect(last().closed).toBe(false);
  });

  test("past 100 requests that timed out and still wait, the connection closes and reconnects", async () => {
    const { connection, last, sockets } = await connected();
    // Replies that come late free their place.
    const late = connection.request("ping", {});
    await vi.advanceTimersByTimeAsync(requestTimeoutMs);
    await late;
    last().send({ type: "reply", id: last().requests()[0]!.id, result: {} });
    const outcomes = Array.from({ length: maxTimedOutRequests }, () =>
      connection.request("ping", {}),
    );
    await vi.advanceTimersByTimeAsync(requestTimeoutMs);
    expect(await Promise.all(outcomes)).toHaveLength(maxTimedOutRequests);
    expect(last().closed).toBe(false);
    const one = connection.request("ping", {});
    await vi.advanceTimersByTimeAsync(requestTimeoutMs);
    expect(await one).toEqual({ outcome: "failure", machine: "local", reason: "timeout" });
    expect(last().closed).toBe(true);
    await vi.advanceTimersByTimeAsync(firstWaitMs);
    expect(sockets).toHaveLength(2);
  });

  test("closing on quit closes the socket at once and drops waiting requests", async () => {
    const { connection, last, sockets } = await connected();
    const outcome = connection.request("ping", {});
    await settle();
    connection.close();
    expect(last().closed).toBe(true);
    expect(await outcome).toMatchObject({ reason: "connection_lost" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets).toHaveLength(1);
  });
});

describe("a slow page", () => {
  function changed(previous: number, name = "host", count = 1) {
    return {
      type: "event" as const,
      name: "directory.changed",
      data: {
        epoch: "e",
        previous,
        seq: previous + 1,
        entities: Array.from({ length: count }, (_, index) => ({
          kind: "machine",
          id: `m${index}`,
          seq: previous + 1,
          data: { name },
        })),
      },
    };
  }

  test("late events from a failed carrier cannot reach its replacement", async () => {
    const { connection, last, events } = setup();
    const old = last();
    old.hello();
    await settle();
    old.events.failed({ message: "gone", code: "ENOENT" });
    connection.retry();
    last().hello();
    await settle();
    old.events.data(encodeDataFrame(maxUploadTransfer + 1, Uint8Array.of(1)));
    old.send(changed(0, "old"));
    last().send(changed(0, "new"));
    expect(events).toEqual([
      { machine: "local", connection: 2, name: "directory.changed", data: changed(0, "new").data },
    ]);
  });

  test("events reach the page with their connection number", async () => {
    const { last, events } = setup();
    last().hello();
    await settle();
    last().send(changed(0), { type: "event", name: "unknown.event", data: {} });
    const { name, data } = changed(0);
    expect(events).toEqual([{ machine: "local", connection: 1, name, data }]);
  });

  test("past 1,000 unacknowledged events, forwarding stops and the connection closes", async () => {
    const { connection, last, events, sockets } = setup();
    last().hello();
    await settle();
    for (let seq = 0; seq < maxUnackedEvents + 50; seq++) last().send(changed(seq));
    expect(events).toHaveLength(maxUnackedEvents);
    expect(connection.unacknowledged.events).toBe(maxUnackedEvents);
    expect(last().closed).toBe(true);
    // The page catches up, and the next connection forwards again.
    connection.acknowledge(maxUnackedEvents);
    expect(connection.unacknowledged).toEqual({ events: 0, bytes: 0 });
    await vi.advanceTimersByTimeAsync(firstWaitMs);
    expect(sockets).toHaveLength(2);
    last().hello();
    await settle();
    last().send(changed(0));
    expect(events.at(-1)).toMatchObject({ connection: 2 });
  });

  test("an empty queue admits one event larger than 8 MiB", async () => {
    const { connection, last, events } = setup();
    last().hello();
    await settle();
    last().send(changed(0, "🐋".repeat(250), 8000));
    expect(connection.unacknowledged.bytes).toBeGreaterThan(maxUnackedBytes);
    expect(events).toHaveLength(1);
    expect(last().closed).toBe(false);
    last().send(changed(1));
    expect(last().closed).toBe(true);
    expect(events).toHaveLength(1);
  });

  test("past 8 MiB of unacknowledged events, forwarding stops, and the memory held stays bounded", async () => {
    const { connection, last, events } = setup();
    last().hello();
    await settle();
    const name = "🐋".repeat(250);
    let seq = 0;
    // Each event holds about 10 KB, so the bytes reach their limit before the count does.
    while (!last().closed) last().send(changed(seq++, name, 10));
    const { bytes, events: held } = connection.unacknowledged;
    expect(bytes).toBeLessThanOrEqual(maxUnackedBytes);
    expect(held).toBe(events.length);
    expect(held).toBeLessThan(maxUnackedEvents);
  });

  test("acknowledgements that are not a positive count are ignored, and a page reload forgets what it held", async () => {
    const { connection, last } = setup();
    last().hello();
    await settle();
    last().send(changed(0), changed(1));
    for (const count of [0, -1, 1.5, "1", null, Number.NaN]) connection.acknowledge(count);
    expect(connection.unacknowledged.events).toBe(2);
    connection.acknowledge(10);
    expect(connection.unacknowledged.events).toBe(0);
    last().send(changed(2));
    connection.pageReset();
    expect(connection.unacknowledged).toEqual({ events: 0, bytes: 0 });
  });
});

describe("uploads", () => {
  const params = { name: "notes.txt", size: 1 };

  async function start() {
    const { connection, last } = setup();
    const socket = last();
    socket.hello();
    await settle();
    return { connection, socket };
  }

  test("the largest allowed file travels in order on the transfer named in the request", async () => {
    const { connection, socket } = await start();
    const bytes = new Uint8Array(maxFileBytes);
    bytes[0] = 1;
    bytes[maxFileBytes - 1] = 2;
    const file = { ...params, size: bytes.length };
    const reply = connection.upload(file, bytes.buffer, 1, "local");
    const request = socket.requests()[0]!;
    const { transfer } = attachmentsUploadParamsSchema.parse(request.params);
    expect(request).toMatchObject({ method: "attachments.upload", params: { ...file, transfer } });
    expect(transfer).toBeGreaterThan(0);
    expect(transfer).toBeLessThan(2 ** 31);
    expect(socket.frames.every((frame) => frame.transfer === transfer)).toBe(true);
    expect(Buffer.concat(socket.frames.map(({ data }) => data)).equals(bytes)).toBe(true);
    const attachment = { ...file, id: "a1", kind: "file", mediaType: null };
    socket.send({ type: "reply", id: request.id, result: { attachment } });
    expect(await reply).toEqual({
      outcome: "result",
      machine: "local",
      connection: 1,
      result: { attachment },
    });
  });

  test("a fifth upload sends nothing until one finishes", async () => {
    const { connection, socket } = await start();
    const upload = (id: number) => connection.upload(params, new ArrayBuffer(1), id, "local");
    const replies = [1, 2, 3, 4].map(upload);
    expect(await upload(5)).toMatchObject({ outcome: "error", code: "too_many_uploads" });
    expect(socket.requests()).toHaveLength(4);
    expect(socket.frames).toHaveLength(4);
    socket.send({
      type: "reply",
      id: socket.requests()[0]!.id,
      error: { code: "storage_full", message: "No room" },
    });
    expect(await replies[0]).toMatchObject({
      outcome: "error",
      code: "storage_full",
      message: "No room",
    });
    replies.push(upload(6));
    expect(socket.requests()).toHaveLength(5);
    connection.close();
    expect((await Promise.all(replies)).slice(1)).toEqual(
      Array(4).fill({ outcome: "failure", machine: "local", reason: "connection_lost" }),
    );
  });

  test("an upload waits for the carrier to drain and dropping it stops further frames", async () => {
    const { connection, socket } = await start();
    socket.unsent = maxUploadUnsentBytes;
    const upload = (id: number) =>
      connection.upload(params, new Uint8Array([id]).buffer, id, "local");
    const first = upload(1);
    const second = upload(2);
    expect(socket.requests()).toHaveLength(2);
    expect(socket.frames).toHaveLength(0);
    connection.dropUpload(1, "local");
    connection.dropUpload(2, "other");
    expect(await first).toMatchObject({ outcome: "failure" });
    socket.unsent = 0;
    socket.events.drained!();
    await settle();
    expect(socket.frames.map(({ data }) => [...data])).toEqual([[2]]);
    connection.pageReset();
    expect(await second).toMatchObject({ outcome: "failure" });
  });

  test("a stalled upload times out and cannot resume on drain", async () => {
    const { connection, socket } = await start();
    socket.unsent = maxUploadUnsentBytes;
    const reply = connection.upload(params, new ArrayBuffer(1), 1, "local");
    await vi.advanceTimersByTimeAsync(uploadTimeLimitMs);
    expect(await reply).toMatchObject({ outcome: "failure", reason: "timeout" });
    socket.unsent = 0;
    socket.events.drained!();
    await settle();
    expect(socket.frames).toHaveLength(0);
  });

  test("rejects bad metadata, mismatched bytes, oversized files and duplicate calls before writing", async () => {
    const { connection, socket } = await start();
    const bytes = new ArrayBuffer(1);
    const reply = connection.upload(params, bytes, 1, "local");
    const tooBig = maxFileBytes + 1;
    for (const refused of [
      connection.upload(params, bytes, 1, "local"),
      connection.upload(params, bytes, {}, "local"),
      connection.upload(params, bytes, 1.5, "local"),
      connection.upload({ ...params, name: false }, bytes, 2, "local"),
      connection.upload(params, new ArrayBuffer(2), 2, "local"),
      connection.upload(params, { byteLength: 1 }, 2, "local"),
      connection.upload({ ...params, size: tooBig }, new ArrayBuffer(tooBig), 2, "local"),
    ])
      expect(await refused).toMatchObject({ outcome: "error", code: "invalid_params" });
    expect(socket.requests()).toHaveLength(1);
    expect(socket.frames).toHaveLength(1);
    socket.end();
    expect(await reply).toMatchObject({ outcome: "failure", reason: "connection_lost" });
    expect(await connection.upload(params, bytes, 2, "local")).toMatchObject({
      outcome: "failure",
      reason: "not_connected",
    });
  });
});

describe("a page's dictation", () => {
  const result = { dictation: "voice", model: "nano", liveText: false };
  async function begin() {
    const { connection, last } = setup();
    last().hello();
    await settle();
    const params = { project: "p".repeat(200), agent: "a".repeat(64) };
    const reply = connection.request("dictation.begin", { ...params, extra: true });
    const socket = last();
    expect(socket.requests()[0]?.params).toEqual(params);
    const answer = () => socket.send({ type: "reply", id: socket.requests()[0]!.id, result });
    const cancellations = () =>
      socket
        .requests()
        .filter((r) => r.method === "dictation.cancel")
        .map((r) => r.params);
    return { connection, reply, answer, cancellations, socket };
  }
  test("a successful begin after timeout is cancelled on its original socket", async () => {
    const { reply, answer, cancellations } = await begin();
    await vi.advanceTimersByTimeAsync(30000);
    expect(await reply).toMatchObject({ outcome: "failure", reason: "timeout" });
    answer();
    await settle();
    expect(cancellations()).toEqual([{ dictation: "voice" }]);
  });
  test.each(["reset", "switch"])("%s cancels an active dictation once", async (action) => {
    const { connection, reply, answer, cancellations } = await begin();
    answer();
    expect(await reply).toMatchObject({ outcome: "result", result });
    if (action === "switch") connection.attachPage(undefined);
    else connection.pageReset();
    await settle();
    expect(cancellations()).toEqual([{ dictation: "voice" }]);
    connection.pageReset();
    expect(cancellations()).toHaveLength(1);
  });
  test("a page reset while opening cancels a late result even if the page is the same", async () => {
    const { connection, answer, cancellations, reply } = await begin();
    connection.pageReset();
    answer();
    await settle();
    expect(cancellations()).toEqual([{ dictation: "voice" }]);
    expect(await reply).toMatchObject({ outcome: "failure", reason: "connection_lost" });
  });
  test.each([true, false])(
    "a reset leaves an already ended dictation alone, same read %s",
    async (sameRead) => {
      const { socket, connection, answer, cancellations, reply } = await begin();
      answer();
      if (!sameRead) await reply;
      socket.send({
        type: "event",
        name: "dictation.ended",
        data: { dictation: "voice", reason: "finished", message: null },
      });
      await reply;
      connection.pageReset();
      expect(cancellations()).toEqual([]);
    },
  );
});

test("data and events arrive in order, count once and hold only their own bytes", async () => {
  const { connection, last, events } = setup();
  last().hello();
  await settle();
  const transfer = maxUploadTransfer + 1;
  const data = Uint8Array.of(1, 2, 3);
  last().events.data(encodeDataFrame(transfer, data));
  last().send({
    type: "event",
    name: "terminals.resync",
    data: { transfer, offset: 3, snapshotBytes: 1 },
  });
  last().events.data(encodeDataFrame(transfer, data.subarray(1)));
  expect(events).toMatchObject([
    { kind: "data", machine: "local", connection: 1, transfer, bytes: data },
    { name: "terminals.resync" },
    { kind: "data", transfer, bytes: data.subarray(1) },
  ]);
  expect(events[0]?.kind === "data" && events[0].bytes.buffer.byteLength).toBe(3);
  connection.acknowledge(2);
  expect(connection.unacknowledged).toEqual({ events: 1, bytes: 2 });
  connection.acknowledge(1);
  for (let i = 0; i < 8; i++)
    last().events.data(encodeDataFrame(transfer, new Uint8Array(maxDataBytes)));
  expect(connection.unacknowledged).toEqual({ events: 8, bytes: maxUnackedBytes });
  expect(last().closed).toBe(false);
  last().events.data(encodeDataFrame(transfer, Uint8Array.of(1)));
  expect(last().closed).toBe(true);
});
test.each(["reload", "switch"])(
  "%s releases even a pending transfer on its original connection",
  async (action) => {
    const { connection, last } = setup();
    last().hello();
    await settle();
    const transfer = maxUploadTransfer + 1;
    const params = { transfer, terminal: "one" };
    const first = connection.request("terminals.attach", params);
    if (action === "reload") connection.pageReset();
    else connection.cancelTransfers();
    expect(last().requests()).toMatchObject([
      { method: "terminals.attach", params },
      { method: "terminals.detach", params: { transfer } },
    ]);
    connection.pageReset();
    last().events.data(encodeDataFrame(transfer, Uint8Array.of(1)));
    last().send({
      type: "event",
      name: "terminals.resync",
      data: { transfer, offset: 0, snapshotBytes: 1 },
    });
    expect(connection.unacknowledged).toEqual({ events: 0, bytes: 0 });
    expect(last().requests()).toMatchObject([
      { method: "terminals.attach", params },
      { method: "terminals.detach", params: { transfer } },
    ]);
    expect(await connection.request("terminals.attach", params)).toMatchObject({
      outcome: "error",
    });
    expect(
      await connection.request(
        "terminals.input",
        { terminal: "one", data: "x" },
        { connection: 2 },
      ),
    ).toMatchObject({ reason: "connection_lost" });
    expect(last().requests()).toHaveLength(2);
    connection.close();
    expect(await first).toMatchObject({ outcome: "failure" });
  },
);

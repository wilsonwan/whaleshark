import {
  encodeDataFrame,
  maxDataBytes,
  maxUploadTransfer,
  attachmentsUploadParamsSchema,
  maxFileBytes,
  maxUploadUnsentBytes,
  protocolMajor,
  supportedFeatures,
  methodExamples,
  sessionMoveMethods,
  webhookMethods,
  uploadTimeLimitMs,
  type VisualCheckResult,
} from "@whaleshark/protocol";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import {
  firstWaitMs,
  helloTimeoutMs,
  maxUnackedBytes,
  maxRequestTimeoutMs,
  maxTimedOutRequests,
  maxUnackedEvents,
  requestTimeoutMs,
  restartLimitMs,
  ServerConnection,
  stableMs,
  type ServerEvent,
} from "./server-connection";
import { FakeSocket } from "./fake-socket";
import type { DrawVisual } from "./page-drawing";
import type { ConnectionState } from "./server-state";

function setup({
  random = () => 0,
  drawVisual,
  isThroughHub = false,
}: { random?: () => number; drawVisual?: DrawVisual; isThroughHub?: boolean } = {}) {
  const sockets: FakeSocket[] = [];
  const states: ConnectionState[] = [];
  const events: ServerEvent[] = [];
  const log: string[] = [];
  const connection = new ServerConnection({
    socket: "~/.whaleshark/server.sock",
    app: { name: "whaleshark-desktop", version: "0.0.0" },
    random,
    drawVisual,
    openBrowser: vi.fn(),
    log: (line) => log.push(line),
    openCarrier: (carrierEvents) => {
      const socket = new FakeSocket(carrierEvents);
      sockets.push(socket);
      return {
        write: (bytes) => socket.write(bytes),
        unsentBytes: () => socket.unsent,
        isThroughHub,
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

const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("hello and states", () => {
  test("knows how far the clock of the server is ahead", async () => {
    const { connection, last } = setup();
    last().hello(protocolMajor, "2.0.0", [], Date.now() + 90_000);
    await settle();
    expect(connection.state).toMatchObject({ state: "connected", clockAhead: 90_000 });
  });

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
      features: [
        ...supportedFeatures.filter((name) => name !== "mission-restart"),
        "portForwardStreams",
        "portForwardFamily",
        "phoneDoor",
        "hub-reach",
        "clientRequests",
        "browserActions",
        "browserFilm",
        "browserPreview",
        "grown-items",
      ],
      app: { name: "whaleshark-desktop", version: "0.0.0" },
    });
  });

  test("the server alone announces coordinator restart", async () => {
    const { connection, last } = setup();
    last().hello(protocolMajor, "2.0.0", ["mission-restart"]);
    await settle();
    expect(connection.state).toMatchObject({ state: "connected", features: ["mission-restart"] });
  });

  test("a check of a visual reads the page on the same connection and draws it", async () => {
    const drawn: VisualCheckResult = {
      state: "blocked",
      scheme: "dark",
      errors: [],
      moreErrors: 0,
    };
    const drawVisual = vi.fn<DrawVisual>(async () => drawn);
    const { last } = setup({ drawVisual });
    last().hello(undefined, undefined, ["visualChecks"]);
    await settle();
    const wanted = { width: 360, pictureHeight: 1200, scheme: "dark" } as const;
    const params = { session: "s", page: "p", ...wanted };
    last().send({ type: "request", id: 0, method: "visual.check", params });
    await settle();
    const read = last().requests().at(-1)!;
    expect(read).toMatchObject({ method: "pages.read", params: { session: "s", page: "p" } });
    const facts = { id: "p", title: "Plan", size: 2, createdAt: 1, updatedAt: 1, removed: false };
    last().send({ type: "reply", id: read.id, result: { page: facts, html: "ok" } });
    await settle();
    expect(drawVisual).toHaveBeenCalledExactlyOnceWith("ok", wanted, expect.any(AbortSignal));
    expect(last().received.at(-1)).toEqual({ type: "reply", id: 0, result: drawn });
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
    expect(last().received.at(-1)).toMatchObject({ type: "bye", reason: "incompatible" });
    expect(last().closed).toBe(true);
  });
});

describe("a computer that is off", () => {
  const silent = {
    message: "Connection timed out",
    outcome: { state: "unavailable", message: "Connection timed out" },
    isSilent: true,
  } as const;
  const off = { state: "unavailable", isOffline: true, connectedBefore: false };

  test("is not tried again by itself, but when the window comes back or the person asks", async () => {
    const { connection, sockets, last } = setup();
    last().events.failed(silent);
    expect(connection.state).not.toHaveProperty("isOffline");
    await vi.advanceTimersByTimeAsync(1_000);
    last().events.failed(silent);
    expect(connection.state).toMatchObject(off);
    const tried = sockets.length;
    await vi.advanceTimersByTimeAsync(86_400_000);
    expect(sockets).toHaveLength(tried);

    connection.check(false);
    expect(sockets).toHaveLength(tried + 1);
    last().events.failed(silent);
    expect(connection.state).toMatchObject(off);
    connection.check(true);
    connection.check(true);
    await vi.advanceTimersByTimeAsync(86_400_000);
    expect(sockets).toHaveLength(tried + 2);
    last().events.failed(silent);

    connection.retry("person");
    last().hello();
    await settle();
    expect(connection.state.state).toBe("connected");
  });

  test("is on when it refuses, so the app keeps trying", async () => {
    const { connection, sockets, last } = setup();
    for (let i = 0; i < 6; i++) {
      last().events.failed(i % 2 ? { ...silent, isSilent: false } : silent);
      expect(connection.state).not.toHaveProperty("isOffline");
      await vi.advanceTimersByTimeAsync(5_000);
    }
    expect(sockets).toHaveLength(7);
  });

  test("has two minutes to restart after a connection was lost", async () => {
    const { connection, last } = setup();
    last().hello();
    await settle();
    last().events.closed();
    await settle();
    for (let waited = 0; waited < restartLimitMs - 10_000; waited += 5_000) {
      await vi.advanceTimersByTimeAsync(5_000);
      last().events.failed(silent);
      expect(connection.state).not.toHaveProperty("isOffline");
    }
    await vi.advanceTimersByTimeAsync(5_000);
    last().events.failed(silent);
    await vi.advanceTimersByTimeAsync(5_000);
    last().events.failed(silent);
    expect(connection.state).toMatchObject(off);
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
    connection.retry();
    last().events.failed({ message: "Something at /home/someone failed" });
    expect(connection.state).toMatchObject({
      message: "Cannot connect to ~/.whaleshark/server.sock",
    });
  });

  test.each([
    ["EACCES", "Permission denied"],
    ["ENOTSOCK", "is not a socket"],
    ["ENAMETOOLONG", "too long"],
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
});

describe("stopping", () => {
  test("bye with stopping gives not-running, a retry at 250 ms, and connection 2 on success", async () => {
    const context = setup();
    context.last().hello();
    await settle();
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

  test("the desktop sends move and webhook requests and reads their replies", async () => {
    const { connection, last } = await connected();
    const specs = { ...sessionMoveMethods, ...webhookMethods };
    for (const method of Object.keys(specs) as (keyof typeof specs)[]) {
      const example = methodExamples[method];
      const request = connection.request(method, example.params[0]);
      await settle();
      const sent = last().requests().at(-1)!;
      expect(sent).toMatchObject({ method, params: example.params[0] });
      last().send({
        type: "reply",
        id: sent.id,
        result: specs[method].result.parse(example.result[0]),
      });
      expect(await request).toMatchObject({
        outcome: "result",
        result: specs[method].result.parse(example.result[0]),
      });
    }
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

  test("past 100 requests that timed out and still wait, the connection closes and reconnects", async () => {
    const { connection, last, sockets } = await connected();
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

  test("a directory.changed it cannot read is dropped, the connection stays and the directory is read again", async () => {
    const { connection, last, events } = setup();
    last().hello();
    await settle();
    const before = last().requests().length;
    last().send({ type: "event", name: "directory.changed", data: { previous: 0, seq: 1 } });
    await settle();
    expect(last().closed).toBe(false);
    expect(events).toEqual([]);
    expect(
      last()
        .requests()
        .slice(before)
        .map((request) => request.method),
    ).toEqual(["directory.subscribe"]);
    expect(connection.state.state).toBe("connected");
  });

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

  test("past 1,000 unacknowledged events, forwarding stops and the connection closes", async () => {
    const { connection, last, events, sockets } = setup();
    last().hello();
    await settle();
    for (let seq = 0; seq < maxUnackedEvents + 50; seq++) last().send(changed(seq));
    expect(events).toHaveLength(maxUnackedEvents);
    expect(connection.unacknowledged.events).toBe(maxUnackedEvents);
    expect(last().closed).toBe(true);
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

describe("what this app cannot read", () => {
  const machine = (id: string, name: unknown, seq = 1) => ({
    kind: "machine",
    id,
    seq,
    data: { name },
  });
  const change = (previous: number, ...entities: unknown[]) => ({
    type: "event" as const,
    name: "directory.changed",
    data: { epoch: "e", previous, seq: previous + 1, entities },
  });
  const flagged = (states: ConnectionState[]) =>
    states.filter((state) => state.state === "connected" && state.dropped);

  test("an unreadable event flags the connection once, keeps it up, and a later readable event still applies", async () => {
    const { connection, last, states, events, log } = setup();
    last().hello();
    await settle();
    last().send(
      { type: "event", name: "directory.changed", data: { previous: 0, seq: 1 } },
      { type: "event", name: "directory.changed", data: { previous: 0, seq: 1 } },
    );
    await settle();
    expect(flagged(states)).toEqual([{ ...connection.state, dropped: true }]);
    expect(connection.state).toMatchObject({ state: "connected", connection: 1, dropped: true });
    expect(last().closed).toBe(false);
    expect(
      log.filter((line) => line.includes("Dropped an event this app cannot read")),
    ).toHaveLength(2);
    last().send(change(0, machine("m1", "host")));
    expect(events).toEqual([
      {
        machine: "local",
        connection: 1,
        name: "directory.changed",
        data: change(0, machine("m1", "host")).data,
      },
    ]);
  });

  test("an unreadable entity in a change flags the connection once, and the rest of the change applies", async () => {
    const { connection, last, states, events, log } = setup();
    last().hello();
    await settle();
    last().send(
      change(0, machine("m1", ""), machine("m2", "host")),
      change(1, machine("m1", 42, 2)),
    );
    await settle();
    expect(flagged(states)).toHaveLength(1);
    expect(last().closed).toBe(false);
    expect(
      log.filter((line) => line.includes("Left out 1 directory entity this app cannot read")),
    ).toHaveLength(2);
    expect(events.map((event) => event.kind ?? "event")).toEqual(["event", "event"]);
    expect(events[0]).toMatchObject({ connection: 1, data: { entities: [machine("m2", "host")] } });
    last().send(change(2, machine("m1", "host", 3)));
    expect(events.at(-1)).toMatchObject({ data: { entities: [machine("m1", "host", 3)] } });
    expect(connection.state).toMatchObject({ state: "connected", dropped: true });
  });

  test("an unreadable entity in the directory a connection subscribes to flags it, and the next connection starts unflagged", async () => {
    const { connection, last, states } = setup();
    last().hello();
    await settle();
    const subscribed = connection.request("directory.subscribe", {});
    await settle();
    const subscribe = last()
      .requests()
      .find((request) => request.method === "directory.subscribe")!;
    last().send({
      type: "reply",
      id: subscribe.id,
      result: {
        epoch: "e",
        seq: 1,
        reset: true,
        entities: [machine("m1", ""), machine("m2", "host")],
      },
    });
    expect(await subscribed).toMatchObject({
      outcome: "result",
      result: { entities: [machine("m2", "host")] },
    });
    expect(connection.state).toMatchObject({ state: "connected", connection: 1, dropped: true });
    expect(last().closed).toBe(false);
    last().events.failed({ message: "gone", code: "ENOENT" });
    connection.retry();
    last().hello();
    await settle();
    expect(connection.state).toMatchObject({ state: "connected", connection: 2 });
    expect(connection.state).not.toHaveProperty("dropped");
    last().send(change(0, machine("m1", "")));
    await settle();
    expect(connection.state).toMatchObject({ state: "connected", connection: 2, dropped: true });
    expect(flagged(states).map((state) => state.state === "connected" && state.connection)).toEqual(
      [1, 2],
    );
  });
});

describe("uploads", () => {
  const params = { name: "notes.txt", size: 1 };

  async function start(features: string[] = []) {
    const { connection, last } = setup();
    const socket = last();
    socket.hello(undefined, undefined, features);
    await settle();
    return { connection, socket };
  }

  test.each([true, false])("recording uploads with audio support %s", async (supported) => {
    const { connection, socket } = await start(supported ? ["audio-attachments"] : []);
    const file = { name: "Recording.wav", size: 1, audio: true };
    const bytes = Uint8Array.of(1);
    for (const data of [bytes.buffer, async () => bytes]) {
      const reply = connection.upload(file, data, 1, "local");
      await settle();
      const request = socket.requests().at(-1)!;
      expect(request.params).toEqual({
        name: file.name,
        size: file.size,
        transfer: expect.any(Number) as number,
        ...(supported && { audio: true }),
      });
      const attachment = {
        id: "a1",
        name: file.name,
        size: file.size,
        ...(supported
          ? { kind: "audio", mediaType: "audio/wav", durationMs: 1000 }
          : { kind: "file", mediaType: null }),
      };
      socket.send({ type: "reply", id: request.id, result: { attachment } });
      expect(await reply).toMatchObject({ outcome: "result", result: { attachment } });
    }
  });

  test("an unreadable upload drops just its own request", async () => {
    const { connection, socket } = await start();
    const read = vi.fn(async () => new Uint8Array());
    expect(await connection.upload(params, read, 1, "local")).toMatchObject({
      outcome: "error",
      message: "The file could not be read. Attach it again.",
    });
    expect(read).toHaveBeenCalledWith(0, 1);
    expect(socket.frames).toHaveLength(0);
    const reply = connection.upload(params, async () => Uint8Array.of(5), 2, "local");
    await settle();
    expect(socket.frames[0]!.data[0]).toBe(5);
    const attachment = { ...params, id: "a1", kind: "file", mediaType: null };
    socket.send({ type: "reply", id: socket.requests().at(-1)!.id, result: { attachment } });
    expect(await reply).toMatchObject({ outcome: "result" });
  });

  test("the bridge refuses a file over the older limit before reading it", async () => {
    const { connection, socket } = await start();
    const size = 20 * 1024 * 1024 + 1;
    const result = await connection.upload(
      { ...params, size },
      () => Promise.reject(new Error("Unexpected read")),
      1,
      "local",
    );
    expect(result).toMatchObject({ outcome: "error", code: "invalid_params" });
    expect(socket.requests()).toHaveLength(0);
  });

  test("the largest allowed file travels in order on the transfer named in the request", async () => {
    const { connection, socket } = await start(["large-attachments"]);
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
      machine: "local",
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
    const { connection, socket } = await start(["cancel-upload"]);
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
    const { transfer } = attachmentsUploadParamsSchema.parse(socket.requests()[0]!.params);
    expect(socket.requests().slice(2)).toMatchObject([
      { method: "attachments.cancelUpload", params: { transfer } },
    ]);
    socket.unsent = 0;
    socket.events.drained!();
    await settle();
    expect(socket.frames.map(({ data }) => [...data])).toEqual([[2]]);
    connection.pageReset();
    expect(await second).toMatchObject({ outcome: "failure" });
    expect(socket.requests()).toHaveLength(3);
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
  test("a page of another computer cancels an active dictation once", async () => {
    const { connection, reply, answer, cancellations } = await begin();
    answer();
    expect(await reply).toMatchObject({ outcome: "result", result });
    connection.attachPage(undefined);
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
test("a switch releases even a pending transfer on its original connection", async () => {
  const { connection, last } = setup();
  last().hello();
  await settle();
  const transfer = maxUploadTransfer + 1;
  const params = { transfer, terminal: "one" };
  const first = connection.request("terminals.attach", params);
  connection.cancelTransfers();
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
    await connection.request("terminals.input", { terminal: "one", data: "x" }, { connection: 2 }),
  ).toMatchObject({ reason: "connection_lost" });
  expect(last().requests()).toHaveLength(2);
  connection.close();
  expect(await first).toMatchObject({ outcome: "failure" });
});

test("a destructive phone request stays on the connection that confirmed it", async () => {
  const { connection, last } = setup();
  last().hello();
  await settle();
  for (const [method, params] of [
    ["phones.remove", { id: "0".repeat(32) }],
    ["phones.signOutOthers", {}],
  ]) {
    expect(await connection.request(method, params, { connection: 2 })).toMatchObject({
      outcome: "failure",
      reason: "connection_lost",
    });
  }
  expect(last().requests()).toHaveLength(0);
  connection.close();
});

test("the page answers only on the transfer of a device, and a new page leaves the devices", async () => {
  const { connection, last } = setup();
  last().hello();
  await settle();
  const [device, terminal] = [maxUploadTransfer + 1, maxUploadTransfer + 2];
  const bytes = Uint8Array.of(1, 0, 0, 0, 9);
  void connection.request("devices.list", { watch: true });
  void connection.request("terminals.attach", { terminal: "one", transfer: terminal });
  const attach = { device: "emulator-5554", transfer: device, quality: "high" };
  void connection.request("devices.attach", attach);
  connection.sendData(terminal, bytes, "local");
  connection.sendData(device, bytes, "other");
  connection.sendData(device, new Uint8Array(100_000), "local");
  connection.sendData(device, "text", "local");
  connection.sendData(device, bytes, "local");
  expect(last().frames).toEqual([{ transfer: device, data: bytes }]);

  connection.pageReset();
  expect(
    last()
      .requests()
      .slice(3)
      .map(({ method, params }) => [method, params]),
  ).toEqual([
    ["terminals.detach", { transfer: terminal }],
    ["devices.detach", { transfer: device }],
    ["devices.unwatch", {}],
  ]);
  connection.sendData(device, bytes, "local");
  expect(last().frames).toHaveLength(1);
});

test("the transfer of a device that ended is free again", async () => {
  const { connection, last } = setup();
  last().hello();
  await settle();
  const transfer = maxUploadTransfer + 1;
  const attach = { device: "emulator-5554", transfer, quality: "high" };
  void connection.request("devices.attach", attach);
  last().send({ type: "event", name: "devices.ended", data: { transfer, reason: "gone" } });
  connection.sendData(transfer, Uint8Array.of(2), "local");
  expect(last().frames).toEqual([]);
  void connection.request("devices.attach", attach);
  expect(last().requests()).toHaveLength(2);
});

describe("the record of the app's side", () => {
  const added = (socket: FakeSocket) =>
    socket
      .requests()
      .flatMap(({ method, params }) =>
        method === "record.add"
          ? (params as { entries: Record<string, unknown>[] }).entries.map(
              ({ operation, step, error }) => [operation, step, error].filter(Boolean).join(" "),
            )
          : [],
      );

  test("failed connections are kept, and handed over with the one that worked", async () => {
    const { last, sockets } = setup();
    last().events.failed({ code: "ECONNREFUSED", message: "" });
    await vi.advanceTimersByTimeAsync(firstWaitMs);
    last().accept();
    await vi.advanceTimersByTimeAsync(helloTimeoutMs + 2 * firstWaitMs);
    expect(sockets).toHaveLength(3);
    last().hello(protocolMajor, "2.0.0", ["record"]);
    await settle();
    expect(added(last())).toEqual([
      "app_step attach not_running",
      "app_connect not_running",
      "app_step attach",
      "app_step hello timeout",
      "app_connect timeout",
      "app_step attach",
      "app_step hello",
      "app_connect",
    ]);
  });

  test("a connection through the hub says so", async () => {
    const { last } = setup({ isThroughHub: true });
    last().hello(protocolMajor, "2.0.0", ["record"]);
    await settle();
    const [request] = last().requests();
    const { entries } = request!.params as { entries: Record<string, unknown>[] };
    expect(entries.map(({ throughHub }) => throughHub)).toEqual([undefined, undefined, true]);
  });

  test("a server that takes none is not asked, and a later one gets it", async () => {
    const { last } = setup();
    last().hello();
    await settle();
    expect(last().requests()).toEqual([]);
    last().end();
    await vi.advanceTimersByTimeAsync(firstWaitMs);
    last().hello(protocolMajor, "2.0.0", ["record"]);
    await settle();
    expect(added(last()).filter((name) => name === "app_connect")).toHaveLength(2);
  });

  test("a request carries the trace of the page, and nothing else in its place", async () => {
    const { connection, last } = setup();
    last().hello();
    await settle();
    const trace = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
    void connection.request("ping", {}, { trace });
    void connection.request("ping", {}, { trace: "zebrafish" });
    expect(last().requests()).toEqual([
      expect.objectContaining({ method: "ping", trace }),
      expect.not.objectContaining({ trace: expect.anything() as unknown }),
    ]);
  });
});

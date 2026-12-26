import { expect, test } from "vite-plus/test";
import { ClientConnection, type ClientOptions } from "./client.ts";
import {
  decodeStreamFrame,
  encodeStreamControl,
  encodeStreamData,
  type StreamFrame,
} from "./forward-frames.ts";
import { ForwardStreams, nextStreamNumber, type ForwardEndpoint } from "./forward-streams.ts";
import { encodeDataFrame, encodeFrame, FrameDecoder, preamble } from "./frame.ts";
import { encodeMessage } from "./messages.ts";
import { MessageReader } from "./reader.ts";
import { concat } from "./test-random.ts";
import { settingsUpdateParamsSchema } from "./settings.ts";
import { entityKinds } from "./directory.ts";

const app = { name: "test", version: "1" };
const hello = (features = ["portForwardStreams"]) =>
  encodeMessage({ type: "hello", app, features, protocol: 1 });
const control = (value: unknown) => encodeFrame(3, new TextEncoder().encode(JSON.stringify(value)));
const ok = (stream: number) => encodeStreamControl({ type: "result", stream, code: "ok" });
const end = (stream: number) => encodeStreamControl({ type: "end", stream });
const data = (stream: number, size = 1) => encodeStreamData(stream, new Uint8Array(size).fill(255));
const credit = (stream: number, bytes: number) =>
  encodeStreamControl({ type: "credit", stream, bytes });
const reset = (stream: number) => encodeStreamControl({ type: "reset", stream });
const raw = (bytes: Uint8Array) => decodeStreamFrame({ kind: bytes[4], body: bytes.subarray(5) });

function source(size = 16384) {
  let destroyed = 0;
  let reads = 0;
  let ends = 0;
  const writes: Uint8Array[] = [];
  const callbacks: (() => void)[] = [];
  const endpoint: ForwardEndpoint = {
    readSize: size,
    read: (limit, done) => {
      reads++;
      done(new Uint8Array(limit));
    },
    write: (bytes, done) => {
      writes.push(bytes);
      callbacks.push(done);
    },
    end: (done) => {
      ends++;
      done();
    },
    destroy: () => {
      destroyed++;
    },
  };
  return {
    endpoint,
    writes,
    callbacks,
    reads: () => reads,
    destroyed: () => destroyed,
    ends: () => ends,
  };
}

function setup(options: Partial<ClientOptions> = {}) {
  const written: Uint8Array[] = [];
  const turns: (() => void)[] = [];
  const transfers: number[] = [];
  let held = 0;
  const client = new ClientConnection({
    app,
    write: (bytes) => written.push(bytes),
    close: () => {},
    unsentBytes: () => held,
    portForwardStreams: { schedule: (work) => turns.push(work) },
    onData: (transfer) => transfers.push(transfer),
    ...options,
  });
  function connect(features?: string[]) {
    client.open();
    client.receive(concat(preamble, hello(features)));
    written.length = 0;
  }
  const send = (...pieces: Uint8Array[]) => client.receive(concat(...pieces));
  const start = (id: number, size?: number) => {
    const io = source(size);
    const handle = client.openPortForward("s", 1, io.endpoint);
    send(ok(id));
    return { ...io, ...handle };
  };
  const run = () => {
    let n = 0;
    while (turns.length) {
      if (++n > 300) throw new Error("scheduler did not stop");
      const before = written.length;
      turns.shift()!();
      expect(written.slice(before).filter((bytes) => bytes[4] === 4).length).toBeLessThanOrEqual(1);
    }
  };
  return {
    client,
    send,
    connect,
    start,
    run,
    turns,
    transfers,
    written,
    stall: (bytes: number) => {
      held = bytes;
    },
  };
}

test("the two frame limits apply on the kind byte before allocation, even on a split header", () => {
  for (const [kind, length] of [
    [3, 0],
    [3, 2049],
    [4, 4],
    [4, 16389],
  ]) {
    const decoder = new FrameDecoder();
    decoder.push(concat(preamble, new Uint8Array([0, 0, (length + 1) >> 8, (length + 1) & 255])));
    expect(decoder.next()).toBeUndefined();
    decoder.push(new Uint8Array([kind]));
    expect(decoder.next()).toEqual({ error: { kind: "stream_length" } });
    expect(decoder.allocatedBytes).toBe(0);
  }
  const open = {
    type: "open",
    stream: 4294967295,
    session: "\u0000".repeat(200),
    port: 65535,
  } as const;
  const encoded = encodeStreamControl(open);
  expect(raw(encoded)).toEqual(open);
  const padded = new Uint8Array(2048).fill(32);
  padded.set(encoded.subarray(5));
  const max = data(open.stream, 16384);
  expect(max).toHaveLength(16393);
  expect([...max.subarray(5, 9)]).toEqual([255, 255, 255, 255]);
  expect([...data(0x01020304).subarray(5, 9)]).toEqual([1, 2, 3, 4]);
  const frames: StreamFrame[] = [];
  const reader = new MessageReader({
    onStream: (frame) => {
      frames.push(frame);
      return true;
    },
  });
  for (const byte of concat(preamble, encodeFrame(3, padded), max)) {
    reader.push(new Uint8Array([byte]));
    expect(reader.next()).toBeUndefined();
  }
  expect(frames).toEqual([open, raw(max)]);
  expect(reader.bufferedBytes).toBe(0);
  for (const id of [0, -1, 1.5, 4294967296]) {
    expect(() => data(id)).toThrow();
    expect(() => end(id)).toThrow();
  }
  expect(() => data(1, 0)).toThrow();
  expect(() => data(1, 16385)).toThrow();
  expect(nextStreamNumber(4294967294)).toBe(4294967295);
  expect(() => nextStreamNumber(4294967295)).toThrow();
  for (const bytes of [0, 262145, 1.5]) expect(() => credit(1, bytes)).toThrow();
  expect(raw(credit(1, 262144))).toMatchObject({ bytes: 262144 });
});

test("machine settings accept the boolean alone, reject non-booleans, and read older entities", () => {
  const settings = entityKinds.settings.data;
  const old = { defaultPermissionMode: "ask", defaultProjectTrust: "ask" };
  expect(settings.parse(old)).toEqual(old);
  for (const allowPortForwardStreams of [true, false, "false", 1, null, {}]) {
    const update = { allowPortForwardStreams };
    const valid = typeof allowPortForwardStreams === "boolean";
    expect(settingsUpdateParamsSchema.safeParse(update).success).toBe(valid);
    expect(settings.safeParse({ ...old, ...update }).success).toBe(valid);
  }
});

test("either hello order works, but neither hello alone enables streams", () => {
  const { client } = setup();
  client.receive(concat(preamble, hello()));
  expect(() => client.openPortForward("s", 1, source().endpoint)).toThrow();
  client.open();
  expect(client.features).toEqual(["portForwardStreams"]);
  client.openPortForward("s", 1, source().endpoint);
  const newer = setup();
  newer.client.open();
  newer.send(preamble, end(1), hello());
  expect(newer.client.end?.kind).toBe("protocol_error");
});

test("both mixed versions keep ordinary traffic and reject unnegotiated frames", async () => {
  for (const options of [{ unsentBytes: undefined }, { portForwardStreams: undefined }, {}]) {
    const { connect, client, written, send } = setup(options);
    const opted = Object.keys(options).length === 0;
    connect(opted ? [] : ["portForwardStreams"]);
    expect(client.hello.features.includes("portForwardStreams")).toBe(opted);
    expect(() => client.openPortForward("s", 1, source().endpoint)).toThrow();
    expect(written).toHaveLength(0);
    const ping = client.call("ping");
    send(encodeFrame(99, new Uint8Array()), encodeMessage({ type: "reply", id: 1, result: {} }));
    expect(await ping).toEqual({});
    send(data(1));
    expect(client.end?.kind).toBe("protocol_error");
  }
});

test("bad JSON, UTF-8 and unusable ids fail the connection, malformed controls with ids reset only their stream", () => {
  for (const bad of [
    encodeFrame(3, new Uint8Array([255])),
    encodeFrame(3, new Uint8Array([123])),
    control({ type: "end" }),
    control({ stream: 0 }),
    encodeFrame(4, new Uint8Array(5)),
  ]) {
    const { connect, client, send } = setup();
    connect();
    send(bad);
    expect(client.end?.kind).toBe("protocol_error");
  }
  for (const bad of [
    control({ stream: 1 }),
    control({ stream: 1, type: "other" }),
    control({ stream: 1, type: "credit", bytes: 0 }),
    control({ stream: 1, type: "result", code: "invalid" }),
    control({ stream: 1, type: "open", session: "s", port: 1 }),
    ok(1),
    credit(1, 1),
  ]) {
    const { connect, client, send, start, written } = setup();
    connect();
    const stream = start(1);
    send(bad, data(1), end(1), reset(1));
    expect(stream.destroyed()).toBe(1);
    expect(stream.writes).toHaveLength(0);
    expect(written).toHaveLength(2);
    expect(written[1]).toEqual(reset(1));
    expect(client.end).toBeUndefined();
  }
});

test("wire order separates transfers, late data, EOF and resets, including cancellation of pending opens", async () => {
  const { connect, client, start, transfers, send, written } = setup();
  connect();
  for (const frame of [data(1), end(2), reset(3)]) {
    const io = source();
    const pending = client.openPortForward("s", 1, io.endpoint);
    send(frame);
    expect(await pending.result).toBe("reset");
    expect(io.destroyed()).toBe(1);
  }
  const wait = client.openPortForward("s", 1, source().endpoint);
  wait.reset();
  wait.reset();
  const before = written.length;
  send(
    ok(4),
    data(4),
    reset(4),
    ok(999),
    end(888),
    control({ type: "open", stream: 500, session: "s", port: 1 }),
  );
  expect(await wait.result).toBe("reset");
  expect(written).toHaveLength(before);
  const fifth = source();
  const stream = client.openPortForward("s", 1, fifth.endpoint);
  send(ok(5), data(5), encodeDataFrame(5, new Uint8Array([7])), end(5));
  expect(await stream.result).toBe("ok");
  expect(transfers).toEqual([5]);
  expect(fifth.writes).toHaveLength(1);
  expect(fifth.ends()).toBe(0);
  fifth.callbacks.shift()!();
  expect(fifth.ends()).toBe(1);
  send(data(5));
  expect(written.at(-1)).toEqual(reset(5));
  start(6);
  send(end(6), end(6));
  expect(written.at(-1)).toEqual(reset(6));
});

test("senders rotate one frame per turn and stop at the stream and shared windows, including read-ahead", () => {
  const { connect, start, run, written, send, client } = setup();
  connect();
  const streams = Array.from({ length: 64 }, (_, i) => start(i + 1));
  expect(() => client.openPortForward("s", 1, source().endpoint)).toThrow();
  written.length = 0;
  run();
  const totals = streams.map(() => 0);
  for (const bytes of written) {
    const frame = raw(bytes);
    if (frame?.type !== "data") throw new Error("Expected data");
    totals[frame.stream - 1] += frame.data.length;
  }
  expect(written.slice(0, 64).map((bytes) => raw(bytes)?.stream)).toEqual(
    streams.map((_, i) => i + 1),
  );
  expect(totals.every((n) => n >= 2048 && n <= 65536)).toBe(true);
  expect(totals.reduce((a, b) => a + b, 0)).toBe(262144);
  expect(totals.reduce((a, b) => a + Math.max(0, b - 2048), 0)).toBe(131072);
  expect(streams.reduce((n, s) => n + s.reads(), 0)).toBe(written.length);
  send(credit(1, totals[0] + 1));
  expect(written.at(-1)).toEqual(reset(1));
  const single = setup();
  single.connect();
  const first = single.start(1);
  single.run();
  expect(first.reads()).toBe(4);
  single.send(credit(1, 65536));
  single.run();
  expect(first.reads()).toBe(8);
});

test("the receiver bounds tiny queued writes and returns at most one credit until write progress", () => {
  const { connect, start, send, written, stall, client } = setup();
  connect();
  const stream = start(1);
  stall(10000);
  send(data(1), data(1), data(1), data(1));
  expect(stream.callbacks).toHaveLength(1);
  stream.callbacks.shift()!();
  expect(written.at(-1)).toEqual(credit(1, 1));
  expect(stream.writes[1]).toHaveLength(3);
  stream.callbacks.shift()!();
  expect(written).toHaveLength(2);
  stall(0);
  client.drained();
  expect(written.at(-1)).toEqual(credit(1, 3));
  send(...Array.from({ length: 4 }, () => data(1, 16384)));
  expect(stream.destroyed()).toBe(0);
  send(data(1));
  expect(stream.destroyed()).toBe(1);
  stream.callbacks.shift()!();
  expect(written.at(-1)).toEqual(reset(1));
  expect(stream.callbacks).toHaveLength(0);
});

test("the receive side reserves 2 KiB for every stream even when another fills all shared space", () => {
  const { connect, start, send, written } = setup();
  connect();
  for (let i = 1; i <= 64; i++) {
    start(i);
    if (i <= 2) send(...Array.from({ length: 4 }, () => data(i, 16384)));
    else send(data(i, i === 3 ? 6144 : 2048));
  }
  expect(written).toHaveLength(64);
  send(data(64));
  expect(written.at(-1)).toEqual(reset(64));
  send(data(3));
  expect(written.at(-1)).toEqual(reset(3));
});

test("unsent carrier bytes include frame overhead, ordinary traffic goes first, and reset drops read-ahead", () => {
  const { connect, start, run, turns, stall, written, client } = setup();
  connect();
  stall(262144);
  const a = start(1);
  run();
  expect(a.reads()).toBe(0);
  stall(262144 - 16393 + 1);
  client.drained();
  run();
  expect(a.reads()).toBe(1);
  expect(written).toHaveLength(1);
  expect(turns).toHaveLength(0);
  stall(262144 - 16393);
  client.drained();
  void client.call("ping");
  turns.shift()!();
  expect(written.map((bytes) => bytes[4])).toEqual([3, 1, 4]);
  expect(written.at(-1)).toHaveLength(16393);
  stall(262144 - 100);
  run();
  expect(a.reads()).toBe(2);
  a.reset();
  stall(0);
  client.drained();
  run();
  expect(written.at(-1)).toEqual(reset(1));
});

test("a failed encode leaves no stream, and a failed carrier write cancels all waits", async () => {
  let fail = false;
  const { connect, client } = setup({
    write: () => {
      if (fail) throw new Error("write failed");
    },
  });
  connect();
  for (let i = 0; i < 65; i++)
    expect(() => client.openPortForward("s", 0, source().endpoint)).toThrow();
  const first = source();
  const live = client.openPortForward("s", 1, first.endpoint);
  client.receive(ok(1));
  expect(await live.result).toBe("ok");
  const second = source();
  fail = true;
  const waiting = client.openPortForward("s", 1, second.endpoint);
  expect(await waiting.result).toBe("reset");
  expect(client.end?.kind).toBe("closed");
  expect(first.destroyed()).toBe(1);
  expect(second.destroyed()).toBe(1);
});

test("64 escaped opens and resets fit, but a flood behind a stalled client carrier closes it", async () => {
  let held = 0;
  const { client, connect } = setup({
    write: (bytes) => {
      held += bytes.length;
    },
    unsentBytes: () => held,
  });
  connect();
  held = 0;
  const session = "\0".repeat(200);
  const handles = Array.from({ length: 64 }, () =>
    client.openPortForward(session, 65535, source().endpoint),
  );
  for (const handle of handles) handle.reset();
  expect(client.end).toBeUndefined();
  expect(held).toBeLessThanOrEqual(131072);
  for (let i = 0; i < 60 && !client.end; i++)
    client.openPortForward(session, 65535, source().endpoint).reset();
  expect(held).toBeGreaterThan(131072 - 2053);
  expect(held).toBeLessThanOrEqual(131072);
  expect(client.end?.kind).toBe("closed");
  expect(await Promise.all(handles.map((handle) => handle.result))).toEqual(
    Array(64).fill("reset"),
  );
});

test("asynchronous source reads reserve their full allowance before any bytes arrive", () => {
  const { client, connect, run, send, written } = setup();
  connect();
  const limits: number[] = [];
  const complete: ((data: Uint8Array | null) => void)[] = [];
  for (let i = 1; i <= 64; i++) {
    const io = source();
    io.endpoint.read = (limit, done) => {
      limits.push(limit);
      complete.push(done);
    };
    client.openPortForward("s", 1, io.endpoint);
    send(ok(i));
  }
  run();
  expect(limits).toHaveLength(64);
  expect(limits.reduce((a, b) => a + b, 0)).toBe(262144);
  expect(limits.every((limit) => limit >= 2048 && limit <= 16384)).toBe(true);
  client.close();
  for (const done of complete) done(new Uint8Array([1]));
  run();
  expect(written).toHaveLength(64);
});

test("both EOFs keep the shared window charged until the destination finishes writing", () => {
  const turns: (() => void)[] = [];
  const schedule = (work: () => void) => turns.push(work);
  const run = () => {
    for (let n = 0; turns.length; n++) {
      if (n > 100) throw new Error("Unexpected work");
      turns.shift()!();
    }
  };
  const destinations = Array.from({ length: 3 }, () => source());
  const totals = [0, 0, 0];
  let held = 0;
  const options = {
    schedule,
    cut: () => {
      throw new Error("unexpected cut");
    },
    unsentBytes: () => 0,
  };
  const sender: ForwardStreams = new ForwardStreams({
    ...options,
    write(bytes) {
      const frame = raw(bytes)!;
      if (frame.type === "data") totals[frame.stream - 1] += frame.data.length;
      sender.written(bytes.length);
      receiver.receive(frame);
    },
  });
  const receiver: ForwardStreams = new ForwardStreams({
    ...options,
    unsentBytes: () => held,
    write(bytes) {
      receiver.written(bytes.length);
      held += bytes.length;
      sender.receive(raw(bytes)!);
    },
    onOpen: ({ stream }, request) => {
      const target = destinations[stream - 1];
      target.endpoint.read = (_, done) => done(null);
      request.accept(target.endpoint);
    },
  });
  const inputs = destinations.map(() => {
    const input = source();
    let remaining = 49152;
    input.endpoint.read = (limit, done) => {
      const size = Math.min(limit, remaining);
      remaining -= size;
      done(size ? new Uint8Array(size) : null);
    };
    sender.open({ type: "open", session: "s", port: 1 }, input.endpoint);
    run();
    return input;
  });
  expect(totals).toEqual([49152, 49152, 38912]);
  expect(destinations.map((io) => io.destroyed())).toEqual([0, 0, 0]);
  for (const target of destinations) {
    target.callbacks.shift()!();
    run();
    target.callbacks.shift()!();
    run();
    held = 0;
    receiver.drained();
    run();
    while (target.callbacks.length) {
      target.callbacks.shift()!();
      held = 0;
      receiver.drained();
      run();
    }
  }
  expect(totals).toEqual([49152, 49152, 49152]);
  expect(inputs.map((io) => io.destroyed())).toEqual([1, 1, 1]);
  expect(destinations.map((io) => io.destroyed())).toEqual([1, 1, 1]);
});

test("a failed protocol-error bye still closes the carrier and settles calls and streams once", async () => {
  let fail = false;
  let closes = 0;
  let cause: unknown;
  const { client, connect, send, start } = setup({
    write: () => {
      if (fail) throw new Error("lost carrier");
    },
    close: (error) => {
      cause = error;
      closes++;
    },
  });
  connect();
  const live = start(1);
  const pending = source();
  const wait = client.openPortForward("s", 1, pending.endpoint);
  const ping = client.call("ping");
  fail = true;
  expect(() => send(encodeFrame(3, Uint8Array.of(123)))).not.toThrow();
  expect(client.end?.kind).toBe("protocol_error");
  client.streamClosed();
  expect(closes).toBe(1);
  expect(cause).toEqual(new Error("lost carrier"));
  expect(live.destroyed()).toBe(1);
  expect(pending.destroyed()).toBe(1);
  expect(await wait.result).toBe("reset");
  await expect(ping).rejects.toMatchObject({ failure: { kind: "ended" } });
});

test("control fields are strict and malformed UTF-8 inside valid JSON is rejected", () => {
  for (const frame of [ok(1), credit(1, 1), end(1), reset(1)]) {
    expect(raw(control({ ...raw(frame), extra: true }))).toEqual({ type: "invalid", stream: 1 });
  }
  const bytes = control({ type: "open", stream: 1, session: "X", port: 1 });
  bytes[bytes.indexOf(88)] = 255;
  expect(raw(bytes)).toBeUndefined();
});

test("coalescing never allocates above the stream window and releases the buffer after a write", () => {
  const { connect, start, send } = setup();
  connect();
  const io = start(1);
  send(data(1), data(1, 16000), data(1, 16000), data(1, 10000), data(1, 16384), data(1, 7151));
  io.callbacks.shift()!();
  expect(io.writes[1]).toHaveLength(65535);
  expect(io.writes[1].buffer.byteLength).toBe(65536);
  io.callbacks.shift()!();
  send(data(1), data(1));
  io.callbacks.shift()!();
  expect(io.writes[3].buffer.byteLength).toBe(1);
});

test("ready bytes and pending reads each reserve space exactly once while the carrier stalls", () => {
  const { client, connect, stall, run, send, written } = setup();
  connect();
  stall(262144 - 10);
  const sizes: number[] = [];
  const waits: ((bytes: Uint8Array | null) => void)[] = [];
  for (let i = 1; i <= 64; i++) {
    const io = source();
    io.endpoint.read = (limit, done) => {
      sizes.push(limit);
      if (i % 2) done(new Uint8Array(limit));
      else waits.push(done);
    };
    client.openPortForward("s", 1, io.endpoint);
    send(ok(i));
    if (i === 2) {
      run();
      client.drained();
      run();
      expect(sizes).toEqual([16384, 16384]);
    }
  }
  run();
  client.drained();
  run();
  expect(written).toHaveLength(64);
  expect(sizes).toHaveLength(64);
  expect(sizes.reduce((a, b) => a + b, 0)).toBe(262144);
  expect(waits).toHaveLength(32);
  client.close();
});

test("an older server never receives an IPv6 open", () => {
  const { client, connect, written } = setup();
  connect();
  expect(() => client.openPortForward("s", 80, source().endpoint, 6)).toThrow();
  expect(written).toEqual([]);
  client.openPortForward("s", 80, source().endpoint);
  expect(raw(written[0]!)).toEqual({ type: "open", session: "s", port: 80, stream: 1 });
});

test("a stream for phones needs both sides to know it", () => {
  const { client, connect, written, send } = setup();
  connect(["portForwardStreams", "phoneDoor"]);
  client.openPhones(source().endpoint);
  expect(raw(written[0]!)).toEqual({ type: "open-phones", stream: 1 });
  send(ok(1));
  const older = setup();
  older.connect(["portForwardStreams"]);
  expect(() => older.client.openPhones(source().endpoint)).toThrow();
  expect(older.written).toEqual([]);
});

const lampId = "22222222-0000-4000-8000-000000000000";

test("a stream to a computer needs both sides to know it, and names only the computer", () => {
  const { client, connect, written } = setup();
  connect(["portForwardStreams", "hub-reach"]);
  client.openComputer(lampId, source().endpoint);
  expect(raw(written[0]!)).toEqual({ type: "open-computer", stream: 1, computer: lampId });
  const older = setup();
  older.connect(["portForwardStreams"]);
  expect(() => older.client.openComputer(lampId, source().endpoint)).toThrow();
  expect(older.written).toEqual([]);
  for (const more of [{ port: 22 }, { host: "192.0.2.7" }]) {
    const wide = { type: "open-computer", stream: 1, computer: lampId, ...more };
    expect(raw(control(wide))).toEqual({ type: "invalid_open", stream: 1 });
    expect(raw(control({ type: "open-ssh", stream: 1, ...more }))).toEqual({
      type: "invalid_open",
      stream: 1,
    });
  }
});

test("a stream to a computer has a window of its own, whatever the others hold", () => {
  const { client, connect, send, run, written } = setup();
  connect(["portForwardStreams", "hub-reach"]);
  const sent = (stream: number) =>
    written
      .map(raw)
      .reduce(
        (sum, frame) =>
          frame?.type === "data" && frame.stream === stream ? sum + frame.data.length : sum,
        0,
      );
  for (const id of [1, 2, 3]) {
    client.openPortForward("s", 1, source().endpoint);
    send(ok(id));
  }
  const io = source();
  client.openComputer(lampId, io.endpoint);
  send(ok(4));
  run();
  const others = [1, 2, 3].map(sent);
  expect(sent(4)).toBe(262144);
  send(credit(4, 262144));
  run();
  expect(sent(4)).toBe(524288);
  expect([1, 2, 3].map(sent)).toEqual(others);

  for (let i = 0; i < 16; i++) send(data(4, 16384));
  expect(io.destroyed()).toBe(0);
  expect(io.writes).toHaveLength(1);
  send(data(4, 1));
  expect(io.destroyed()).toBe(1);
});

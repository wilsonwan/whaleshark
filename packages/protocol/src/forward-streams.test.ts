import { expect, test } from "vite-plus/test";
import { ClientConnection, type ClientOptions } from "./client.ts";
import {
  decodeStreamFrame,
  encodeStreamControl,
  encodeStreamData,
  type StreamFrame,
} from "./forward-frames.ts";
import { nextStreamNumber, type ForwardEndpoint } from "./forward-streams.ts";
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
  for (const bytes of [0, 65537, 1.5]) expect(() => credit(1, bytes)).toThrow();
  expect(raw(credit(1, 65536))).toMatchObject({ bytes: 65536 });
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

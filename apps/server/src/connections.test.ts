import { EventEmitter } from "node:events";
import type { Socket } from "node:net";
import {
  encodeStreamControl,
  encodeStreamData,
  type ForwardRequest,
  type StreamFrame,
  encodeMessage,
  MessageReader,
  phoneSignOutFeature,
  preamble,
  type Message,
} from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import {
  ConnectionPool,
  HeldOutput,
  maxTotalHeldBytes,
  maxUnsentBytes,
  Output,
  outputChunkBytes,
  type PoolOptions,
} from "./connections.ts";
import { phoneGreetingPrefix } from "./attach.ts";
import { Directory } from "./directory.ts";
import { setupHandlers } from "./test-connection.ts";
import { clientHello, ping } from "./test-support.ts";

function fakeSocket(held = new HeldOutput()) {
  const writes: Buffer[] = [];
  const written: Uint8Array[] = [];
  const callbacks: (() => void)[] = [];
  const socket = {
    destroyed: false,
    paused: false,
    writableLength: 0,
    writableNeedDrain: false,
    write(bytes: Uint8Array, callback: () => void) {
      writes.push(Buffer.from(bytes));
      written.push(bytes);
      callbacks.push(callback);
      socket.writableLength += bytes.length;
      return true;
    },
    pause() {
      socket.paused = true;
    },
  };
  const send = () => {
    socket.writableLength = 0;
    for (const callback of callbacks.splice(0)) callback();
  };
  return {
    socket,
    writes,
    written,
    send,
    held,
    output: new Output(socket as unknown as Socket, held),
  };
}

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

describe("output", () => {
  test("what is written in one turn of the event loop goes out as one write, in order", async () => {
    const { writes, output } = fakeSocket();
    output.write(Buffer.from("one,"));
    output.write(Buffer.from("two,"));
    output.write(Buffer.from("three"));
    expect(writes).toEqual([]);
    expect(output.unsent).toBe(13);
    await nextTurn();
    expect(writes.map(String)).toEqual(["one,two,three"]);
    expect(output.unsent).toBe(13);
    output.write(Buffer.from("four"));
    await nextTurn();
    expect(writes.map(String)).toEqual(["one,two,three", "four"]);
  });

  test("a flush writes what waits at once, and reading stops past 1 MiB unsent", () => {
    const { socket, writes, output } = fakeSocket();
    output.write(new Uint8Array(maxUnsentBytes));
    output.flush();
    expect(writes).toHaveLength(1);
    expect(socket.paused).toBe(false);
    output.write(new Uint8Array(1));
    output.flush();
    expect(socket.paused).toBe(true);
  });

  test("while the socket waits to drain, output waits in pieces of 64 KiB and goes out on the drain", async () => {
    const { socket, writes, output } = fakeSocket();
    socket.writableNeedDrain = true;
    const message = new Uint8Array(1024).fill(1);
    for (let index = 0; index < 200; index++) {
      output.write(message);
      if (index % 10 === 9) await nextTurn();
    }
    expect(writes).toEqual([]);
    expect(output.unsent).toBe(200 * 1024);
    socket.writableNeedDrain = false;
    output.flush();
    expect(writes.map((chunk) => chunk.length)).toEqual([
      outputChunkBytes,
      outputChunkBytes,
      outputChunkBytes,
      200 * 1024 - 3 * outputChunkBytes,
    ]);
    expect(Buffer.concat(writes).equals(Buffer.alloc(200 * 1024, 1))).toBe(true);
  });

  test("a forced flush writes at once, even while the socket waits to drain", () => {
    const { socket, writes, output } = fakeSocket();
    socket.writableNeedDrain = true;
    output.write(Buffer.from("bye"));
    output.flush(true);
    expect(writes.map(String)).toEqual(["bye"]);
  });

  test("discarded output is not written, and nothing is written to a destroyed socket", async () => {
    const { writes, output, held } = fakeSocket();
    output.write(Buffer.from("lost"));
    output.discard();
    expect(output.unsent).toBe(0);
    expect(held.bytes).toBe(0);
    output.write(Buffer.from("late"));
    await nextTurn();
    expect(writes).toEqual([]);

    const other = fakeSocket();
    other.socket.destroyed = true;
    other.output.write(Buffer.from("late"));
    await nextTurn();
    expect(other.writes).toEqual([]);
    expect(other.output.unsent).toBe(0);
    expect(other.held.bytes).toBe(0);
  });

  test("a message of 64 KiB or more is written as it is, after the small ones before it", () => {
    const { writes, written, output } = fakeSocket();
    const large = new Uint8Array(outputChunkBytes).fill(2);
    output.write(Buffer.from("a"));
    output.write(Buffer.from("b"));
    output.write(large);
    output.write(Buffer.from("c"));
    output.flush();
    expect(writes.map((chunk) => chunk.length)).toEqual([2, outputChunkBytes, 1]);
    expect(String(writes[0])).toBe("ab");
    expect(written[1]).toBe(large);
    expect(String(writes[2])).toBe("c");
  });
});

describe("held output", () => {
  test("bytes are held from their write until the socket has sent them", async () => {
    const { send, held, output } = fakeSocket();
    output.write(Buffer.from("one,"));
    output.write(Buffer.from("two"));
    expect(held.bytes).toBe(7);
    await nextTurn();
    expect(held.bytes).toBe(7);
    send();
    expect(held.bytes).toBe(0);
  });

  test("the same bytes written to many connections are held once, until the last has sent them", () => {
    const held = new HeldOutput();
    const sockets = Array.from({ length: 200 }, () => fakeSocket(held));
    const event = new Uint8Array(outputChunkBytes);
    for (const { output } of sockets) output.write(event);
    expect(held.bytes).toBe(event.length);
    for (const { output } of sockets) output.flush();
    for (const { written } of sockets) {
      expect(written).toHaveLength(1);
      expect(written[0]).toBe(event);
    }
    for (const { send } of sockets.slice(0, 199)) send();
    expect(held.bytes).toBe(event.length);
    sockets[199]?.send();
    expect(held.bytes).toBe(0);
  });

  test("a connection that is cut lets go of its share, waiting or in its socket", () => {
    const held = new HeldOutput();
    const [first, second] = [fakeSocket(held), fakeSocket(held)];
    const event = new Uint8Array(outputChunkBytes);
    const later = new Uint8Array(outputChunkBytes);
    first?.output.write(event);
    second?.output.write(event);
    first?.output.flush();
    first?.output.write(later);
    expect(held.bytes).toBe(2 * outputChunkBytes);
    first?.output.discard();
    expect(held.bytes).toBe(outputChunkBytes);
    first?.send();
    expect(held.bytes).toBe(outputChunkBytes);
    second?.output.discard();
    second?.output.discard();
    expect(held.bytes).toBe(0);
  });

  test("small messages joined for a connection are its own bytes, and count for it alone", () => {
    const held = new HeldOutput();
    const sockets = [fakeSocket(held), fakeSocket(held)];
    const messages = [Buffer.from("one,"), Buffer.from("two")];
    for (const { output } of sockets) for (const message of messages) output.write(message);
    expect(held.bytes).toBe(7);
    for (const { output } of sockets) output.flush();
    expect(held.bytes).toBe(14);
    for (const { send } of sockets) send();
    expect(held.bytes).toBe(0);
  });

  test("the same bytes written twice to one connection are held until both are sent", () => {
    const { send, held, output } = fakeSocket();
    const bytes = new Uint8Array(outputChunkBytes);
    output.write(bytes);
    output.flush();
    output.write(bytes);
    send();
    expect(held.bytes).toBe(outputChunkBytes);
    output.flush();
    send();
    expect(held.bytes).toBe(0);
  });

  test("the last write completion wakes a stalled sender even without drain", () => {
    const { output, socket, send, held } = fakeSocket();
    const pending: number[] = [];
    output.onProgress = () => pending.push(output.pending);
    const bytes = new Uint8Array(256 * 1024);
    output.write(bytes);
    expect(output.pending).toBe(bytes.length);
    output.flush();
    socket.writableLength = 0;
    expect(output.unsent).toBe(0);
    expect(output.pending).toBe(bytes.length);
    expect(held.bytes).toBe(bytes.length);
    send();
    expect(pending).toEqual([0]);
    expect(held.bytes).toBe(0);
    output.write(bytes);
    output.flush();
    output.discard();
    send();
    expect(output.pending).toBe(0);
    expect(pending).toEqual([0]);
  });

  test("the total limit is 256 MiB", () => {
    expect(maxTotalHeldBytes).toBe(256 * 1024 * 1024);
  });
});

class PoolSocket extends EventEmitter {
  destroyed = false;
  writableLength = 0;
  writableNeedDrain = false;
  #callbacks: (() => void)[] = [];
  #reader: MessageReader;
  streams: StreamFrame[] = [];
  received: Message[] = [];

  constructor(expectStreams = false) {
    super();
    this.#reader = new MessageReader({
      onStream: (frame) => {
        this.streams.push(frame);
        return expectStreams;
      },
    });
    this.#reader.helloAccepted();
  }

  write(bytes: Uint8Array, callback: () => void): boolean {
    this.#reader.push(bytes);
    for (let result = this.#reader.next(); result; result = this.#reader.next()) {
      if (result.kind !== "message") throw new Error(result.kind);
      this.received.push(result.message);
    }
    this.writableLength += bytes.length;
    this.#callbacks.push(callback);
    this.writableNeedDrain = true;
    return false;
  }

  send(): void {
    this.complete();
    this.drain();
  }

  complete(): void {
    this.writableLength = 0;
    for (const callback of this.#callbacks.splice(0)) callback();
  }

  drain(): void {
    this.writableNeedDrain = false;
    this.emit("drain");
  }

  receive(bytes: Uint8Array): void {
    this.emit("data", Buffer.from(bytes));
  }

  pause(): void {}
  resume(): void {}
  end(): void {}
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.writableLength = 0;
    setImmediate(() => this.emit("close"));
  }
}

describe("the pool's total", () => {
  const settle = () => new Promise((resolve) => setImmediate(() => setImmediate(resolve)));

  function setupPool(limits: Pick<PoolOptions, "maxHeldBytes" | "maxHeldOutputBytes"> = {}) {
    const directory = new Directory();
    const logs: string[] = [];
    const pool = new ConnectionPool({
      app: { name: "whaleshark-server", version: "1.2.3" },
      log: (line) => logs.push(line),
      handlers: setupHandlers({ directory }),
      ...limits,
    });
    const connect = async (features: string[] = []) => {
      const socket = new PoolSocket(features.includes("portForwardStreams"));
      pool.accept(socket as unknown as Socket);
      socket.receive(preamble);
      socket.receive(encodeMessage({ ...clientHello(), features }));
      await settle();
      socket.send();
      return socket;
    };
    return { pool, directory, logs, connect };
  }

  test("a directly paired device keeps its identity and its session file permissions", async () => {
    const handlers = setupHandlers();
    const phone = "b".repeat(32);
    handlers.phoneConnected = (id) => (id === phone ? () => {} : undefined);
    const checks: unknown[] = [];
    handlers.ping = (_, call) => {
      checks.push([call.phone, call.canReadFiles?.("shared"), call.canReadFiles?.("other")]);
      return {};
    };
    const pool = new ConnectionPool({
      app: { name: "test", version: "1" },
      log: () => {},
      handlers,
    });
    const socket = new PoolSocket();
    let allowed = true;
    pool.accept(socket as unknown as Socket, phone, (session) => allowed && session === "shared");
    socket.receive(preamble);
    socket.receive(encodeMessage(clientHello()));
    await settle();
    socket.send();
    socket.receive(ping(1));
    allowed = false;
    socket.receive(ping(2));
    socket.destroy();
    await settle();
    expect(checks).toEqual([
      [phone, true, false],
      [phone, false, false],
    ]);
  });

  test("a withdrawn pairing refuses work, sends its reason, and waits for the socket to close", async () => {
    const handlers = setupHandlers();
    const id = "b".repeat(32);
    let withdraw!: () => void;
    let close!: () => void | Promise<void>;
    let ended = false;
    handlers.phoneConnected = (phone, cut, stop) => {
      expect(phone).toBe(id);
      withdraw = stop;
      close = cut;
      return () => {
        ended = true;
      };
    };
    const pool = new ConnectionPool({
      app: { name: "whaleshark-server", version: "1.2.3" },
      log: () => {},
      handlers,
    });
    const socket = new PoolSocket();
    pool.accept(socket as unknown as Socket);
    socket.receive(Buffer.from(`${phoneGreetingPrefix}${id}\n`));
    socket.receive(preamble);
    socket.receive(encodeMessage({ ...clientHello(), features: ["phones", phoneSignOutFeature] }));
    await settle();
    socket.send();
    withdraw();
    socket.receive(ping(1));
    let finished = false;
    const done = Promise.resolve(close()).then(() => {
      finished = true;
    });
    await settle();
    expect(socket.received).toMatchObject([
      { type: "hello" },
      { type: "bye", reason: "pairing_ended" },
    ]);
    expect(finished).toBe(false);
    socket.send();
    socket.destroy();
    await done;
    expect(ended).toBe(true);
    expect(pool.served).toBe(0);
    expect(pool.heldBytes).toBe(0);
    pool.stop();
  });

  test("a refusal flood cuts just the sender at 128 KiB through write completion", async () => {
    const { pool, logs, connect } = setupPool();
    const other = await connect();
    const socket = await connect(["portForwardStreams"]);
    let bytes = 0;
    let stream = 0;
    const refuse = () => {
      stream++;
      const response = encodeStreamControl({ type: "result", stream, code: "not_found" });
      socket.receive(encodeStreamControl({ type: "open", stream, port: 1, session: "absent" }));
      bytes += response.length;
    };
    while (bytes < 65000) refuse();
    await settle();
    expect(pool.heldBytes).toBe(bytes);
    socket.writableLength = 0;
    while (
      bytes +
        encodeStreamControl({ type: "result", stream: stream + 1, code: "not_found" }).length <=
      131072
    )
      refuse();
    expect(pool.heldBytes).toBe(bytes);
    expect(socket.destroyed).toBe(false);
    refuse();
    expect(socket.destroyed).toBe(true);
    expect(pool.heldBytes).toBe(0);
    expect(logs).toEqual(["Closed a connection: stream control output exceeded its limit"]);
    other.receive(ping(4));
    await settle();
    expect(other.received.at(-1)).toMatchObject({ type: "reply", id: 4 });
    pool.stop();
  });

  test("a stop says bye after a reply that has not gone out, and says nothing to a client that does not read", async () => {
    const { pool, connect } = setupPool();
    const [answered, stalled] = [await connect(), await connect()];
    stalled.receive(ping(1));
    await settle();
    answered.receive(ping(2));
    expect(answered.received.at(-1)).toMatchObject({ type: "hello" });
    pool.stop();
    expect(answered.received.slice(-2)).toMatchObject([
      { type: "reply", id: 2 },
      { type: "bye", reason: "stopping" },
    ]);
    expect(stalled.received.at(-1)).toMatchObject({ type: "reply", id: 1 });
    expect([answered.destroyed, stalled.destroyed]).toEqual([true, true]);
    await settle();
    expect(pool.heldBytes).toBe(0);
  });

  test("an event sent to many connections is held once, and goes when the last has sent it", async () => {
    const { pool, directory, logs, connect } = setupPool({ maxHeldBytes: 128 * 1024 });
    const sockets: PoolSocket[] = [];
    while (sockets.length < 200) sockets.push(await connect());
    let id = 1;
    const cursor = { epoch: directory.epoch, seq: directory.seq };
    for (const socket of sockets)
      socket.receive(
        encodeMessage({
          type: "request",
          id: id++,
          method: "directory.subscribe",
          params: { cursor },
        }),
      );
    await settle();
    for (const socket of sockets) socket.send();
    expect(pool.heldBytes).toBe(0);
    directory.put({ kind: "machine", id: "m1", data: { name: "x".repeat(1000) } });
    await settle();
    const event = sockets[0]?.received.at(-1);
    expect(event).toMatchObject({ type: "event", name: "directory.changed" });
    const size = encodeMessage(event as Message).length;
    expect(200 * size).toBeGreaterThan(128 * 1024);
    expect(pool.heldBytes).toBe(size);
    expect(logs).toEqual([]);
    for (const socket of sockets.slice(1)) socket.send();
    expect(pool.heldBytes).toBe(size);
    sockets[0]?.send();
    expect(pool.heldBytes).toBe(0);
  });

  test("the pool holds one directory event per distinct schedule outcome sent to peers", async () => {
    const { pool, directory, connect } = setupPool();
    const sockets = await Promise.all([
      connect(),
      connect(),
      connect(["schedule-checks"]),
      connect(["schedule-checks"]),
    ]);
    const cursor = { epoch: directory.epoch, seq: directory.seq };
    for (const socket of sockets)
      socket.receive(
        encodeMessage({
          type: "request",
          id: 1,
          method: "directory.subscribe",
          params: { cursor },
        }),
      );
    await settle();
    for (const socket of sockets) socket.send();
    for (const outcome of ["no-work", "sent"] as const) {
      directory.put({
        kind: "schedule",
        id: "s".repeat(22),
        data: { enabled: true, nextDueAt: null, updatedAt: 1, lastRun: { outcome, at: 1 } },
      });
      await settle();
      const sizes = new Map<string, number>();
      for (const [index, socket] of sockets.entries()) {
        const sent = outcome === "no-work" && index < 2 ? "skipped" : outcome;
        const event = socket.received.at(-1)!;
        expect(event).toMatchObject({
          type: "event",
          name: "directory.changed",
          data: { entities: [{ data: { lastRun: { outcome: sent } } }] },
        });
        sizes.set(sent, encodeMessage(event).length);
      }
      expect(pool.heldBytes).toBe([...sizes.values()].reduce((sum, size) => sum + size, 0));
      for (const socket of sockets) socket.send();
      expect(pool.heldBytes).toBe(0);
    }
    pool.stop();
  });

  test("a connection whose own unsent output passes its limit is cut, and another is served", async () => {
    const reply = encodeMessage({ type: "reply", id: 1000, result: {} }).length;
    const { pool, logs, connect } = setupPool({ maxHeldOutputBytes: 100 * reply });
    const [stalled, reader] = [await connect(), await connect()];
    for (let index = 0; index < 100; index++) stalled?.receive(ping(1000 + index));
    expect(stalled?.destroyed).toBe(false);
    stalled?.receive(ping(1100));
    expect(stalled?.destroyed).toBe(true);
    expect(pool.heldBytes).toBe(0);
    expect(logs).toEqual([
      expect.stringMatching(
        `^Closed a connection: its unsent output of ${101 * reply} bytes passed `,
      ),
    ]);
    reader?.receive(ping(4));
    await settle();
    expect(reader?.received.at(-1)).toMatchObject({ type: "reply", id: 4 });
  });

  test("past the limit the connection with the most unsent output is cut, not the one writing", async () => {
    const reply = encodeMessage({ type: "reply", id: 1000, result: {} }).length;
    const { pool, logs, connect } = setupPool({ maxHeldBytes: 450 * reply });
    const [small, most, writer] = [await connect(), await connect(), await connect()];
    let id = 1000;
    const pings = (socket: PoolSocket, count: number) => {
      for (let index = 0; index < count; index++) socket.receive(ping(id++));
    };
    pings(small as PoolSocket, 100);
    pings(most as PoolSocket, 300);
    expect(pool.heldBytes).toBe(400 * reply);
    pings(writer as PoolSocket, 100);
    expect(most?.destroyed).toBe(true);
    expect(small?.destroyed).toBe(false);
    expect(writer?.destroyed).toBe(false);
    expect(logs).toEqual([
      `Closed a connection: its unsent output of ${300 * reply} bytes was the most, the next being ${100 * reply} bytes, when the output held for all connections, ${451 * reply} bytes, passed ${450 * reply} bytes; the client is "test-client" version "1.0.0" on protocol 1`,
    ]);
    expect(pool.heldBytes).toBe(200 * reply);
    await settle();
    expect(pool.heldBytes).toBe(200 * reply);
  });

  test("a connection whose socket closes lets go of what it held, and the count comes back to zero", async () => {
    const { pool, connect } = setupPool();
    const [first, second] = [await connect(), await connect()];
    let id = 1;
    for (let index = 0; index < 50; index++) {
      first?.receive(ping(id++));
      second?.receive(ping(id++));
    }
    await settle();
    expect(pool.heldBytes).toBeGreaterThan(0);
    first?.destroy();
    await settle();
    second?.send();
    expect(pool.heldBytes).toBe(0);
  });
});

async function forwardPool() {
  const handlers = setupHandlers();
  const requests: ForwardRequest[] = [];
  handlers.connected = (peer) => {
    peer.forwards?.((_, request) => requests.push(request));
    return () => {};
  };
  const pool = new ConnectionPool({ app: { name: "test", version: "1" }, log: () => {}, handlers });
  const socket = new PoolSocket(true);
  pool.accept(socket as unknown as Socket);
  socket.receive(preamble);
  socket.receive(encodeMessage({ ...clientHello(), features: ["portForwardStreams"] }));
  await nextTurn();
  socket.send();
  for (const stream of [1, 2])
    socket.receive(encodeStreamControl({ type: "open", stream, port: 1, session: "s" }));
  let destroyed = 0;
  let reads = 0;
  let deliver!: () => void;
  const accept = (wait = false) =>
    requests[0].accept({
      readSize: 2,
      read: (_, done) => {
        if (++reads === 1) {
          deliver = () => done(Uint8Array.of(1, 2));
          if (!wait) deliver();
        }
      },
      write: (_, done) => done(),
      end: (done) => done(),
      destroy: () => {
        destroyed++;
      },
    });
  return {
    socket,
    pool,
    requests,
    handlers,
    accept,
    deliver: () => deliver(),
    reads: () => reads,
    destroyed: () => destroyed,
  };
}

test.each([true, false])(
  "reset drops queued stream frames and preserves other output, peer reset %s",
  async (peer) => {
    const { socket, pool, requests, accept, destroyed, reads, deliver } = await forwardPool();
    accept(true);
    await nextTurn();
    socket.send();
    deliver();
    await nextTurn();
    expect(reads()).toBe(1);
    socket.writableNeedDrain = true;
    socket.receive(encodeStreamData(1, Uint8Array.of(1)));
    socket.receive(ping(7));
    requests[1].refuse("not_found");
    const before = pool.heldBytes;
    if (peer) socket.receive(encodeStreamControl({ type: "reset", stream: 1 }));
    else requests[0].reset();
    expect(destroyed()).toBe(1);
    const reset = { type: "reset", stream: 1 } as const;
    expect(pool.heldBytes).toBe(
      before -
        11 -
        encodeStreamControl({ type: "credit", stream: 1, bytes: 1 }).length +
        (peer ? 0 : encodeStreamControl(reset).length),
    );
    socket.send();
    await nextTurn();
    expect(socket.streams).toEqual([
      { type: "result", stream: 1, code: "ok" },
      { type: "result", stream: 2, code: "not_found" },
      ...(peer ? [] : [reset]),
    ]);
    expect(socket.received.at(-1)).toMatchObject({ type: "reply", id: 7 });
    socket.send();
    expect(pool.heldBytes).toBe(0);
    pool.stop();
  },
);

test("reset drops a queued success before drain and never acknowledges a peer reset", async () => {
  const { socket, pool, accept } = await forwardPool();
  socket.writableNeedDrain = true;
  accept();
  await nextTurn();
  socket.receive(encodeStreamControl({ type: "reset", stream: 1 }));
  expect(pool.heldBytes).toBe(0);
  socket.send();
  await nextTurn();
  expect(socket.streams).toEqual([]);
  pool.stop();
});

test("incoming end cancels pending and live forwards before the blocked writer closes", async () => {
  const { socket, pool, requests, accept, destroyed } = await forwardPool();
  accept();
  await nextTurn();
  expect(socket.writableLength).toBeGreaterThan(0);
  socket.emit("end");
  expect(requests.map((r) => r.signal.aborted)).toEqual([true, true]);
  expect(destroyed()).toBe(1);
  socket.send();
  socket.destroy();
  await nextTurn();
  expect(destroyed()).toBe(1);
  expect(pool.heldBytes).toBe(0);
});

test.each(["completion", "drain"])(
  "pool %s alone resumes a live stream alongside a pending open",
  async (event) => {
    const { socket, pool, requests, handlers, accept, reads } = await forwardPool();
    if (event === "completion") {
      handlers.ping = (_, call) => {
        call.transfers.open(1, () => {});
        call.transfers.write(1, new Uint8Array(262144));
        return {};
      };
      socket.receive(ping(9));
      await nextTurn();
      socket.writableNeedDrain = false;
      socket.writableLength = 0;
    } else socket.writableNeedDrain = true;
    accept();
    await nextTurn();
    expect(reads()).toBe(0);
    if (event === "completion") {
      socket.writableNeedDrain = false;
      socket.complete();
    } else {
      socket.drain();
      socket.writableNeedDrain = false;
    }
    await nextTurn();
    expect(reads()).toBe(1);
    socket.send();
    await nextTurn();
    expect(socket.streams).toEqual([
      { type: "result", stream: 1, code: "ok" },
      { type: "data", stream: 1, data: Uint8Array.of(1, 2) },
    ]);
    expect(requests.map((r) => r.signal.aborted)).toEqual([false, false]);
    pool.stop();
    expect(requests.map((r) => r.signal.aborted)).toEqual([true, true]);
  },
);

test("discarding an earlier success leaves the next stream's credit pending through its own write", async () => {
  const { socket, pool, requests, accept } = await forwardPool();
  socket.writableNeedDrain = true;
  accept();
  requests[1].accept({
    readSize: 1,
    read: () => {},
    write: (_, done) => done(),
    end: (done) => done(),
    destroy: () => {},
  });
  socket.receive(encodeStreamData(2, Uint8Array.of(1)));
  socket.receive(encodeStreamControl({ type: "reset", stream: 1 }));
  socket.receive(encodeStreamData(2, Uint8Array.of(2, 3)));
  socket.drain();
  const first = [
    { type: "result", stream: 2, code: "ok" },
    { type: "credit", stream: 2, bytes: 1 },
  ];
  expect(socket.streams).toEqual(first);
  socket.writableLength = 0;
  socket.drain();
  expect(socket.streams).toEqual(first);
  socket.send();
  expect(socket.streams).toEqual([...first, { type: "credit", stream: 2, bytes: 2 }]);
  pool.stop();
});

test("pool shutdown drops queued stream work before flushing ordinary replies", async () => {
  const { socket, pool, accept } = await forwardPool();
  accept();
  socket.receive(ping(11));
  pool.stop();
  expect(socket.streams).toEqual([]);
  expect(socket.received.slice(-2)).toMatchObject([
    { type: "reply", id: 11 },
    { type: "bye", reason: "stopping" },
  ]);
});

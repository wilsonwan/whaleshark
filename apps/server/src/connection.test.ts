import { encodeMessage, MessageReader, preamble, type Message } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { helloTimeoutMs, ServerConnection, type Clock } from "./connection.ts";
import { clientHello, ping } from "./test-support.ts";

/** A clock whose time moves only when a test moves it. */
class FakeClock implements Clock {
  now = 0;
  #timers = new Map<number, { at: number; callback: () => void }>();
  #nextId = 1;

  setTimeout(callback: () => void, ms: number): unknown {
    const id = this.#nextId++;
    this.#timers.set(id, { at: this.now + ms, callback });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.#timers.delete(handle as number);
  }

  advance(ms: number): void {
    this.now += ms;
    for (const [id, timer] of this.#timers) {
      if (timer.at <= this.now) {
        this.#timers.delete(id);
        timer.callback();
      }
    }
  }

  get pending(): number {
    return this.#timers.size;
  }
}

function setup() {
  const clock = new FakeClock();
  const reader = new MessageReader();
  reader.helloAccepted();
  const sent: Message[] = [];
  const logs: string[] = [];
  let closes = 0;
  const connection = new ServerConnection({
    app: { name: "whaleshark-server", version: "1.2.3" },
    clock,
    log: (line) => logs.push(line),
    io: {
      write(bytes) {
        reader.push(bytes);
        for (let result = reader.next(); result; result = reader.next()) {
          if (result.kind !== "message") throw new Error(result.kind);
          sent.push(result.message);
        }
      },
      close: () => closes++,
    },
  });
  connection.open();
  return { clock, connection, sent, logs, closes: () => closes };
}

describe("hello time limit", () => {
  test("a client that sends nothing gets bye with hello_timeout after 30 seconds", () => {
    const { clock, connection, sent, closes } = setup();
    expect(helloTimeoutMs).toBe(30_000);
    clock.advance(29_999);
    expect(connection.state).toBe("hello");
    expect(closes()).toBe(0);
    clock.advance(1);
    expect(sent.map((message) => message.type)).toEqual(["hello", "bye"]);
    expect(sent[1]).toMatchObject({ type: "bye", reason: "hello_timeout" });
    expect(connection.state).toBe("closed");
    expect(closes()).toBe(1);
  });

  test("a hello sent one byte at a time within the limit opens the connection", () => {
    const { clock, connection, sent } = setup();
    const bytes = Buffer.concat([preamble, encodeMessage(clientHello())]);
    for (const byte of bytes) {
      clock.advance(100);
      connection.receive(Uint8Array.of(byte));
    }
    expect(connection.state).toBe("open");
    expect(clock.pending).toBe(0);
    clock.advance(60_000);
    expect(sent.map((message) => message.type)).toEqual(["hello"]);
  });

  test("the limit counts from the connection, not from the last byte", () => {
    const { clock, connection, sent } = setup();
    const bytes = Buffer.concat([preamble, encodeMessage(clientHello())]);
    connection.receive(bytes.subarray(0, 20));
    clock.advance(30_000);
    expect(sent.at(-1)).toMatchObject({ type: "bye", reason: "hello_timeout" });
    connection.receive(bytes.subarray(20));
    expect(connection.state).toBe("closed");
  });

  test("a closed connection stops its timer", () => {
    const { clock, connection } = setup();
    connection.closed();
    expect(clock.pending).toBe(0);
  });
});

describe("messages", () => {
  test("ping gets an empty result, and replies carry the request's id", () => {
    const { connection, sent } = setup();
    connection.receive(Buffer.concat([preamble, encodeMessage(clientHello()), ping(7), ping(3)]));
    expect(sent.slice(1)).toEqual([
      { type: "reply", id: 7, result: {} },
      { type: "reply", id: 3, result: {} },
    ]);
  });

  test("an incompatible hello gets bye with incompatible and one log line with the peer", () => {
    const { connection, sent, logs } = setup();
    connection.receive(Buffer.concat([preamble, encodeMessage(clientHello(2))]));
    expect(sent.at(-1)).toMatchObject({ type: "bye", reason: "incompatible" });
    expect(logs).toEqual([
      'Closed a connection (incompatible): this server speaks protocol 1; the client is "test-client" version "1.0.0" on protocol 2',
    ]);
  });

  test("log lines quote the peer's app so that it cannot start a new line", () => {
    const { connection, logs } = setup();
    const hello = { ...clientHello(), app: { name: "evil\nForged line", version: "1" } };
    connection.receive(Buffer.concat([preamble, encodeMessage(hello), encodeMessage(hello)]));
    expect(logs).toHaveLength(1);
    expect(logs[0]).not.toContain("\n");
    expect(logs[0]).toContain('"evil\\nForged line"');
  });

  test("a bye from the client closes the connection without an answer", () => {
    const { connection, sent, closes } = setup();
    connection.receive(Buffer.concat([preamble, encodeMessage(clientHello())]));
    connection.receive(encodeMessage({ type: "bye", reason: "done", message: "Bye" }));
    expect(sent.map((message) => message.type)).toEqual(["hello"]);
    expect(closes()).toBe(1);
  });

  test("stopping sends bye with stopping only to a client that has had its hello and can take it", () => {
    const open = setup();
    open.connection.receive(Buffer.concat([preamble, encodeMessage(clientHello())]));
    open.connection.stop(true);
    expect(open.sent.at(-1)).toMatchObject({ type: "bye", reason: "stopping" });

    const full = setup();
    full.connection.receive(Buffer.concat([preamble, encodeMessage(clientHello())]));
    full.connection.stop(false);
    expect(full.sent.map((message) => message.type)).toEqual(["hello"]);

    const waiting = setup();
    waiting.connection.stop(true);
    expect(waiting.sent.map((message) => message.type)).toEqual(["hello"]);
    expect(waiting.clock.pending).toBe(0);
  });
});

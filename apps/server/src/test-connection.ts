import { encodeMessage, MessageReader, preamble, type Message } from "@whaleshark/protocol";
import { ServerConnection, type Clock } from "./connection.ts";
import { Directory } from "./directory.ts";
import { createHandlers } from "./methods.ts";
import { clientHello } from "./test-support.ts";

/** A clock whose time moves only when a test moves it. */
export class FakeClock implements Clock {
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

export interface ConnectionSetupOptions {
  failWrites?: () => boolean;
  /** The directory the handlers serve. A new one unless the test gives its own. */
  directory?: Directory;
  /** The unsent output the connection sees after each write. None unless the test says. */
  unsentBytes?: () => number;
}

/**
 * A server connection with no socket: it records the messages it sends, its log lines and how it
 * closed. Its handlers are the real ones, on the given directory.
 */
export function setupConnection(options: ConnectionSetupOptions = {}) {
  const clock = new FakeClock();
  const reader = new MessageReader();
  reader.helloAccepted();
  const sent: Message[] = [];
  const logs: string[] = [];
  let closes = 0;
  let destroys = 0;
  const directory = options.directory ?? new Directory();
  const connection = new ServerConnection({
    app: { name: "whaleshark-server", version: "1.2.3" },
    clock,
    log: (line) => logs.push(line),
    handlers: createHandlers({ directory }),
    io: {
      write(bytes) {
        if (options.failWrites?.()) throw new Error("The socket failed");
        reader.push(bytes);
        for (let result = reader.next(); result; result = reader.next()) {
          if (result.kind !== "message") throw new Error(result.kind);
          sent.push(result.message);
        }
      },
      unsentBytes: () => options.unsentBytes?.() ?? 0,
      close: () => closes++,
      destroy: () => destroys++,
    },
  });
  connection.open();
  return {
    clock,
    connection,
    directory,
    sent,
    logs,
    closes: () => closes,
    destroys: () => destroys,
    /** Feeds the preamble and the client's hello. */
    hello: () => connection.receive(Buffer.concat([preamble, encodeMessage(clientHello())])),
    /** Feeds a request. */
    request: (id: number, method: string, params?: unknown) =>
      connection.receive(encodeMessage({ type: "request", id, method, params })),
  };
}

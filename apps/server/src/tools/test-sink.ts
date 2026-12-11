import { createServer, type Server } from "node:net";
import type { SinkMessage } from "../fake-tool-scripts.ts";

/**
 * The Unix socket a test gives the fake agent through `WHALESHARK_FAKE_SINK`. It keeps in memory
 * what the fake tells it, and answers a `keep` with the first token it was asked to keep.
 */
export class FakeSink {
  readonly path: string;
  readonly messages: SinkMessage[] = [];
  #server: Server;
  #kept: string | undefined;
  #listeners = new Set<() => void>();

  private constructor(path: string, server: Server) {
    this.path = path;
    this.#server = server;
  }

  static async open(path: string): Promise<FakeSink> {
    const server = createServer();
    const sink = new FakeSink(path, server);
    server.on("connection", (socket) => {
      let line = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk) => {
        line += chunk;
        if (!line.includes("\n")) return;
        const message = JSON.parse(line) as SinkMessage;
        let reply = {};
        if (message.type === "keep") {
          sink.#kept ??= message.token;
          reply = { token: sink.#kept };
        }
        sink.messages.push(message);
        socket.end(`${JSON.stringify(reply)}\n`);
        for (const listener of sink.#listeners) listener();
      });
    });
    await new Promise<void>((resolve) => server.listen(path, resolve));
    return sink;
  }

  /** Every `tools` message, in the order the fakes sent them. */
  received(): Extract<SinkMessage, { type: "tools" }>[] {
    return this.messages.filter((message) => message.type === "tools");
  }

  ended(name: string): Extract<SinkMessage, { type: "call-ended" }>[] {
    return this.messages.filter(
      (message): message is Extract<SinkMessage, { type: "call-ended" }> =>
        message.type === "call-ended" && message.name === name,
    );
  }

  /** Waits until the sink holds what `found` finds, for at most `ms`. */
  waitFor<T>(found: () => T | undefined, what: string, ms = 20_000): Promise<T> {
    return new Promise((resolve, reject) => {
      const check = () => {
        const value = found();
        if (value === undefined) return;
        clearTimeout(timer);
        this.#listeners.delete(check);
        resolve(value);
      };
      const timer = setTimeout(() => {
        this.#listeners.delete(check);
        reject(new Error(`Timed out waiting for ${what}`));
      }, ms);
      this.#listeners.add(check);
      check();
    });
  }

  close(): Promise<void> {
    return new Promise((resolve) => this.#server.close(() => resolve()));
  }
}

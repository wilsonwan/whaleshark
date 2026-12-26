import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { WrongTries } from "./links.ts";
import type { GuestSocket } from "./socket.ts";
import { refusalMs } from "./web.ts";
import type { Answer, HookLimits } from "./wire.ts";

const fields = [
  "x-hub-signature-256",
  "x-github-event",
  "x-github-delivery",
  "x-webhook-signature",
  "x-webhook-timestamp",
  "x-webhook-id",
  "x-webhook-event",
];

function reply(response: ServerResponse, status: number, text = "") {
  response.writeHead(status, { Connection: "close", "Content-Length": text.length });
  response.end(text);
}

export class Hooks {
  readonly #server;
  readonly #limits: HookLimits;
  readonly #tell: (answer: Answer) => void;
  readonly #wrong = new WrongTries();
  readonly #pending = new Map<
    number,
    { socket: GuestSocket; response: ServerResponse; at: number }
  >();
  #proof: { ask: string; word: string } | undefined;

  constructor(limits: HookLimits, tell: (answer: Answer) => void) {
    this.#limits = limits;
    this.#tell = tell;
    this.#server = createServer({ maxHeaderSize: limits.headers }, (request, response) =>
      this.#read(request, response),
    );
    this.#server.maxHeadersCount = 0;
    this.#server.on("clientError", (error, socket) => {
      if ("code" in error && error.code === "HPE_HEADER_OVERFLOW")
        socket.end(
          "HTTP/1.1 413 Content Too Large\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
        );
      else socket.destroy();
    });
    this.#server.on("upgrade", (_request, socket) => socket.destroy());
  }
  expect(ask: string, word: string) {
    this.#proof = { ask, word };
  }
  connect(socket: GuestSocket) {
    socket.on("error", () => socket.destroy());
    socket.once("close", () => this.#pending.delete(socket.connection));
    socket.endFor(this.#limits.timeout);
    this.#server.emit("connection", socket);
  }
  #read(request: IncomingMessage, response: ServerResponse) {
    const socket = request.socket as unknown as GuestSocket;
    request.on("error", () => socket.destroy());
    response.on("error", () => socket.destroy());
    if (socket.answering) return;
    socket.answering++;
    const hook = /^\/hook\/([A-Za-z0-9_-]{22})$/.exec(request.url ?? "")?.[1];
    if (request.method !== "POST" || !hook) return reply(response, 404);
    if (socket.own && this.#proof?.ask === hook) {
      const { word } = this.#proof;
      this.#proof = undefined;
      return reply(response, 200, word);
    }
    if (this.#wrong.blocked(socket, performance.now())) return reply(response, 429);
    if (Number(request.headers["content-length"]) > this.#limits.body) return reply(response, 413);
    const body = Buffer.allocUnsafe(Number(request.headers["content-length"] ?? this.#limits.body));
    let size = 0;
    request.on("data", (bytes: Buffer) => {
      if (size > this.#limits.body) return;
      size += bytes.length;
      if (size > this.#limits.body) return reply(response, 413);
      bytes.copy(body, size - bytes.length);
    });
    request.on("end", () => {
      if (size > this.#limits.body || socket.destroyed) return;
      const headers: Record<string, string> = {};
      for (const field of fields) {
        const value = request.headers[field];
        if (typeof value === "string") headers[field] = value;
      }
      const { connection } = socket;
      this.#pending.set(connection, { socket, response, at: performance.now() });
      this.#tell({
        kind: "delivery",
        connection,
        hook,
        headers,
        body: body.toString("base64", 0, size),
      });
    });
  }
  result(connection: number, status: number) {
    const pending = this.#pending.get(connection);
    if (!pending) return;
    this.#pending.delete(connection);
    const { socket, response, at } = pending;
    if (status !== 401) return reply(response, status);
    this.#wrong.add(socket.address, performance.now());
    setTimeout(() => reply(response, status), Math.max(0, at + refusalMs - performance.now()));
  }
}

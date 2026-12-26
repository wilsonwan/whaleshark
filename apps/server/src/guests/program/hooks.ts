import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { WrongTries } from "./links.ts";
import type { GuestSocket } from "./socket.ts";
import { refusalMs } from "./web.ts";
import { maxHookUploadBytes, hookBodyTimeoutMs, type Answer, type HookLimits } from "./wire.ts";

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
    { socket: GuestSocket; response: ServerResponse; at: number; oversized: boolean }
  >();
  #large: number | undefined;
  #resume: (() => void) | undefined;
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
    socket.once("close", () => {
      this.#pending.delete(socket.connection);
      if (this.#large === socket.connection) {
        this.#large = undefined;
        this.#resume = undefined;
      }
    });
    socket.endIn(this.#limits.timeout);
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
    const headers: Record<string, string> = {};
    for (const field of fields) {
      const value = request.headers[field];
      if (typeof value === "string") headers[field] = value;
    }
    const { connection } = socket;
    const limit = this.#limits.body;
    const length = Number(request.headers["content-length"] ?? limit);
    if (length > maxHookUploadBytes || (length > limit && this.#large !== undefined))
      return reply(response, 413);
    socket.endFor(hookBodyTimeoutMs);
    if (length > limit) this.#large = connection;
    const body = Buffer.allocUnsafe(Math.min(limit, length));
    let size = 0;
    let total = 0;
    let ended = false;
    let rejected = false;
    let oversized = false;
    const send = (more: boolean) => {
      this.#tell({
        kind: "delivery",
        connection,
        hook,
        headers,
        body: body.toString("base64", 0, size),
        ...(oversized && { more }),
      });
    };
    const finish = () => {
      if (socket.destroyed || rejected) return;
      this.#pending.set(connection, { socket, response, at: performance.now(), oversized });
      send(false);
    };
    const read = (bytes: Buffer) => {
      if (rejected || socket.destroyed) return;
      const copied = bytes.copy(body, size);
      size += copied;
      if (copied === bytes.length) return;
      this.#large = connection;
      oversized = true;
      request.pause();
      this.#resume = () => {
        size = 0;
        read(bytes.subarray(copied));
        if (this.#resume) return;
        if (ended) finish();
        else request.resume();
      };
      send(true);
    };
    request.on("data", (bytes: Buffer) => {
      total += bytes.length;
      if (
        total > maxHookUploadBytes ||
        (total > limit && this.#large !== undefined && this.#large !== connection)
      ) {
        rejected = true;
        request.pause();
        return reply(response, 413);
      }
      read(bytes);
    });
    request.on("end", () => {
      ended = true;
      if (connection !== this.#large || !this.#resume) finish();
    });
  }
  result(connection: number, status: number) {
    if (connection === this.#large && this.#resume) {
      const resume = this.#resume;
      this.#resume = undefined;
      resume();
      return;
    }
    const pending = this.#pending.get(connection);
    if (!pending) return;
    this.#pending.delete(connection);
    const { socket, response, at, oversized } = pending;
    if (status === 401) this.#wrong.add(socket.address, performance.now());
    if (oversized) return reply(response, 413);
    if (status !== 401) return reply(response, status);
    setTimeout(() => reply(response, status), Math.max(0, at + refusalMs - performance.now()));
  }
}

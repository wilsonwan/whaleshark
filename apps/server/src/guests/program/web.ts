import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { hashOf, lastLineMs, WrongTries, type Line, type Link, type Links } from "./links.ts";
import type { GuestSocket } from "./socket.ts";
import { maxSuggestionLength, type Answer } from "./wire.ts";

/** How long a connection may take to send a whole request, and may stay open between two. */
export const requestMs = 10_000;
export const betweenMs = 10_000;
const aliveMs = 20_000;
/** How long a guest may take to read a whole answer. */
const answerMs = 60_000;
/** A browser sends the cookies of every other page under the same name along. */
export const maxHeaderBytes = 16 * 1024;
export const maxBodyBytes = 32 * 1024;
const maxRequestsOfOne = 20;
/** When a refusal is said, counted from the end of its request. */
export const refusalMs = 250;
/** What waits for a slow reader before it is cut off. */
export const maxPending = 1024 * 1024;
const maxWords = 4;

const policy = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "require-trusted-types-for 'script'",
  "trusted-types 'none'",
].join("; ");

export const headers = {
  "Content-Security-Policy": policy,
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "camera=(), geolocation=(), microphone=(), payment=(), usb=()",
};

const types: Readonly<Record<string, string>> = {
  html: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
};

const idPattern = /^[A-Za-z0-9_-]{16}$/;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;

type Body = Readonly<Record<string, unknown>>;

function readBody(request: IncomingMessage): Promise<Body | undefined> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let held = 0;
    request.on("data", (chunk: Buffer) => {
      held += chunk.length;
      if (held > maxBodyBytes) resolve(undefined);
      else chunks.push(chunk);
    });
    request.on("error", () => resolve(undefined));
    request.on("close", () => resolve(undefined));
    request.on("end", () => {
      try {
        const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        resolve(typeof body === "object" && body !== null ? (body as Body) : undefined);
      } catch {
        resolve(undefined);
      }
    });
  });
}

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** A request to do something, read as a whole. */
interface Asked {
  id: string;
  /** What names the browser that opened the link. The page sends it with every request. */
  key: string | undefined;
  body: Body;
  /** Under which address of the page it came. */
  origin: string;
  /** When its last byte came, by the clock of `performance`. */
  at: number;
  response: ServerResponse;
  socket: GuestSocket;
}

export interface WebOptions {
  /** The fixed files of the page, by their paths. */
  pages: ReadonlyMap<string, string>;
  links: Links;
  /** The right key of a link came on a connection. */
  welcome: (link: Link, socket: GuestSocket) => void;
  tell: (answer: Answer) => void;
}

/** Answers the browsers of guests. It knows the page's files and four things to ask, and no more. */
export class Web {
  readonly #options: WebOptions;
  readonly #wrong = new WrongTries();
  /** The links whose number of streams the server does not know yet. */
  readonly #changed = new Set<Link>();
  readonly #server;
  readonly #words = new Map<string, string>();
  #origins: ReadonlyMap<string, string> = new Map();

  constructor(options: WebOptions) {
    this.#options = options;
    this.#server = createServer({ maxHeaderSize: maxHeaderBytes }, (request, response) => {
      void this.#answer(request, response).catch(() => request.destroy());
    });
    this.#server.maxRequestsPerSocket = maxRequestsOfOne;
    this.#server.maxHeadersCount = 64;
    this.#server.on("clientError", (_error, socket) => socket.destroy());
    this.#server.on("upgrade", (_request, socket) => socket.destroy());
  }

  /** The addresses under which the page is reached. A request for any other name is refused. */
  allow(origins: readonly string[]): void {
    this.#origins = new Map(origins.map((origin) => [new URL(origin).host, origin]));
  }

  /** Answers the first request for this path with the word. Only the last few are waited for. */
  expect(ask: string, word: string): void {
    this.#words.set(`/here/${ask}`, word);
    const [oldest] = this.#words.keys();
    if (this.#words.size > maxWords && oldest !== undefined) this.#words.delete(oldest);
  }

  connect(socket: GuestSocket): void {
    socket.on("error", () => socket.destroy());
    socket.endIn(requestMs);
    this.#server.emit("connection", socket);
  }

  /** Tells what changed since the last time. Called at a steady pace, so no guest can set it. */
  report(): void {
    const { tell } = this.#options;
    for (const link of this.#changed)
      tell({ kind: "watching", link: link.id, count: link.streams.size });
    this.#changed.clear();
    const { refused } = this.#wrong;
    this.#wrong.refused = 0;
    if (refused) tell({ kind: "refused", count: refused });
  }

  #send(
    response: ServerResponse,
    status: number,
    type: string,
    text: string,
    more: Record<string, string> = {},
  ): void {
    if (response.headersSent || response.destroyed) return;
    (response.req.socket as unknown as GuestSocket).endIn(answerMs);
    response.writeHead(status, {
      ...headers,
      "Content-Type": type,
      "Content-Length": Buffer.byteLength(text),
      ...more,
    });
    response.end(text);
  }

  #json(response: ServerResponse, status: number, body: object, more?: Record<string, string>) {
    this.#send(response, status, "application/json", JSON.stringify(body), more);
  }

  #nothing(response: ServerResponse): void {
    this.#send(response, 404, "text/plain; charset=utf-8", "Not found");
  }

  async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const socket = request.socket as unknown as GuestSocket;
    response.on("finish", () => socket.endIn(betweenMs));
    const asked = () => {
      socket.answering++;
      response.on("close", () => socket.answering--);
    };
    response.on("error", () => socket.destroy());
    const origin = this.#originOf(request);
    if (origin === undefined) {
      this.#send(response, 421, "text/plain; charset=utf-8", "Wrong address", {
        Connection: "close",
      });
      return;
    }
    const act = request.method === "POST" ? this.#acts[request.url ?? ""] : undefined;
    const length = request.headers["content-length"] ?? "0";
    const isEndless = request.headers["transfer-encoding"] !== undefined;
    if (act ? Number(length) > maxBodyBytes : isEndless || length !== "0") {
      this.#json(response, 400, { say: "refused" }, { Connection: "close" });
      return;
    }
    const page = this.#options.pages.get(request.url ?? "");
    if (page !== undefined && (request.method === "GET" || request.method === "HEAD")) {
      asked();
      const type = request.url === "/" ? "html" : (request.url ?? "").split(".").at(-1);
      this.#send(response, 200, types[type ?? ""] ?? "text/plain", page);
      return;
    }
    const word = request.method === "GET" ? this.#words.get(request.url ?? "") : undefined;
    if (word !== undefined) {
      this.#words.delete(request.url ?? "");
      this.#send(response, 200, "text/plain; charset=utf-8", word, { Connection: "close" });
      return;
    }
    if (!act) return this.#nothing(response);
    if (
      request.headers.origin !== origin ||
      (request.headers["sec-fetch-site"] ?? "same-origin") !== "same-origin" ||
      request.headers["content-type"] !== "application/json"
    ) {
      this.#json(response, 403, { say: "refused" }, { Connection: "close" });
      return;
    }
    const body = await readBody(request);
    const id = body?.id;
    if (!body || typeof id !== "string" || !idPattern.test(id)) {
      this.#json(response, 400, { say: "refused" }, { Connection: "close" });
      return;
    }
    asked();
    socket.endIn(undefined);
    const key = typeof body.key === "string" && tokenPattern.test(body.key) ? body.key : undefined;
    await act({ id, key, body, origin, at: performance.now(), response, socket });
  }

  #originOf(request: IncomingMessage): string | undefined {
    const names = request.rawHeaders.filter(
      (name, index) => index % 2 === 0 && name.toLowerCase() === "host",
    );
    return names.length === 1 ? this.#origins.get(request.headers.host ?? "") : undefined;
  }

  readonly #acts: Readonly<Record<string, (asked: Asked) => Promise<void> | void>> = {
    "/open": (asked) => this.#open(asked),
    "/watch": (asked) => this.#guest(asked, (link) => this.#watch(link, asked)),
    "/older": (asked) =>
      this.#guest(asked, (link) => {
        const { before } = asked.body;
        if (isCount(before)) this.#json(asked.response, 200, link.older(before));
        else this.#json(asked.response, 400, { say: "refused" });
      }),
    "/suggest": (asked) =>
      this.#guest(asked, (link) => this.#suggest(link, asked.body, asked.response)),
  };

  /** Goes on for a browser that holds the key of the link, and for no other. */
  #guest(asked: Asked, go: (link: Link) => Promise<void> | void): Promise<void> | void {
    const { id, key, origin, socket } = asked;
    const link = this.#options.links.find(id, "key", key, origin, Date.now());
    if (!link) return this.#refuse(asked);
    this.#welcome(link, socket);
    return go(link);
  }

  #welcome(link: Link, socket: GuestSocket): void {
    if (socket.destroyed) return;
    this.#wrong.trust(socket.address);
    this.#options.welcome(link, socket);
    link.welcome(socket);
  }

  /** Says the same of every link that does not work, after the same time. */
  async #refuse({ at, socket, response }: Asked): Promise<void> {
    const now = Date.now();
    if (this.#wrong.blocked(socket, now)) return void socket.destroy();
    this.#wrong.add(socket.address, now);
    await sleep(Math.max(0, at + refusalMs - performance.now()));
    this.#json(response, 404, { say: "ended" });
  }

  async #open(asked: Asked): Promise<void> {
    const { id, body, key, origin, response, socket } = asked;
    const { links, tell } = this.#options;
    const secret = typeof body.secret === "string" ? body.secret : undefined;
    const link = links.find(id, "secret", secret, origin, Date.now());
    if (!link) return this.#refuse(asked);
    if (key === undefined) return this.#json(response, 400, { say: "refused" });
    const hash = hashOf(key);
    let ok: boolean;
    if (link.key) ok = link.key.equals(Buffer.from(hash, "base64"));
    else if (link.opening) {
      const { key: first, done } = link.opening;
      ok = (await done) && first === hash;
    } else {
      let settle: (ok: boolean) => void = () => {};
      const done = new Promise<boolean>((resolve) => (settle = resolve));
      link.opening = { key: hash, done, settle };
      tell({ kind: "opened", link: id, key: hash });
      ok = await done;
      if (ok) link.key = Buffer.from(hash, "base64");
    }
    if (!ok) return this.#json(response, 409, { say: "opened" });
    this.#welcome(link, socket);
    this.#json(response, 200, { say: "open" });
  }

  #watch(link: Link, { body, response, socket }: Asked): void {
    const write = (line: Line | { kind: "alive" }) => {
      if (response.destroyed || response.writableEnded) return;
      response.write(`${JSON.stringify(line)}\n`);
      if (response.writableLength > maxPending) response.destroy();
    };
    const stream = {
      send: write,
      end() {
        clearInterval(alive);
        response.end();
        socket.endFor(lastLineMs);
      },
    };
    if (!link.join(stream)) return this.#json(response, 429, { say: "full" });
    socket.streams++;
    const alive = setInterval(() => write({ kind: "alive" }), aliveMs);
    response.on("close", () => {
      clearInterval(alive);
      socket.streams--;
      if (link.streams.delete(stream)) this.#changed.add(link);
    });
    response.writeHead(200, { ...headers, "Content-Type": "application/x-ndjson" });
    const copy = typeof body.copy === "string" ? body.copy : undefined;
    write(link.start(copy, isCount(body.rev) ? body.rev : 0));
    this.#changed.add(link);
  }

  async #suggest(link: Link, body: Body, response: ServerResponse): Promise<void> {
    const { text } = body;
    if (
      !link.suggest ||
      typeof text !== "string" ||
      !text.trim() ||
      Array.from(text).length > maxSuggestionLength
    )
      return this.#json(response, 400, { say: "refused" });
    if (link.suggesting) return this.#json(response, 409, { say: "waiting" });
    if (!link.maySuggest(Date.now())) return this.#json(response, 429, { say: "limit" });
    const answer = await new Promise<string>((resolve) => {
      link.suggesting = resolve;
      this.#options.tell({ kind: "suggestion", link: link.id, text });
    });
    link.suggesting = undefined;
    this.#json(response, answer === "taken" ? 200 : 409, { say: answer });
  }
}

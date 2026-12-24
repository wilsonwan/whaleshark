import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { hashOf, newCookie, WrongTries, type Line, type Link, type Links } from "./links.ts";
import type { GuestSocket } from "./socket.ts";
import { maxSuggestionLength, type Answer } from "./wire.ts";

/** How long a connection may take to send a whole request, and may stay open between two. */
export const requestMs = 15_000;
export const betweenMs = 10_000;
const aliveMs = 20_000;
/** How long a guest may take to read a whole answer, and the last line of a link that ended. */
const answerMs = 60_000;
export const lastLineMs = 1000;
export const maxHeaderBytes = 8 * 1024;
export const maxBodyBytes = 32 * 1024;
const maxRequestsOfOne = 100;
/** What waits for a slow reader before it is cut off. */
export const maxPending = 1024 * 1024;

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

const cookieName = (id: string) => `__Host-guest-${id}`;
const idPattern = /^[A-Za-z0-9_-]{16}$/;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;

function cookieOf(request: IncomingMessage, id: string): string | undefined {
  const start = `${cookieName(id)}=`;
  for (const part of (request.headers.cookie ?? "").split(";")) {
    const pair = part.trim();
    if (!pair.startsWith(start)) continue;
    const value = pair.slice(start.length);
    return tokenPattern.test(value) ? value : undefined;
  }
  return undefined;
}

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

export interface WebOptions {
  /** The fixed files of the page, by their paths. */
  pages: ReadonlyMap<string, string>;
  links: Links;
  tell: (answer: Answer) => void;
}

/** Answers the browsers of guests. It knows the page's files and four things to ask, and no more. */
export class Web {
  readonly #options: WebOptions;
  readonly #wrong = new WrongTries();
  /** The links whose number of streams the server does not know yet. */
  readonly #changed = new Set<Link>();
  readonly #server;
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
    socket.endIn(requestMs);
    response.on("finish", () => socket.endIn(betweenMs));
    response.on("error", () => socket.destroy());
    const origin = this.#originOf(request);
    if (origin === undefined) {
      this.#send(response, 421, "text/plain; charset=utf-8", "Wrong address", {
        Connection: "close",
      });
      return;
    }
    const page = this.#options.pages.get(request.url ?? "");
    if (page !== undefined && (request.method === "GET" || request.method === "HEAD")) {
      const type = request.url === "/" ? "html" : (request.url ?? "").split(".").at(-1);
      this.#send(response, 200, types[type ?? ""] ?? "text/plain", page);
      return;
    }
    const act = request.method === "POST" ? this.#acts[request.url ?? ""] : undefined;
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
    socket.endIn(undefined);
    await act(id, body, request, response, socket);
  }

  #originOf(request: IncomingMessage): string | undefined {
    const names = request.rawHeaders.filter(
      (name, index) => index % 2 === 0 && name.toLowerCase() === "host",
    );
    return names.length === 1 ? this.#origins.get(request.headers.host ?? "") : undefined;
  }

  readonly #acts: Readonly<
    Record<
      string,
      (
        id: string,
        body: Body,
        request: IncomingMessage,
        response: ServerResponse,
        socket: GuestSocket,
      ) => Promise<void> | void
    >
  > = {
    "/open": (id, body, request, response, socket) =>
      this.#open(id, body, request, response, socket),
    "/watch": (id, body, request, response, socket) =>
      this.#guest(id, request, response, socket, (link) =>
        this.#watch(link, body, response, socket),
      ),
    "/older": (id, body, request, response, socket) =>
      this.#guest(id, request, response, socket, (link) => {
        if (isCount(body.before)) this.#json(response, 200, link.older(body.before));
        else this.#json(response, 400, { say: "refused" });
      }),
    "/suggest": (id, body, request, response, socket) =>
      this.#guest(id, request, response, socket, (link) => this.#suggest(link, body, response)),
  };

  /** Goes on for a browser that holds the cookie of the link, and for no other. */
  #guest(
    id: string,
    request: IncomingMessage,
    response: ServerResponse,
    socket: GuestSocket,
    go: (link: Link) => Promise<void> | void,
  ): Promise<void> | void {
    const now = Date.now();
    const link = this.#options.links.find(id, "cookie", cookieOf(request, id), now);
    if (link) {
      socket.known = true;
      return go(link);
    }
    this.#refuse(socket.address, now, response);
  }

  #refuse(address: string, now: number, response: ServerResponse): void {
    if (this.#wrong.blocked(address, now)) {
      this.#json(response, 429, { say: "later" }, { "Retry-After": "60" });
      return;
    }
    this.#wrong.add(address, now);
    this.#json(response, 404, { say: "ended" });
  }

  async #open(
    id: string,
    body: Body,
    request: IncomingMessage,
    response: ServerResponse,
    socket: GuestSocket,
  ): Promise<void> {
    const { links, tell } = this.#options;
    const now = Date.now();
    const known = links.find(id, "cookie", cookieOf(request, id), now);
    const secret = typeof body.secret === "string" ? body.secret : undefined;
    const link = links.find(id, "secret", secret, now);
    if (known) {
      socket.known = true;
      return this.#json(response, 200, { say: "open" });
    }
    if (!link) return this.#refuse(socket.address, now, response);
    if (link.cookie || link.opening) return this.#json(response, 409, { say: "opened" });
    const cookie = newCookie();
    const hash = hashOf(cookie);
    const first = await new Promise<boolean>((resolve) => {
      link.opening = resolve;
      tell({ kind: "opened", link: id, cookie: hash });
    });
    link.opening = undefined;
    if (!first) return this.#json(response, 409, { say: "opened" });
    link.cookie = Buffer.from(hash, "base64");
    socket.known = true;
    const seconds = Math.max(1, Math.floor((link.until - now) / 1000));
    this.#json(
      response,
      200,
      { say: "open" },
      {
        "Set-Cookie": `${cookieName(id)}=${cookie}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Strict`,
      },
    );
  }

  #watch(link: Link, body: Body, response: ServerResponse, socket: GuestSocket): void {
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
    const alive = setInterval(() => write({ kind: "alive" }), aliveMs);
    response.on("close", () => {
      clearInterval(alive);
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

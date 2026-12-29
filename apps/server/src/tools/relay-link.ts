import { createHash, randomUUID } from "node:crypto";
import type { Writable } from "node:stream";
import { HttpTransport, type HttpOptions } from "./http-transport.ts";
import { CommandConnection, type LocalCommand } from "./command-connection.ts";
import type { GivenSecrets } from "../given-secrets.ts";
import { genAi } from "../record/genai.ts";
import { known, record, type Attributes, type Span } from "../record/index.ts";
import { runningTurn } from "../record/turns.ts";
import type { SessionClock } from "../timeline.ts";
import {
  LinkBuffers,
  StdioTransport,
  startMs,
  replyMs,
  RelayWriter,
  type Payload,
  type RelayBudget,
} from "./relay-buffers.ts";
import { parseExactly } from "../hub/exact-json.ts";
import { advertise, type McpApps } from "../mcp/apps.ts";
import { decodeMessage, isId, validResult, type Id, type Message } from "./relay-message.ts";

export { startMs, replyMs };

/** Where the answer to one request goes: a `ServerResponse`, or what stands in for one. */
export interface RelayAnswer extends Writable {
  readonly headersSent: boolean;
  writeHead(status: number, headers?: Record<string, string>): this;
  flushHeaders(): void;
}
export const maxRequests = 16;
const badLink = "The MCP server connection ended.";
const tooMany = "Too many unanswered MCP requests.";
const headers = { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" };
const event = (text: string) => "event: message\ndata: " + text + "\n\n";
function failure(id: Id, message: string) {
  return JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message } });
}
export function refuse(res: RelayAnswer, id: Id, message: string) {
  res.writeHead(200, { "Content-Type": "application/json" }).end(failure(id, message));
}

interface Request {
  toolRevision?: number;
  firstPage?: boolean;
  capture?: (result: Record<string, unknown>) => void;
  span?: Span;
  method: string;
  progress?: string;
  timer: unknown;
  stream?: RelayWriter;
  releaseId?: () => void;
  replying?: boolean;
}

interface Options {
  used?: () => void;
  apps?: McpApps;
  hub?: boolean;
  http?: HttpOptions;
  command?: LocalCommand;
  clock: SessionClock;
  budget: RelayBudget;
  name: string;
  secrets: GivenSecrets;
  established?: () => void;
  ended: () => void;
  refused: (limit: string) => void;
  /** What the record says of each request. */
  about?: Attributes;
}

function key(id: Id) {
  return createHash("sha256").update(JSON.stringify(id)).digest("base64url");
}

export class RelayLink {
  toolRevision = 0;
  overflowed = false;
  id?: string;
  readonly reading = new AbortController();
  #http?: HttpTransport;
  #command?: CommandConnection;
  #phase: "starting" | "initialized" | "ready" | "closed" = "starting";
  #handshakeTimer?: unknown;
  #version?: string;
  #client = new Map<Id, Request>();
  #server = new Map<Id, Request>();
  #seenClient = new Set<string>();
  #seenServer = new Set<string>();
  #options: Options;
  #stdio?: StdioTransport;
  #get?: { writer: RelayWriter; open: boolean };
  #waiting: Payload[] = [];
  #buffers: LinkBuffers;
  #writers = new Set<RelayWriter>();
  #bearer?: string;
  #tokens = new Map<
    string,
    {
      active: number;
      fromServer: ReturnType<GivenSecrets["messageChecks"]>;
      fromClient: ReturnType<GivenSecrets["messageChecks"]>;
    }
  >();
  #fromServer?: ReturnType<GivenSecrets["messageChecks"]>;
  #fromClient?: ReturnType<GivenSecrets["messageChecks"]>;

  constructor(options: Options) {
    this.#options = options;
    this.#buffers = new LinkBuffers(options.budget, () => {
      this.overflowed = true;
      options.refused("64 messages, 4 MiB per link or 64 MiB overall");
      this.close();
    });
    if (options.http) {
      const credentials = Object.values(options.http.credentials);
      this.#checks(credentials);
      this.#http = new HttpTransport(options.http, {
        clock: options.clock,
        buffers: this.#buffers,
        name: options.name,
        version: () => this.#version,
        session: (id) => {
          this.#fromServer = options.secrets.messageChecks([...credentials, id]);
        },
        screen: (access, text) => {
          this.bearer(access);
          const checks = this.#tokens.get(access)!;
          if (text && !decodeMessage(Buffer.from(text), options.secrets.messageChecks([access])()))
            throw new Error();
          checks.active++;
          return () => {
            if (!--checks.active && access !== this.#bearer) this.#tokens.delete(access);
          };
        },
        refused: (id, reason) => {
          if (this.starting) return this.close(reason);
          const target = this.#finish(this.#client, id);
          target?.stream?.send({ text: event(failure(id, reason)), end: true, release: () => {} });
        },
        accepted: (hash) => this.#finish(this.#server, hash),
        close: (reason) => this.close(reason),
        receive: (bytes, source, json) => {
          const decoded = decodeMessage(bytes, this.#screen("fromServer"));
          if (!decoded) throw new Error();
          const { message, compact } = decoded;
          const answer = message.kind === "response";
          if (answer ? message.id !== source : json) throw new Error();
          this.#receive(message, compact, source);
          return answer;
        },
      });
    } else {
      this.#stdio = new StdioTransport(this.#buffers, () => {
        options.refused("256 KiB command line");
        this.close();
      });
      if (options.command) {
        this.#checks(options.command.credentials);
        this.#command = new CommandConnection(options.command, {
          name: options.name,
          clock: options.clock,
          refused: options.refused,
          buffers: this.#buffers,
          stdio: this.#stdio,
          pending: () => !!(this.#client.size || this.#server.size),
          read: (chunk) => this.read(chunk),
          answer: (text) => {
            const decoded = decodeMessage(Buffer.from(text), this.#fromServer?.());
            if (!decoded || decoded.message.kind !== "response") return this.close();
            const target = this.#client.get(decoded.message.id);
            if (target?.method === "tools/list") target.toolRevision = this.toolRevision;
            this.#receive(decoded.message, decoded.compact);
          },
          reset: () => {
            this.#buffers.resetLine();
            this.#seenServer.clear();
          },
          close: (reason) => this.close(reason),
        });
      }
    }
  }

  bearer(access: string) {
    if (this.#bearer === access) return;
    if (this.#bearer && !this.#tokens.get(this.#bearer)?.active) this.#tokens.delete(this.#bearer);
    this.#bearer = access;
    if (!this.#tokens.has(access)) {
      const checks = () => this.#options.secrets.messageChecks([access]);
      this.#tokens.set(access, { active: 0, fromClient: checks(), fromServer: checks() });
    }
  }

  #screen(direction: "fromServer" | "fromClient") {
    const base = direction === "fromServer" ? this.#fromServer : this.#fromClient;
    const checks = Array.from(this.#tokens.values(), (entry) => entry[direction]());
    if (base) checks.push(base());
    return (text: string) => checks.some((check) => check(text));
  }

  reserveBody(size: number) {
    return this.#buffers.hold(size);
  }

  get hub() {
    return this.#options.hub === true;
  }

  get starting() {
    return this.#phase === "starting";
  }
  get closed() {
    return this.#phase === "closed";
  }

  #checks(credentials: string[]) {
    this.#fromServer = this.#options.secrets.messageChecks(credentials);
    this.#fromClient = this.#options.secrets.messageChecks(credentials);
  }

  attach(stdin: Writable, credentials: string[]) {
    this.#checks(credentials);
    if (
      !this.#stdio!.attach(stdin, (text) => !!decodeMessage(Buffer.from(text), this.#fromClient!()))
    )
      this.close();
  }

  handle(
    res: RelayAnswer,
    method: string,
    version: string | undefined,
    body: ReturnType<typeof decodeMessage>,
    elapsed: number,
    fromApp = false,
  ) {
    if (version !== undefined && this.#version !== undefined && version !== this.#version)
      return res.writeHead(400).end();
    if (method === "DELETE") {
      this.close();
      if (this.#http) return this.#http.send({ method: "DELETE", res });
      return res.writeHead(200).end();
    }
    if (this.#http?.full) {
      if (this.starting) this.close();
      return res.writeHead(503).end();
    }
    if (method === "GET") {
      if (this.#get) return res.writeHead(409).end();
      const writer = this.#stream(res);
      const get = { writer, open: false };
      this.#get = get;
      const open = () => {
        res.writeHead(200, headers);
        res.flushHeaders();
        get.open = true;
        this.#flush(writer);
      };
      res.once("close", () => {
        if (this.#get === get) this.#get = undefined;
      });
      if (this.#http)
        this.#http.send({
          method: "GET",
          res,
          open,
          end: () => {
            get.open = false;
            writer.end();
          },
        });
      else open();
      return;
    }
    if (!body) return res.writeHead(400).end();
    const { message, compact } = body;
    if (this.#fromClient && !decodeMessage(Buffer.from(compact), this.#screen("fromClient"))) {
      this.close();
      return res.writeHead(400).end();
    }
    if (
      this.#phase === "initialized" &&
      message.kind === "notification" &&
      message.method === "notifications/initialized"
    ) {
      this.#options.clock.clearTimeout(this.#handshakeTimer);
      this.#handshakeTimer = undefined;
      this.#phase = "ready";
    } else if (this.starting) {
      if (message.kind !== "request" || message.method !== "initialize")
        return res.writeHead(400).end();
    } else if (
      message.kind !== "response" &&
      (message.method === "initialize" ||
        message.method === "notifications/initialized" ||
        (this.#phase !== "ready" && message.method !== "ping"))
    ) {
      return res.writeHead(400).end();
    }
    let replyTo: string | undefined;
    if (message.kind === "request") {
      const { id, method } = message;
      if (this.#seenClient.has(key(id))) return res.writeHead(400).end();
      if (!this.#remember(this.#seenClient, id)) return refuse(res, id, badLink);
      if (this.#client.size >= maxRequests) {
        this.#options.refused("16 client requests");
        return refuse(res, id, tooMany);
      }
      const releaseId = this.#buffers.hold(Buffer.byteLength(JSON.stringify(id)), false);
      if (!releaseId) return refuse(res, id, badLink);
      const stream = this.#stream(res);
      const { about } = this.#options;
      const parent = runningTurn(about?.[genAi.conversation]) ?? record.remote;
      const request: Request = {
        toolRevision: method === "tools/list" ? this.toolRevision : undefined,
        firstPage:
          method === "tools/list" &&
          !(JSON.parse(compact) as { params?: { cursor?: string } }).params?.cursor,
        capture:
          !fromApp && method === "tools/call"
            ? this.#options.apps?.capture(this, compact)
            : undefined,
        span: record.start(
          "mcp",
          { ...about, [genAi.mcpMethod]: known(genAi.mcpMethod, method) },
          parent ? { parent } : { root: true },
        ),
        method: method === "initialize" || method === "tools/list" ? method : "other",
        progress: message.progress === undefined ? undefined : key(message.progress),
        stream,
        releaseId,
        timer: this.#timer(this.starting ? startMs : replyMs, elapsed),
      };
      this.#client.set(id, request);
      res.once("close", () => {
        request.stream = undefined;
      });
      if (!this.starting) {
        res.writeHead(200, headers);
        this.#flush(stream);
      }
    } else if (message.kind === "response") {
      replyTo = key(message.id);
      const target = this.#server.get(replyTo);
      if (!target || target.replying || !validResult(target.method, message.result))
        return res.writeHead(400).end();
      target.replying = true;
    } else if (message.method === "notifications/cancelled") {
      if (this.#cancel(this.#client, message)) return res.writeHead(202).end();
    }
    const span = message.kind === "request" ? this.#client.get(message.id)?.span : undefined;
    const isWritten = record.run(span, () =>
      this.#write(
        this.#options.apps && message.kind === "request" && message.method === "initialize"
          ? advertise(compact)
          : compact,
        message,
        res,
        replyTo,
        elapsed,
      ),
    );
    if (!isWritten) {
      if (!res.headersSent) res.writeHead(503).end();
      return;
    }
    if (message.kind === "request" && message.method === "tools/call") this.#options.used?.();
    if (!this.#http && message.kind !== "request") {
      if (replyTo) this.#finish(this.#server, replyTo);
      res.writeHead(202).end();
    }
  }

  #remember(seen: Set<string>, id: Id) {
    if (seen.size >= 65536) {
      this.#options.refused("65536 request ids per direction");
      this.close();
      return false;
    }
    seen.add(key(id));
    return true;
  }

  #timer(ms: number, elapsed = 0) {
    return this.#options.clock.setTimeout(
      () => {
        this.#options.refused(ms === startMs ? "30 second start" : "5 minute response");
        this.close(
          ms === startMs
            ? "The MCP server " + this.#options.name + " did not start within 30 seconds."
            : badLink,
        );
      },
      Math.max(0, ms - elapsed),
    );
  }

  #stream(res: RelayAnswer) {
    const stream = new RelayWriter(res);
    this.#writers.add(stream);
    res.once("close", () => this.#writers.delete(stream));
    return stream;
  }

  #write(text: string, message?: Message, res?: RelayAnswer, replyTo?: string, elapsed = 0) {
    const id = message?.kind === "request" ? message.id : undefined;
    const request = id === undefined ? undefined : key(id);
    if (this.#command && message) return this.#command.write(text, message, request, elapsed);
    if (this.#http) {
      const release = this.#buffers.hold(Buffer.byteLength(text));
      if (!release) return false;
      this.#http.send({
        method: "POST",
        payload: { text, release, request },
        replyTo,
        id,
        res: id === undefined ? res : undefined,
      });
      return true;
    }
    return this.#stdio!.write(text, request);
  }

  #flush(stream: RelayWriter) {
    for (const pending of this.#waiting.splice(0)) stream.send(pending);
  }

  #finish(map: Map<Id, Request>, id: Id) {
    const request = map.get(id);
    if (!request) return;
    request.span?.end({ "whaleshark.outcome": "cancelled" });
    request.releaseId?.();
    this.#options.clock.clearTimeout(request.timer);
    map.delete(id);
    this.#command?.settled();
    return request;
  }

  #cancel(map: Map<Id, Request>, message: Extract<Message, { kind: "notification" }>) {
    const id = message.params?.requestId;
    if (!isId(id)) return true;
    const hash = key(id);
    const stored = map === this.#client ? id : hash;
    if (map.get(stored)?.method === "initialize") return true;
    const target = this.#finish(map, stored);
    if (!target) return true;
    if (map === this.#client) {
      target.stream?.clear();
      target.stream?.stream.end();
      this.#http?.cancel(hash, "request");
      return this.#command ? this.#command.discard(hash) : this.#stdio?.discard(hash);
    }
    if (target.replying) this.#http?.cancel(hash, "reply");
    const queued = this.#waiting.findIndex((item) => item.request === hash);
    if (queued !== -1) {
      this.#waiting.splice(queued, 1)[0]!.release();
      return true;
    }
    for (const writer of this.#writers) if (writer.discard(hash)) return true;
    return false;
  }

  read(chunk: Buffer) {
    this.#buffers.read(chunk, (bytes) => {
      try {
        const decoded = decodeMessage(bytes, this.#fromServer?.());
        if (!decoded) return this.close();
        if (this.#command?.receive(decoded.message, decoded.compact)) return;
        this.#receive(decoded.message, decoded.compact);
      } catch {
        this.close();
      }
    });
  }

  #receive(message: Message, text: string, source?: Id) {
    if (message.kind === "response") {
      const { id, result } = message;
      const target = this.#client.get(id);
      if (!target) {
        if (!this.#seenClient.has(key(id))) this.close();
        return;
      }
      if (!validResult(target.method, result)) return this.close();
      if (result) {
        target.capture?.(result);
        if (target.method === "tools/list" && this.#options.apps) {
          const response = parseExactly(text) as { result: Record<string, unknown> };
          const current = target.toolRevision === this.toolRevision;
          if (current && target.firstPage) this.#options.apps.forgetTools(this);
          if (this.#options.apps.list(this, response.result, current))
            text = JSON.stringify(response);
        }
      }
      target.span?.end({
        "whaleshark.outcome": result ? "done" : "failed",
        "error.type": result ? (result.isError === true ? "tool_failed" : undefined) : "mcp_error",
      });
      const stream = target.stream;
      if (!stream) {
        this.#finish(this.#client, id);
        if (this.starting) this.close();
        return;
      }
      target.releaseId?.();
      const frame = event(text);
      const release = this.#buffers.hold(Buffer.byteLength(frame));
      if (!release) return;
      if (this.starting) {
        if (result) {
          this.id = randomUUID();
          this.#version = String(result.protocolVersion);
          this.#phase = "initialized";
          this.#handshakeTimer = target.timer;
          this.#options.established?.();
        }
        const res = stream.stream as RelayAnswer;
        res.writeHead(200, { ...headers, ...(this.id && { "Mcp-Session-Id": this.id }) });
        this.#flush(stream);
      }
      this.#client.delete(id);
      this.#command?.settled();
      stream.send({
        text: frame,
        end: true,
        release: () => {
          if (target.timer !== this.#handshakeTimer) this.#options.clock.clearTimeout(target.timer);
          release();
          if (this.starting) this.close();
        },
      });
      return;
    }
    if (
      message.method === "initialize" ||
      message.method === "notifications/initialized" ||
      (this.#phase !== "ready" &&
        message.method !== "ping" &&
        message.method !== "notifications/message")
    )
      return this.close();
    if (message.method === "notifications/tools/list_changed") {
      this.toolRevision++;
      this.#options.apps?.forgetTools(this);
    }
    if (message.kind === "request") {
      if (this.#seenServer.has(key(message.id))) return this.close();
      if (!this.#remember(this.#seenServer, message.id)) return;
      if (this.starting && message.method === "ping") {
        this.#write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: {} }));
        return;
      }
      if (this.#server.size >= maxRequests) {
        this.#options.refused("16 server requests");
        this.#write(failure(message.id, tooMany));
        return;
      }
      this.#server.set(key(message.id), {
        method: message.method === "tools/list" ? "tools/list" : "other",
        timer: this.#timer(replyMs),
      });
    } else if (message.method === "notifications/cancelled" && this.#cancel(this.#server, message))
      return;
    const frame = event(text);
    const release = this.#buffers.hold(Buffer.byteLength(frame));
    if (!release) return;
    const progress =
      message.kind === "notification" && message.method === "notifications/progress"
        ? message.params?.progressToken
        : undefined;
    const requests = [...this.#client.values()];
    const related = isId(progress)
      ? requests.find((request) => request.progress === key(progress))
      : undefined;
    const stream =
      (source === undefined ? undefined : this.#client.get(source)?.stream) ??
      related?.stream ??
      (this.#get?.open ? this.#get.writer : undefined) ??
      requests.find((request) => request.stream)?.stream;
    const payload = {
      text: frame,
      release,
      request: message.kind === "request" ? key(message.id) : undefined,
    };
    if (stream && !this.starting) stream.send(payload);
    else this.#waiting.push(payload);
  }

  close(reason = badLink) {
    if (this.closed) return;
    if (this.#phase === "initialized") this.#options.clock.clearTimeout(this.#handshakeTimer);
    this.#phase = "closed";
    this.reading.abort();
    this.#http?.close();
    this.#command?.close();
    this.id = undefined;
    this.#buffers.close();
    this.#stdio?.close();
    this.#fromServer = undefined;
    this.#fromClient = undefined;
    this.#waiting = [];
    this.#seenClient.clear();
    this.#seenServer.clear();
    for (const [id, request] of this.#client) {
      request.span?.end({ "whaleshark.outcome": "failed", "error.type": "mcp_link_ended" });
      this.#finish(this.#client, id);
      if (!request.stream) continue;
      const res = request.stream.stream as RelayAnswer;
      this.#writers.delete(request.stream);
      request.stream.clear();
      if (res.destroyed) continue;
      if (!res.headersSent) refuse(res, id, reason);
      else if (res.writableNeedDrain) res.destroy();
      else res.end(event(failure(id, reason)));
    }
    for (const id of this.#server.keys()) this.#finish(this.#server, id);
    for (const writer of this.#writers) {
      writer.clear();
      if (writer.stream.writableNeedDrain) writer.stream.destroy();
      else writer.stream.end();
    }
    this.#writers.clear();
    this.#options.ended();
  }
}

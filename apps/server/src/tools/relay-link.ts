import { createHash, randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import type { Writable } from "node:stream";
import type { GivenSecrets } from "../given-secrets.ts";
import type { SessionClock } from "../timeline.ts";
import {
  LinkBuffers,
  maxBodyBytes,
  RelayWriter,
  type Payload,
  type RelayBudget,
} from "./relay-buffers.ts";
import { decodeMessage, isId, validResult, type Id, type Message } from "./relay-message.ts";

export const startMs = 30000;
export const replyMs = 300000;
export const maxRequests = 16;
const badLink = "The MCP server connection ended.";
const tooMany = "Too many unanswered MCP requests.";
const headers = { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" };
const event = (text: string) => "event: message\ndata: " + text + "\n\n";
function failure(id: Id, message: string) {
  return JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message } });
}
export function refuse(res: ServerResponse, id: Id, message: string) {
  res.writeHead(200, { "Content-Type": "application/json" }).end(failure(id, message));
}

interface Request {
  method: string;
  progress?: string;
  timer: unknown;
  stream?: RelayWriter;
  releaseId?: () => void;
}

interface Options {
  clock: SessionClock;
  budget: RelayBudget;
  name: string;
  secrets: GivenSecrets;
  ended: () => void;
  refused: (limit: string) => void;
}

function key(id: Id) {
  return createHash("sha256").update(JSON.stringify(id)).digest("base64url");
}

export class RelayLink {
  id?: string;
  #phase: "starting" | "initialized" | "ready" | "closed" = "starting";
  #version?: string;
  #client = new Map<Id, Request>();
  #server = new Map<Id, Request>();
  #seenClient = new Set<string>();
  #seenServer = new Set<string>();
  #options: Options;
  #input?: RelayWriter;
  #get?: RelayWriter;
  #waiting: Payload[] = [];
  #buffers: LinkBuffers;
  #writers = new Set<RelayWriter>();
  #fromCommand?: ReturnType<GivenSecrets["messageChecks"]>;
  #fromClient?: ReturnType<GivenSecrets["messageChecks"]>;
  #first?: Payload;

  constructor(options: Options) {
    this.#options = options;
    this.#buffers = new LinkBuffers(options.budget, () => {
      options.refused("64 messages, 4 MiB per link or 64 MiB overall");
      this.close();
    });
  }

  reserveBody(size: number) {
    return this.#buffers.hold(size);
  }

  get starting() {
    return this.#phase === "starting";
  }
  get closed() {
    return this.#phase === "closed";
  }

  attach(stdin: Writable, credentials: string[]) {
    this.#fromCommand = this.#options.secrets.messageChecks(credentials);
    this.#fromClient = this.#options.secrets.messageChecks(credentials);
    this.#input = new RelayWriter(stdin);
    if (this.#first) {
      if (!decodeMessage(Buffer.from(this.#first.text), this.#fromClient())) return this.close();
      this.#input.send(this.#first);
    }
    this.#first = undefined;
  }

  handle(
    res: ServerResponse,
    method: string,
    version: string | undefined,
    body: ReturnType<typeof decodeMessage>,
    elapsed: number,
  ) {
    if (version !== undefined && this.#version !== undefined && version !== this.#version)
      return res.writeHead(400).end();
    if (method === "DELETE") {
      this.close();
      return res.writeHead(200).end();
    }
    if (method === "GET") {
      if (this.#get) return res.writeHead(409).end();
      res.writeHead(200, headers);
      res.flushHeaders();
      const writer = this.#stream(res);
      this.#get = writer;
      res.once("close", () => {
        if (this.#get === writer) this.#get = undefined;
      });
      this.#flush(writer);
      return;
    }
    if (!body) return res.writeHead(400).end();
    const { message, compact } = body;
    if (this.#fromClient && !decodeMessage(Buffer.from(compact), this.#fromClient())) {
      this.close();
      return res.writeHead(400).end();
    }
    if (
      this.#phase === "initialized" &&
      message.kind === "notification" &&
      message.method === "notifications/initialized"
    ) {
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
      const request: Request = {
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
      const target = this.#server.get(key(message.id));
      if (!target || !validResult(target.method, message.result)) return res.writeHead(400).end();
      this.#finish(this.#server, key(message.id));
    } else if (message.method === "notifications/cancelled") {
      if (this.#cancel(this.#client, message)) return res.writeHead(202).end();
    }
    if (!this.#write(compact, message.kind === "request" ? key(message.id) : undefined)) {
      if (!res.headersSent) res.writeHead(503).end();
      return;
    }
    if (message.kind !== "request") res.writeHead(202).end();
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

  #stream(res: ServerResponse) {
    const stream = new RelayWriter(res);
    this.#writers.add(stream);
    res.once("close", () => this.#writers.delete(stream));
    return stream;
  }

  #write(text: string, request?: string) {
    const bytes = Buffer.byteLength(text);
    if (bytes > maxBodyBytes) {
      this.#options.refused("256 KiB command line");
      this.close();
      return false;
    }
    const release = this.#buffers.hold(bytes + 1);
    if (!release) return false;
    const payload = { text: text + "\n", release, request };
    if (this.#input) this.#input.send(payload);
    else this.#first = payload;
    return true;
  }

  #flush(stream: RelayWriter) {
    for (const pending of this.#waiting.splice(0)) stream.send(pending);
  }

  #finish(map: Map<Id, Request>, id: Id) {
    const request = map.get(id);
    if (!request) return;
    request.releaseId?.();
    this.#options.clock.clearTimeout(request.timer);
    map.delete(id);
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
      return this.#input?.discard(hash);
    }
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
        const decoded = decodeMessage(bytes, this.#fromCommand?.());
        if (!decoded) return this.close();
        this.#receive(decoded.message, decoded.compact);
      } catch {
        this.close();
      }
    });
  }

  #receive(message: Message, text: string) {
    if (message.kind === "response") {
      const { id, result } = message;
      const target = this.#client.get(id);
      if (!target) {
        if (!this.#seenClient.has(key(id))) this.close();
        return;
      }
      if (!validResult(target.method, result)) return this.close();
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
        }
        const res = stream.stream as ServerResponse;
        res.writeHead(200, { ...headers, ...(this.id && { "Mcp-Session-Id": this.id }) });
        this.#flush(stream);
      }
      this.#client.delete(id);
      stream.send({
        text: frame,
        end: true,
        release: () => {
          this.#options.clock.clearTimeout(target.timer);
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
      related?.stream ?? this.#get ?? requests.find((request) => request.stream)?.stream;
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
    this.#phase = "closed";
    this.id = undefined;
    this.#buffers.close();
    this.#input?.clear();
    this.#first = undefined;
    this.#fromCommand = undefined;
    this.#fromClient = undefined;
    this.#waiting = [];
    this.#seenClient.clear();
    this.#seenServer.clear();
    for (const [id, request] of this.#client) {
      this.#finish(this.#client, id);
      if (!request.stream) continue;
      const res = request.stream.stream as ServerResponse;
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

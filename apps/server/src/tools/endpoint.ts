import { randomUUID } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from "node:http";
import type { Readable } from "node:stream";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import { ExitError, exitCode, osReason } from "../exit.ts";
import { systemSessionClock, type SessionClock } from "../timeline.ts";
import type { AdapterTools } from "../adapter.ts";
import type { Catalogue, ToolSessions } from "./catalogue.ts";
import {
  agentClosedText,
  endCalls,
  stoppingText,
  ToolCalls,
  turnEndedText,
  turnStoppedText,
} from "./calls.ts";
import { Refusals, type RefusalReason } from "./refusals.ts";
import { TokenStore, type Grant, type McpLink } from "./tokens.ts";

export const endpointHost = "127.0.0.1";
export const endpointPath = "/mcp";
export const serverName = "whaleshark";

export const maxConnections = 64;
export const headersMs = 10_000;
export const bodyMs = 10_000;
export const idleMs = 60_000;
export const maxHeaderBytes = 16 * 1024;
export const maxBodyBytes = 256 * 1024;
export const maxMcpSessionsPerToken = 4;
/** How long ending a token's calls waits for their answers to be written before it closes their streams. */
export const answerWaitMs = 1000;

/** How often Node checks the time limits of requests that are still arriving. */
const timeoutCheckMs = 1000;

export const unauthorizedBody = "The token is missing or not live.\n";
const methods: ReadonlySet<string> = new Set(["POST", "GET", "DELETE"]);

const jsonRpcError = (code: number, message: string) =>
  JSON.stringify({ jsonrpc: "2.0", error: { code, message }, id: null });
const sessionNotFoundBody = jsonRpcError(-32001, "Session not found");
const noSessionBody = jsonRpcError(-32000, "Bad Request: No valid session ID provided");
const parseErrorBody = jsonRpcError(-32700, "Parse error: the body is not JSON");

/** What the session code is given: a token per adapter session that opens, and turn ends. */
export interface SessionTools {
  /** Makes the token of an adapter session that opens; `revoke` ends it when that one closes. */
  grant(session: string): { tools: AdapterTools; revoke: () => void };
  /** Ends the running calls of tools that work only during a turn. */
  turnEnded(session: string, stopped: boolean): void;
}

export type BodyRead =
  | { kind: "read"; bytes: Buffer }
  | { kind: "too-large" }
  | { kind: "timed-out" }
  | { kind: "aborted" };

/**
 * Reads a body of at most `limit` bytes within `timeoutMs`. Past the limit it stops reading and
 * keeps nothing more; past the time it destroys the stream.
 */
export function readBody(
  stream: Readable,
  limit: number,
  timeoutMs: number,
  clock: SessionClock = systemSessionClock,
): Promise<BodyRead> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const finish = (read: BodyRead) => {
      clock.clearTimeout(timer);
      stream.off("data", onData);
      stream.off("end", onEnd);
      stream.off("close", onClose);
      stream.pause();
      resolve(read);
    };
    const onData = (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        chunks.length = 0;
        finish({ kind: "too-large" });
      } else chunks.push(chunk);
    };
    const onEnd = () => finish({ kind: "read", bytes: Buffer.concat(chunks) });
    const onClose = () => finish({ kind: "aborted" });
    const timer = clock.setTimeout(() => {
      finish({ kind: "timed-out" });
      stream.destroy();
    }, timeoutMs);
    stream.on("data", onData);
    stream.on("end", onEnd);
    stream.on("close", onClose);
  });
}

function isJson(contentType: string | undefined): boolean {
  return contentType?.split(";")[0]?.trim().toLowerCase() === "application/json";
}

interface Served {
  catalogue: Catalogue;
  calls: ToolCalls;
}

/** What a request carries to the tool handlers through the MCP library. */
interface RequestEnds {
  /** Fires when the connection closes before the answer was written. */
  closed: AbortSignal;
  /** Resolves when the answer was written or the connection closed. */
  answered: Promise<void>;
}

export interface ToolsEndpointOptions {
  log: (line: string) => void;
  /** The server's version, which MCP reports. */
  version: string;
  clock?: SessionClock;
  /** Only tests give another address, to see a listener that cannot be opened. */
  host?: string;
}

/**
 * The tools endpoint: an HTTP listener on 127.0.0.1, on a port the system picks, serving MCP at
 * `/mcp` over the streamable HTTP transport, with one MCP session per agent connection. Every
 * request passes the checks of the Host, the Origin, the path, the method, the token, the MCP
 * session and the body, in that order, before the MCP library sees it.
 */
export class ToolsEndpoint {
  readonly url: string;
  #http: HttpServer;
  #host: string;
  #options: ToolsEndpointOptions;
  #clock: SessionClock;
  #tokens = new TokenStore();
  #refusals: Refusals;
  #served: Served | undefined;
  #stopped: Promise<void> | undefined;

  private constructor(http: HttpServer, port: number, options: ToolsEndpointOptions) {
    const host = options.host ?? endpointHost;
    this.#http = http;
    this.#host = `${host}:${port}`;
    this.url = `http://${this.#host}${endpointPath}`;
    this.#options = options;
    this.#clock = options.clock ?? systemSessionClock;
    this.#refusals = new Refusals({ clock: this.#clock, log: options.log });
  }

  /** Listens, or rejects with an ExitError with code 1 when the listener cannot be opened. */
  static async open(options: ToolsEndpointOptions): Promise<ToolsEndpoint> {
    const host = options.host ?? endpointHost;
    const http = createServer({
      headersTimeout: headersMs,
      requestTimeout: headersMs + bodyMs,
      connectionsCheckingInterval: timeoutCheckMs,
      maxHeaderSize: maxHeaderBytes,
    });
    http.keepAliveTimeout = idleMs;
    http.maxConnections = maxConnections;
    try {
      await new Promise<void>((resolve, reject) => {
        http.once("error", reject);
        http.listen({ host, port: 0, exclusive: true }, () => {
          http.off("error", reject);
          resolve();
        });
      });
    } catch (error) {
      throw new ExitError(
        exitCode.failed,
        `Cannot open the tools endpoint on ${host}: ${osReason(error)}`,
      );
    }
    const address = http.address();
    if (address === null || typeof address === "string") {
      http.close();
      throw new ExitError(exitCode.failed, `The tools endpoint on ${host} has no port`);
    }
    const endpoint = new ToolsEndpoint(http, address.port, options);
    http.on("request", (req, res) => {
      endpoint.#handle(req, res).catch((error: unknown) => {
        options.log(`A request to the tools endpoint failed: ${osReason(error)}`);
        if (!res.headersSent) res.writeHead(500).end();
        else res.destroy();
      });
    });
    options.log(`Serving tools to agents at ${endpoint.url}`);
    return endpoint;
  }

  /** Serves a catalogue. Before this, no token is live, so every call is refused. */
  serve(options: {
    catalogue: Catalogue;
    sessions: () => ToolSessions;
    clock: SessionClock;
  }): SessionTools {
    const calls = new ToolCalls({ ...options, log: this.#options.log });
    this.#served = { catalogue: options.catalogue, calls };
    return {
      grant: (session) => {
        const earlier = this.#tokens.ofSession(session);
        if (earlier !== undefined) this.#revoke(earlier);
        const { token, grant } = this.#tokens.issue(session, options.clock.now());
        return {
          tools: { url: this.url, token, preAllowed: options.catalogue.preAllowed },
          revoke: () => this.#revoke(grant),
        };
      },
      turnEnded: (session, stopped) => {
        const grant = this.#tokens.ofSession(session);
        if (grant === undefined) return;
        endCalls(grant, stopped ? turnStoppedText : turnEndedText, (call) => call.needsTurn);
      },
    };
  }

  /**
   * Stops: the listener closes at once, so no new call starts; every running call is answered
   * with a tool error that says the server is stopping; then every connection closes.
   */
  stop(): Promise<void> {
    if (this.#stopped) return this.#stopped;
    this.#http.close();
    this.#refusals.stop();
    const ending = this.#tokens.all().map((grant) => this.#end(grant, stoppingText));
    this.#stopped = Promise.all(ending).then(() => this.#http.closeAllConnections());
    return this.#stopped;
  }

  #revoke(grant: Grant): void {
    if (grant.revoked) return;
    this.#tokens.remove(grant);
    void this.#end(grant, agentClosedText);
  }

  /** Answers the grant's running calls with a tool error, then ends its MCP sessions. */
  async #end(grant: Grant, reason: string): Promise<void> {
    const answered = [...grant.running].flatMap((call) => call.answered ?? []);
    endCalls(grant, reason);
    let timer: unknown;
    await Promise.race([
      Promise.all(answered),
      new Promise<void>((resolve) => (timer = this.#clock.setTimeout(resolve, answerWaitMs))),
    ]);
    this.#clock.clearTimeout(timer);
    await Promise.all([...grant.links.values()].map((link) => link.close()));
  }

  #refuse(
    res: ServerResponse,
    status: number,
    reason: RefusalReason,
    headers: Record<string, string> = {},
    body = "",
  ): void {
    this.#refusals.count(reason);
    res.writeHead(status, headers).end(body);
  }

  async #handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (this.#stopped) {
      res.writeHead(503, { Connection: "close" }).end();
      return;
    }
    if (req.headers.host !== this.#host) return this.#refuse(res, 403, "host");
    if (req.headers.origin !== undefined) return this.#refuse(res, 403, "origin");
    if (req.url?.split("?")[0] !== endpointPath) return this.#refuse(res, 404, "path");
    if (req.method === undefined || !methods.has(req.method)) {
      return this.#refuse(res, 405, "method", { Allow: [...methods].join(", ") });
    }
    const grant = this.#authenticate(req.headers.authorization);
    if (grant === undefined) {
      return this.#refuse(res, 401, "token", { "WWW-Authenticate": "Bearer" }, unauthorizedBody);
    }
    const sessionId = req.headers["mcp-session-id"];
    const link = typeof sessionId === "string" ? grant.links.get(sessionId) : undefined;
    if (sessionId !== undefined && link === undefined) {
      return this.#refuse(
        res,
        404,
        "session",
        { "Content-Type": "application/json" },
        sessionNotFoundBody,
      );
    }
    let body: unknown;
    if (req.method === "POST") {
      if (!isJson(req.headers["content-type"])) return this.#refuse(res, 415, "type");
      const declared = Number(req.headers["content-length"]);
      const read: BodyRead =
        declared > maxBodyBytes
          ? { kind: "too-large" }
          : await readBody(req, maxBodyBytes, bodyMs, this.#clock);
      if (read.kind === "too-large") {
        res.on("finish", () => req.socket.destroy());
        return this.#refuse(res, 413, "size", { Connection: "close" });
      }
      if (read.kind !== "read") return;
      try {
        body = JSON.parse(read.bytes.toString("utf8"));
      } catch {
        res.writeHead(400, { "Content-Type": "application/json" }).end(parseErrorBody);
        return;
      }
    }
    if (grant.revoked) {
      return this.#refuse(res, 401, "token", { "WWW-Authenticate": "Bearer" }, unauthorizedBody);
    }
    const target = link ?? (req.method === "POST" ? await this.#link(grant) : undefined);
    if (target === undefined) {
      res.writeHead(400, { "Content-Type": "application/json" }).end(noSessionBody);
      return;
    }
    const closed = new AbortController();
    const answered = new Promise<void>((resolve) => {
      res.on("close", () => {
        if (!res.writableFinished) closed.abort();
        resolve();
      });
    });
    const ends: RequestEnds = { closed: closed.signal, answered };
    const authed = Object.assign(req, {
      auth: { token: "", clientId: grant.session, scopes: [], extra: { ends } },
    });
    await target.handle(authed, res, body);
    if (link === undefined && !target.initialised()) void target.close();
  }

  #authenticate(authorization: string | undefined): Grant | undefined {
    const prefix = "Bearer ";
    if (authorization === undefined || !authorization.startsWith(prefix)) return undefined;
    return this.#tokens.find(authorization.slice(prefix.length));
  }

  /** A new MCP session for the grant, which joins the grant's once the agent initialised it. */
  async #link(grant: Grant): Promise<McpLink | undefined> {
    const served = this.#served;
    if (served === undefined) return undefined;
    const { catalogue, calls } = served;
    const server = new Server(
      { name: serverName, version: this.#options.version },
      { capabilities: { tools: { listChanged: true } } },
    );
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        if (grant.revoked || this.#stopped) {
          void link.close();
          return;
        }
        const oldest = grant.links.keys().next();
        if (grant.links.size >= maxMcpSessionsPerToken && !oldest.done) {
          void grant.links.get(oldest.value)?.close();
          grant.links.delete(oldest.value);
        }
        grant.links.set(id, link);
      },
    });
    const loaded: string[] = [];
    const link: McpLink = {
      handle: (req, res, body) => transport.handleRequest(req, res, body),
      initialised: () => transport.sessionId !== undefined,
      close: () => server.close(),
    };
    server.onclose = () => {
      const id = transport.sessionId;
      if (id !== undefined && grant.links.get(id) === link) grant.links.delete(id);
    };
    server.setRequestHandler(ListToolsRequestSchema, () => ({
      tools: [...catalogue.core.map((entry) => entry.name), ...loaded].flatMap(
        (name) => catalogue.listing(name) ?? [],
      ),
    }));
    server.setRequestHandler(
      CallToolRequestSchema,
      async (request, extra): Promise<CallToolResult> => {
        const ends = extra.authInfo?.extra?.ends as RequestEnds | undefined;
        const signal =
          ends === undefined ? extra.signal : AbortSignal.any([extra.signal, ends.closed]);
        const result = await calls.call(grant, {
          name: request.params.name,
          args: request.params.arguments,
          signal,
          ...(ends && { answered: ends.answered }),
          load: (names) => {
            const listed = new Set([...catalogue.core.map((entry) => entry.name), ...loaded]);
            const added = names.filter((name) => !listed.has(name) && catalogue.entries.has(name));
            if (added.length === 0) return;
            loaded.push(...added);
            void extra.sendNotification({ method: "notifications/tools/list_changed" });
          },
        });
        if ("unknownTool" in result) {
          throw Object.assign(new Error(`Unknown tool: ${result.unknownTool}`), {
            code: ErrorCode.InvalidParams,
          });
        }
        return "error" in result
          ? { content: [{ type: "text", text: result.error }], isError: true }
          : { content: [{ type: "text", text: result.text }] };
      },
    );
    await server.connect(transport);
    return link;
  }
}

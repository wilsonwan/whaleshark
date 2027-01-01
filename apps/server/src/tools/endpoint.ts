import { randomUUID } from "node:crypto";
import { z } from "zod";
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
import { encodedBytes, type Catalogue, type ListedTool } from "./catalogue.ts";
import { catalogueOf, searchOnlyDescription } from "./find-tools.ts";
import {
  agentClosedText,
  endCalls,
  stoppingText,
  ToolCalls,
  type ToolCallsOptions,
  turnEndedText,
  turnStoppedText,
} from "./calls.ts";
import { deviceRecording } from "./record-tools.ts";
import { Refusals, type RefusalReason } from "./refusals.ts";
import { CommandRelay, type RelaySession, type RelayOptions } from "./command-relay.ts";
import {
  maxBodyBytes,
  maxConnections,
  maxMcpSessionsPerToken,
  maxHeaderBytes,
} from "./relay-buffers.ts";
import { decodeMessage } from "./relay-message.ts";
import { TokenStore, type Grant, type McpLink } from "./tokens.ts";

export function withoutBrowser(catalogue: Catalogue) {
  return catalogueOf(
    [...catalogue.entries.values()]
      .filter((entry) => entry.name !== "find_tools" && entry.area !== "browser")
      .map((entry) => (entry.name === "record_start" ? deviceRecording : entry)),
  );
}

export const endpointHost = "127.0.0.1";
export const endpointPath = "/mcp";
export const serverName = "whaleshark";

export const headersMs = 10_000;
export const bodyMs = 10_000;
export const idleMs = 60_000;
export { maxBodyBytes, maxConnections, maxMcpSessionsPerToken, maxHeaderBytes };
/** How long ending a token's calls waits for their answers to be written before it closes their streams. */
export const answerWaitMs = 1000;

const connectionsCheckingMs = 1000;

export const unauthorizedBody = "The token is missing or not live.\n";
const methods: ReadonlySet<string> = new Set(["POST", "GET", "DELETE"]);

const jsonRpcError = (code: number, message: string) =>
  JSON.stringify({ jsonrpc: "2.0", error: { code, message }, id: null });
const sessionNotFoundBody = jsonRpcError(-32001, "Session not found");
const noSessionBody = jsonRpcError(-32000, "Bad Request: No valid session ID provided");
const bodyDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const parseErrorBody = jsonRpcError(-32700, "Parse error: the body is not JSON");

// The SDK's record parser drops __proto__.
const callParams = CallToolRequestSchema.shape.params;
const strictToolRequestSchema = CallToolRequestSchema.extend({
  params: callParams.extend({
    arguments: z
      .custom<Record<string, unknown>>(
        (value) => callParams.shape.arguments.safeParse(value).success,
      )
      .optional(),
  }),
});

export interface SessionTools {
  relay?: (options: RelayOptions) => void;
  trustChanged?: (project: string) => void;
  /**
   * `revoke` must be called when that adapter session closes. A new grant for the same session
   * revokes the earlier one.
   */
  grant(
    session: string,
    context?: RelaySession,
    pending?: boolean,
    agentDesktops?: boolean,
  ): { tools: AdapterTools; revoke: () => void };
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
  signal?: AbortSignal,
): Promise<BodyRead> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const finish = (read: BodyRead) => {
      clock.clearTimeout(timer);
      signal?.removeEventListener("abort", onClose);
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
    signal?.addEventListener("abort", onClose, { once: true });
    stream.on("data", onData);
    stream.on("end", onEnd);
    stream.on("close", onClose);
  });
}

function isJson(contentType: string | undefined): boolean {
  return contentType?.split(";")[0]?.trim().toLowerCase() === "application/json";
}

/** Keeps the names of the tools that sessions loaded. A call that throws only loses the names. */
export interface LoadedToolNames {
  /** In the order in which they were first loaded. */
  of(session: string): readonly string[];
  /** Keeps the names that are there already. */
  add(session: string, names: readonly string[]): void;
}

export interface ServeOptions extends Omit<ToolCallsOptions, "log"> {
  /** Without it, every connection starts with the core tools only. */
  loaded?: LoadedToolNames;
}

interface Served {
  catalogue: Catalogue;
  calls: ToolCalls;
  fullList: ListedTool[];
  names?: LoadedToolNames;
}

/** The MCP library passes data of a request to its handlers only in `req.auth`, so these travel in its `extra`. */
interface RequestEnds {
  scrubGrant: (text: string) => string;
  closed: AbortSignal;
  answered: Promise<void>;
}

export interface ToolsEndpointOptions {
  log: (line: string) => void;
  /** The server's version, which MCP reports. */
  version: string;
  clock?: SessionClock;
  /** The address to listen on; 127.0.0.1 unless given. */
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
  #relay?: CommandRelay;
  #tokens = new TokenStore();
  #refusals: Refusals;
  #served = new WeakMap<Grant, Served>();
  #stopped: Promise<void> | undefined;
  #reading = new AbortController();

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
      connectionsCheckingInterval: connectionsCheckingMs,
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
        if (req.url?.startsWith("/mcp/s/")) options.log("An MCP relay request failed.");
        else options.log(`A request to the tools endpoint failed: ${osReason(error)}`);
        if (!res.headersSent) res.writeHead(500).end();
        else res.destroy();
      });
    });
    options.log(`Serving tools to agents at ${endpoint.url}`);
    return endpoint;
  }

  containsToken(text: string): boolean {
    return this.#tokens.contains(text);
  }

  /**
   * Serves a catalogue to the sessions that its answer grants. Another call serves another
   * catalogue beside it. Before the first, no token is live, so every call is refused.
   */
  serve(options: ServeOptions): SessionTools {
    const prepare = (catalogue: Catalogue) => {
      const calls = new ToolCalls({ ...options, catalogue, log: this.#options.log });
      const fullList = [...catalogue.entries.keys()].map((name) => {
        const tool = catalogue.listing(name)!;
        return name === "find_tools" ? { ...tool, description: searchOnlyDescription } : tool;
      });
      return {
        catalogue,
        calls,
        fullList,
        listBytes: encodedBytes({ tools: fullList }),
        names: options.loaded,
      };
    };
    const normal = prepare(options.catalogue);
    const restricted =
      options.browserDisabled &&
      [...options.catalogue.entries.values()].some(
        (entry) => entry.area === "browser" || entry.name === "record_start",
      )
        ? prepare(withoutBrowser(options.catalogue))
        : undefined;
    const withoutDesktops = options.catalogue.entries.has("desktop_look")
      ? this.serve({
          ...options,
          catalogue: catalogueOf(
            [...options.catalogue.entries.values()].filter(
              (entry) => entry.name !== "find_tools" && !entry.name.startsWith("desktop_"),
            ),
          ),
        })
      : undefined;
    return {
      relay: (options) => {
        this.#relay = new CommandRelay(options);
      },
      trustChanged: (project) => this.#relay?.trustChanged(project),
      grant: (session, context, pending = false, agentDesktops = false) => {
        if (!agentDesktops && withoutDesktops)
          return withoutDesktops.grant(session, context, pending);
        const disabled = restricted && options.browserDisabled?.(session);
        const served = disabled && restricted ? restricted : normal;
        const { catalogue, listBytes } = served;
        const earlier = this.#tokens.ofSession(session);
        if (earlier !== undefined) this.#revoke(earlier);
        const { token, grant } = this.#tokens.issue(session, options.clock.now());
        grant.pending = pending;
        grant.browserDisabled = disabled;
        this.#served.set(grant, served);
        const revoke = () => this.#revoke(grant);
        return {
          tools: {
            url: this.url,
            token,
            listToolsOnce: () => {
              if (grant.listsOnce === false)
                throw new Error(
                  "The first tools connection already started with on-demand loading.",
                );
              if (listBytes > maxBodyBytes) {
                revoke();
                throw new Error(
                  `Cannot start tools. The full tool list needs ${listBytes} bytes, over the limit of ${maxBodyBytes}.`,
                );
              }
              grant.listsOnce = true;
            },
            preAllowed: catalogue.preAllowed,
            asksPerson: catalogue.asksPerson,
            servers: [],
            ...(pending
              ? {
                  activate: () => {
                    if (grant.revoked || this.#stopped || !grant.pending) return false;
                    grant.pending = false;
                    return true;
                  },
                }
              : context && this.#relay?.offer(grant, context, this.url)),
            release: revoke,
          },
          revoke,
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
    this.#reading.abort();
    this.#refusals.stop();
    const ending = this.#tokens.all().map((grant) => this.#end(grant, stoppingText));
    this.#stopped = Promise.all([...ending, this.#relay?.stop()]).then(() =>
      this.#http.closeAllConnections(),
    );
    return this.#stopped;
  }

  #revoke(grant: Grant): void {
    if (grant.revoked) return;
    this.#tokens.remove(grant);
    this.#relay?.revoke(grant);
    void this.#end(grant, agentClosedText);
  }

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
    if (!this.#stopped) this.#refusals.count(reason);
    res.writeHead(status, headers).end(body);
  }

  async #handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (this.#stopped) {
      res.writeHead(503, { Connection: "close" }).end();
      return;
    }
    if (req.headers.host !== this.#host) return this.#refuse(res, 403, "host");
    if (req.headers.origin !== undefined) return this.#refuse(res, 403, "origin");
    const since = this.#clock.now();
    const serverId = /^\/mcp\/s\/([a-zA-Z0-9_-]{1,64})$/.exec(req.url ?? "")?.[1];
    if (!serverId && req.url?.split("?")[0] !== endpointPath) return this.#refuse(res, 404, "path");
    if (req.method === undefined || !methods.has(req.method)) {
      return this.#refuse(res, 405, "method", { Allow: [...methods].join(", ") });
    }
    const grant = this.#authenticate(req.headers.authorization);
    if (grant === undefined) {
      return this.#refuse(res, 401, "token", { "WWW-Authenticate": "Bearer" }, unauthorizedBody);
    }
    const pending = grant.pending;
    if (pending && serverId) return this.#refuse(res, 403, "token");
    const route = serverId ? this.#relay?.find(grant, serverId) : undefined;
    if (serverId && !route) return this.#refuse(res, 404, "path");
    const sessionId = req.headers["mcp-session-id"];
    const link = typeof sessionId === "string" ? grant.links.get(sessionId) : undefined;
    const readingLink =
      route && typeof sessionId === "string"
        ? [...route.links].find((link) => link.id === sessionId)
        : undefined;
    const reading = readingLink?.reading.signal ?? route?.reading.signal ?? this.#reading.signal;
    if (sessionId !== undefined && (route ? !readingLink : link === undefined)) {
      return this.#refuse(
        res,
        404,
        "session",
        { "Content-Type": "application/json" },
        sessionNotFoundBody,
      );
    }
    let body: unknown;
    let decoded: ReturnType<typeof decodeMessage>;
    if (req.method === "POST") {
      if (!isJson(req.headers["content-type"])) return this.#refuse(res, 415, "type");
      const declared = Number(req.headers["content-length"]);
      const budget = route ? this.#relay?.budget : undefined;
      const reserved =
        Number.isSafeInteger(declared) && declared >= 0
          ? Math.min(declared, maxBodyBytes)
          : maxBodyBytes;
      const release = readingLink?.reserveBody(reserved);
      if (readingLink && !release) {
        res.writeHead(503, { Connection: "close" }).end();
        return;
      }
      if (!readingLink && budget && !budget.take(reserved)) {
        return this.#refuse(res, 503, "budget", { Connection: "close" });
      }
      const read: BodyRead =
        declared > maxBodyBytes
          ? { kind: "too-large" }
          : await readBody(req, maxBodyBytes, bodyMs, this.#clock, reading);
      if (release) release();
      else budget?.release(reserved);
      if (read.kind === "too-large") {
        res.on("finish", () => req.socket.destroy());
        return this.#refuse(res, 413, "size", { Connection: "close" });
      }
      if (read.kind !== "read" && !reading.aborted) return;
      if (reading.aborted) res.setHeader("Connection", "close");
      else if (read.kind === "read")
        try {
          if (route) {
            const bearer = req.headers.authorization!.slice("Bearer ".length);
            decoded = decodeMessage(read.bytes, (text) => text.includes(bearer));
          } else body = JSON.parse(bodyDecoder.decode(read.bytes));
        } catch {
          res.writeHead(400, { "Content-Type": "application/json" }).end(parseErrorBody);
          return;
        }
    }
    if (grant.revoked || this.#stopped) {
      return this.#refuse(res, 401, "token", { "WWW-Authenticate": "Bearer" }, unauthorizedBody);
    }
    if (
      pending &&
      req.method === "POST" &&
      (!body ||
        typeof body !== "object" ||
        !("method" in body) ||
        typeof body.method !== "string" ||
        !["initialize", "notifications/initialized", "tools/list", "ping"].includes(body.method))
    )
      return this.#refuse(res, 403, "token");
    if (route) {
      if (this.#relay?.find(grant, route.id) !== route) return this.#refuse(res, 404, "path");
      if (reading.aborted || (sessionId !== undefined && readingLink?.id !== sessionId))
        return this.#refuse(
          res,
          404,
          "session",
          { "Content-Type": "application/json" },
          sessionNotFoundBody,
        );
      this.#relay.handle(route, req, res, decoded, since, readingLink);
      return;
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
    const ends: RequestEnds = {
      closed: closed.signal,
      answered,
      scrubGrant: (text) =>
        text.replaceAll(req.headers.authorization!.slice("Bearer ".length), "[secret]"),
    };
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

  #loadedBefore(session: string, { catalogue, names }: Served): string[] {
    try {
      return (names?.of(session) ?? []).filter((name) => catalogue.entries.has(name));
    } catch {
      this.#options.log("Cannot read which tools a session loaded before");
      return [];
    }
  }

  #keepLoaded(session: string, added: readonly string[], { names }: Served): void {
    try {
      names?.add(session, added);
    } catch {
      this.#options.log("Cannot keep which tools a session loaded");
    }
  }

  async #link(grant: Grant): Promise<McpLink | undefined> {
    const served = this.#served.get(grant);
    if (served === undefined) return undefined;
    const { catalogue, calls } = served;
    const listsOnce = (grant.listsOnce ??= false);
    const server = new Server(
      { name: serverName, version: this.#options.version },
      { capabilities: { tools: { listChanged: !listsOnce } } },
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
    const loaded = listsOnce
      ? undefined
      : new Set([
          ...catalogue.core.map((entry) => entry.name),
          ...this.#loadedBefore(grant.session, served),
        ]);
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
      tools: loaded ? [...loaded].map((name) => catalogue.listing(name)!) : served.fullList,
    }));
    server.setRequestHandler(
      strictToolRequestSchema,
      async (request, extra): Promise<CallToolResult> => {
        const ends = extra.authInfo?.extra?.ends as RequestEnds | undefined;
        const signal =
          ends === undefined ? extra.signal : AbortSignal.any([extra.signal, ends.closed]);
        const result = await calls.call(grant, {
          name: request.params.name,
          args: request.params.arguments,
          signal,
          ...(ends && { answered: ends.answered, scrubGrant: ends.scrubGrant }),
          load: (names) => {
            if (!loaded) return;
            const added = names.filter((name) => catalogue.entries.has(name) && !loaded.has(name));
            if (added.length === 0) return;
            for (const name of added) loaded.add(name);
            this.#keepLoaded(grant.session, added, served);
            void extra.sendNotification({ method: "notifications/tools/list_changed" });
          },
        });
        if ("unknownTool" in result) {
          throw Object.assign(new Error(`Unknown tool: ${result.unknownTool}`), {
            code: ErrorCode.InvalidParams,
          });
        }
        if ("error" in result)
          return { content: [{ type: "text", text: result.error }], isError: true };
        const { text, picture, pictureType: mimeType = "image/jpeg" } = result;
        return {
          content: [
            { type: "text", text },
            ...(picture ? [{ type: "image" as const, data: picture, mimeType }] : []),
          ],
        };
      },
    );
    await server.connect(transport);
    return link;
  }
}

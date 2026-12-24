import { maxHeaderBytes, maxConnections } from "../tools/relay-buffers.ts";
import { lookup } from "node:dns/promises";
import type { LookupAddress } from "node:dns";
import { BlockList, isIP } from "node:net";
import { checkServerIdentity } from "node:tls";
import { request, type RequestOptions } from "node:https";
import type { IncomingMessage } from "node:http";
import { MethodError } from "../method-error.ts";
import type { SessionClock } from "../timeline.ts";
import { errorCode, mcpEndpointSchema, type McpDefinition } from "@whaleshark/protocol";

export type Http = Extract<McpDefinition["transport"], { kind: "http" }>;
export type Resolve = (host: string) => Promise<LookupAddress[]>;

const loopback = new BlockList();
loopback.addSubnet("127.0.0.0", 8);
loopback.addAddress("::1", "ipv6");
const privateIp = new BlockList();
privateIp.addSubnet("10.0.0.0", 8);
privateIp.addSubnet("172.16.0.0", 12);
privateIp.addSubnet("192.168.0.0", 16);
privateIp.addSubnet("fc00::", 7, "ipv6");

const reserved = new BlockList();
for (const [network, bits] of [
  ["0.0.0.0", 8],
  ["100.64.0.0", 10],
  ["169.254.0.0", 16],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  reserved.addSubnet(network, bits);
reserved.addSubnet("2001::", 23, "ipv6");
reserved.addSubnet("2001:db8::", 32, "ipv6");
reserved.addSubnet("2002::", 16, "ipv6");
reserved.addSubnet("3fff::", 20, "ipv6");

const unicast = new BlockList();
unicast.addSubnet("2000::", 3, "ipv6");
unicast.addSubnet("::ffff:0:0", 96, "ipv6");

/** The other side gave no answer to what was asked, and may give one later. */
export class Unreachable extends Error {}

const isBusy = (status: number) => status === 408 || status === 429 || status >= 500;

export async function destination(
  url: URL,
  listener: URL | undefined,
  resolve: Resolve = (host) => lookup(host, { all: true }),
): Promise<RequestOptions> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const literal = isIP(host);
  const local =
    host === "localhost" || host === "::1" || (literal === 4 && host.startsWith("127."));
  const secure = url.protocol === "https:";
  const port = Number(url.port || (secure ? 443 : 80));
  if (
    (!listener && (!secure || local)) ||
    !port ||
    (!secure && !(local && url.protocol === "http:"))
  )
    throw new Error();
  const answers = literal
    ? [{ address: host, family: literal }]
    : await resolve(host).catch(() => {
        throw new Unreachable();
      });
  if (!answers.length || answers.length > 64) throw new Error();
  for (const { address, family } of answers) {
    if (!family || isIP(address) !== family || address.includes("%")) throw new Error();
    const type = family === 6 ? "ipv6" : "ipv4";
    if (loopback.check(address, type)) {
      if (!listener || !local || port === Number(listener.port)) throw new Error();
    } else if (
      local ||
      reserved.check(address, type) ||
      (privateIp.check(address, type)
        ? !listener || !literal
        : family === 6 && !unicast.check(address, type))
    )
      throw new Error();
  }
  return {
    hostname: answers[0]!.address,
    port,
    path: url.pathname + url.search,
    agent: false,
    maxHeaderSize: maxHeaderBytes,
    ...(secure && {
      rejectUnauthorized: true,
      servername: literal ? "" : host,
      checkServerIdentity: (_, cert) => checkServerIdentity(host, cert),
    }),
  };
}

const controlled = new Set([
  "host",
  "connection",
  "content-length",
  "transfer-encoding",
  "te",
  "trailer",
  "upgrade",
  "expect",
  "keep-alive",
  "proxy-connection",
  "proxy-authorization",
  "forwarded",
  "origin",
  "last-event-id",
  "mcp-session-id",
  "mcp-protocol-version",
  "content-encoding",
  "x-http-method-override",
  "x-method-override",
]);

export function requestHeaders(
  url: URL,
  transport: Http,
  secrets: Record<string, string>,
  method: string,
  bytes: number,
  session?: string,
  version?: string,
  bearer?: string,
) {
  const fields = new Map<string, string>();
  for (const source of [transport.headers, secrets]) {
    for (const [key, value] of Object.entries(source)) {
      const name = key.toLowerCase();
      if (
        controlled.has(name) ||
        name.startsWith("x-forwarded-") ||
        fields.has(name) ||
        (name === "authorization" && (source !== secrets || transport.auth !== "none")) ||
        /[^\x20-\x7e]/u.test(value) ||
        value.trim() !== value
      )
        throw new Error();
      if (name === "accept" || name === "content-type" || name === "accept-encoding") {
        if (source === secrets) throw new Error();
        continue;
      }
      fields.set(name, value);
    }
  }
  if (bearer !== undefined) {
    if (url.protocol !== "https:" || transport.auth !== "oauth" || url.href !== transport.url)
      throw new Error();
    fields.set("authorization", "Bearer " + bearer);
  }
  fields.set("host", url.host);
  fields.set("connection", "close");
  fields.set("accept-encoding", "identity");
  fields.set(
    "accept",
    method === "POST" ? "application/json, text/event-stream" : "text/event-stream",
  );
  if (method === "POST") {
    fields.set("content-type", "application/json");
    fields.set("content-length", String(bytes));
  }
  if (session) fields.set("mcp-session-id", session);
  if (version !== undefined) {
    if (!/^[!-~]+$/u.test(version)) throw new Error();
    fields.set("mcp-protocol-version", version);
  }
  let size = 2;
  for (const [key, value] of fields) size += key.length + value.length + 4;
  if (size > 64 * 1024) throw new Error();
  return Object.fromEntries(fields);
}

export class HttpSlots {
  #active = 0;
  get full() {
    return this.#active >= maxConnections;
  }
  reserve() {
    if (this.full) return;
    this.#active++;
    return () => {
      this.#active--;
    };
  }
}

const maxOAuthBytes = 64 * 1024;
type Send = { body: string; type: string; authorization?: string };

export function timeout() {
  return new MethodError(errorCode.timedOut, "MCP sign-in timed out. Start sign-in again.");
}

export interface OAuthOperation {
  signal: AbortSignal;
  deadline?: number;
}

export class OAuthHttp {
  readonly slots = new HttpSlots();
  resolve?: Resolve;
  #clock: SessionClock;

  constructor(clock: SessionClock) {
    this.#clock = clock;
  }

  async #checked<T>(
    address: string,
    { signal: parent, deadline = Infinity }: OAuthOperation,
    run: (url: URL, options: RequestOptions, signal: AbortSignal) => Promise<T>,
  ) {
    parent.throwIfAborted();
    const now = this.#clock.now();
    if (now >= deadline) throw timeout();
    const url = new URL(mcpEndpointSchema.parse(address));
    const release = this.slots.reserve();
    if (!release)
      throw new MethodError(
        errorCode.limitReached,
        "Too many outgoing MCP requests. Try again shortly.",
      );
    const expires = Math.min(deadline, now + 15000);
    const timer = new AbortController();
    const signal = AbortSignal.any([parent, timer.signal]);
    const handle = this.#clock.setTimeout(() => timer.abort(timeout()), expires - now);
    let abort!: () => void;
    const promise = new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason);
    });
    signal.addEventListener("abort", abort);
    try {
      const options = await Promise.race([destination(url, undefined, this.resolve), promise]);
      signal.throwIfAborted();
      if (this.#clock.now() >= expires) throw timeout();
      const result = await Promise.race([run(url, options, signal), promise]);
      if (this.#clock.now() >= expires) throw timeout();
      return result;
    } finally {
      signal.removeEventListener("abort", abort);
      this.#clock.clearTimeout(handle);
      release();
    }
  }

  validate(address: string, operation: OAuthOperation) {
    return this.#checked(address, operation, async () => {});
  }

  fetch(address: string, operation: OAuthOperation, send?: Send | "probe") {
    return this.#checked(address, operation, async (url, options, signal) => {
      const headers: Record<string, string> = {
        Host: url.host,
        Accept: "application/json",
        Connection: "close",
        "Accept-Encoding": "identity",
      };
      const post = send === "probe" ? undefined : send;
      if (post) {
        const bytes = Buffer.byteLength(post.body);
        if (bytes > maxOAuthBytes) throw new Error();
        headers["Content-Length"] = String(bytes);
        headers["Content-Type"] = post.type;
        if (post.authorization) headers.Authorization = post.authorization;
      }
      const response = await new Promise<IncomingMessage>((accept, reject) => {
        const req = request({ ...options, method: post ? "POST" : "GET", headers, signal }, accept);
        req.once("error", () => reject(new Unreachable()));
        req.end(post?.body);
      });
      try {
        const status = response.statusCode!;
        if (
          (response.headers["content-encoding"] ?? "identity").toLowerCase() !== "identity" ||
          (status >= 300 && status < 400)
        )
          throw new Error();
        if (send === "probe")
          return {
            challenge: status === 401 ? response.headersDistinct["www-authenticate"] : undefined,
          };
        if (!post && (status === 404 || status === 405)) return {};
        if (isBusy(status)) throw new Unreachable();
        if (status !== 200 && !(post && status === 201)) throw new Error();
        const chunks: Buffer[] = [];
        let bytes = 0;
        const streamBytes: AsyncIterable<Buffer> = response;
        for await (const chunk of streamBytes) {
          bytes += chunk.length;
          if (bytes > maxOAuthBytes) throw new Error();
          chunks.push(chunk);
        }
        return { body: new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)) };
      } catch (error) {
        throw response.errored ? new Unreachable() : error;
      } finally {
        response.destroy();
      }
    });
  }
}

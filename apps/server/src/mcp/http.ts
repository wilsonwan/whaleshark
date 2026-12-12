import { maxHeaderBytes } from "../tools/relay-buffers.ts";
import { lookup } from "node:dns/promises";
import type { LookupAddress } from "node:dns";
import { BlockList, isIP } from "node:net";
import { checkServerIdentity } from "node:tls";
import type { RequestOptions } from "node:https";
import type { McpDefinition } from "@whaleshark/protocol";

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

export async function destination(
  url: URL,
  listener: URL,
  resolve: Resolve = (host) => lookup(host, { all: true }),
): Promise<RequestOptions> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const literal = isIP(host);
  const local =
    host === "localhost" || host === "::1" || (literal === 4 && host.startsWith("127."));
  const secure = url.protocol === "https:";
  const port = Number(url.port || (secure ? 443 : 80));
  if (!port || (!secure && !(local && url.protocol === "http:"))) throw new Error();
  const answers = literal ? [{ address: host, family: literal }] : await resolve(host);
  if (!answers.length || answers.length > 64) throw new Error();
  for (const { address, family } of answers) {
    if (!family || isIP(address) !== family || address.includes("%")) throw new Error();
    const type = family === 6 ? "ipv6" : "ipv4";
    if (loopback.check(address, type)) {
      if (!local || port === Number(listener.port)) throw new Error();
    } else if (
      local ||
      reserved.check(address, type) ||
      (privateIp.check(address, type) ? !literal : family === 6 && !unicast.check(address, type))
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

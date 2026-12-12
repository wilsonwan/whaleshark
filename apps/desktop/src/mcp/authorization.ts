import { methods } from "@whaleshark/protocol";
import { BlockList, isIP } from "node:net";

const excluded = new BlockList();
for (const [network, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  excluded.addSubnet(network, bits);
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
excluded.addSubnet("2001::", 23, "ipv6");
excluded.addSubnet("2001:db8::", 32, "ipv6");
excluded.addSubnet("2002::", 16, "ipv6");
excluded.addSubnet("3fff::", 20, "ipv6");

function publicDestination(url: URL) {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (url.port === "0" || /(^|\.)localhost\.*$/.test(host)) return false;
  switch (isIP(host)) {
    case 4:
      return !excluded.check(host);
    case 6:
      return globalV6.check(host, "ipv6") && !excluded.check(host, "ipv6");
    default:
      return true;
  }
}

const reserved = new Set([
  "response_type",
  "client_id",
  "redirect_uri",
  "state",
  "code_challenge",
  "code_challenge_method",
  "resource",
  "scope",
]);
const conflicting = new Set([
  "code",
  "error",
  "client_secret",
  "code_verifier",
  "access_token",
  "refresh_token",
  "id_token",
  "grant_type",
  "response_mode",
  "request",
  "request_uri",
]);

function safeParameters(url: URL, authorization: boolean) {
  for (const key of url.searchParams.keys()) {
    const name = key.toLowerCase();
    if (conflicting.has(name) || (reserved.has(name) && (!authorization || name !== key)))
      return false;
  }
  return true;
}

export function authorization(result: Record<string, unknown>, redirect: string) {
  if (Buffer.byteLength(JSON.stringify(result)) > 32 * 1024) return;
  const parsed = methods["mcp.signInStart"].result.safeParse(result);
  if (!parsed.success) return;
  const data = parsed.data;
  const url = new URL(data.authorizationUrl);
  const token = new URL(data.tokenEndpoint);
  const params = url.searchParams;
  const state = params.get("state");
  if (
    ![url, token, new URL(data.issuer)].every(publicDestination) ||
    !safeParameters(url, true) ||
    !safeParameters(token, false) ||
    (params.has("response_type") && params.get("response_type") !== "code") ||
    (params.has("code_challenge_method") && params.get("code_challenge_method") !== "S256") ||
    params.get("redirect_uri") !== redirect ||
    !state ||
    !methods["mcp.signInFinish"].params.shape.state.safeParse(state).success
  )
    return;
  return { ...data, state };
}

import { maxComputerAddresses, type ListedComputer } from "@whaleshark/protocol";
import { BlockList, isIP, isIPv4, isIPv6 } from "node:net";
import type { networkInterfaces } from "node:os";

/** An address that the server of a connection told of its own computer. */
export interface LearnedWay {
  address: string;
  port: number;
}

/** A place among the learned ways, which names the files of one `ssh`. */
export interface PlacedWay extends LearnedWay {
  slot: number;
}

export type WayKind = "local" | "tailnet";

export type AcceptsWay = (way: LearnedWay) => boolean;

function expandIPv6(address: string): number[] | undefined {
  const bare = address.split("%")[0] ?? address;
  if (!isIPv6(bare) || bare.includes(".")) return undefined;
  const [head = "", tail] = bare.split("::");
  const groups = (part: string) => (part === "" ? [] : part.split(":").map((g) => parseInt(g, 16)));
  const first = groups(head);
  if (tail === undefined) return first;
  const last = groups(tail);
  return [...first, ...Array.from({ length: 8 - first.length - last.length }, () => 0), ...last];
}

/** Tailscale's own ranges, 100.64.0.0/10 and fd7a:115c:a1e0::/48, and its DNS suffix. */
export function isTailnetHost(host: string): boolean {
  const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (isIPv4(bare)) {
    const [a, b] = bare.split(".").map(Number);
    return a === 100 && b !== undefined && b >= 64 && b <= 127;
  }
  const groups = expandIPv6(bare);
  if (groups) return groups[0] === 0xfd7a && groups[1] === 0x115c && groups[2] === 0xa1e0;
  return bare.toLowerCase().replace(/\.$/, "").endsWith(".ts.net");
}

const family = (address: string) => (isIPv6(address) ? "ipv6" : "ipv4");

const privateRanges = new BlockList();
privateRanges.addSubnet("10.0.0.0", 8, "ipv4");
privateRanges.addSubnet("172.16.0.0", 12, "ipv4");
privateRanges.addSubnet("192.168.0.0", 16, "ipv4");
privateRanges.addSubnet("fc00::", 7, "ipv6");

/** Undefined for a name, and for an address that is on neither kind of network. */
export function wayKind(address: string): WayKind | undefined {
  if (!isIP(address) || address.includes("%")) return undefined;
  if (isTailnetHost(address)) return "tailnet";
  return privateRanges.check(address, family(address)) ? "local" : undefined;
}

/** Whether an address that a server told can be another computer, and not this one. */
export function leadsElsewhere(
  { address }: LearnedWay,
  interfaces: ReturnType<typeof networkInterfaces>,
): boolean {
  if (wayKind(address) === undefined) return false;
  const own = new BlockList();
  for (const { address: one } of Object.values(interfaces).flatMap((list) => list ?? []))
    if (isIP(one)) own.addAddress(one, family(one));
  return !own.check(address, family(address));
}

export const sameWay = (a: LearnedWay | undefined, b: LearnedWay | undefined) =>
  a?.address === b?.address && a?.port === b?.port;

export const wayKey = ({ address, port }: LearnedWay) => `${address} ${port}`;

export const wayName = ({ address }: LearnedWay) =>
  wayKind(address) === "tailnet" ? "Tailscale" : "the local network";

/**
 * The ways to keep after the server told its addresses. While it tells none of a kind, such as when
 * Tailscale is off there, the ones it told before stay.
 */
export function keptWays(
  told: ListedComputer["addresses"],
  before: readonly LearnedWay[],
  accepts: AcceptsWay,
): LearnedWay[] {
  const now = told.filter(accepts).map(({ address, port }) => ({ address, port }));
  const kinds = new Set(now.map(({ address }) => wayKind(address)));
  const missing = before.filter((way) => accepts(way) && !kinds.has(wayKind(way.address)));
  return [...now, ...missing].slice(0, maxComputerAddresses);
}

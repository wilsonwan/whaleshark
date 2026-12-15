import { errorCode } from "@whaleshark/protocol";
import type { LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { MethodError } from "../method-error.ts";

export type Resolve = (hostname: string) => Promise<LookupAddress[]>;

const resolveAll: Resolve = (hostname) => lookup(hostname, { all: true });

const nonPublic = new BlockList();
for (const [network, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  // BlockList includes IPv4-mapped addresses. NAT64 and 6to4 embed the IPv4 bits at offsets 96 and 16.
  nonPublic.addSubnet(network, bits);
  nonPublic.addSubnet(`64:ff9b::${network}`, 96 + bits, "ipv6");
  const hex = Buffer.from(network.split(".").map(Number)).toString("hex");
  nonPublic.addSubnet(`2002:${hex.slice(0, 4)}:${hex.slice(4)}::`, 16 + bits, "ipv6");
}
nonPublic.addSubnet("::", 96, "ipv6");
nonPublic.addSubnet("fc00::", 7, "ipv6");
nonPublic.addSubnet("fe80::", 10, "ipv6");
nonPublic.addSubnet("ff00::", 8, "ipv6");

function refused(): MethodError {
  return new MethodError(
    errorCode.invalidParams,
    "This address is not allowed: it must be https to a public address, or an address on this connection's computer.",
  );
}

function loopback(address: string): boolean {
  return address === "::1" || (isIP(address) === 4 && address.startsWith("127."));
}

function isPublic(address: string): boolean {
  return !nonPublic.check(address, isIP(address) === 6 ? "ipv6" : "ipv4");
}

function host(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, "");
}

export function parseAddress(address: string): URL {
  const url = URL.parse(address);
  if (
    !url ||
    Array.from(address).length > 2048 ||
    !/^https?:\/\/[^/]/i.test(address) ||
    /[?#\\\s]/u.test(address) ||
    url.username ||
    url.password
  )
    throw refused();
  const hostname = host(url);
  if (hostname !== "localhost" && !loopback(hostname)) {
    if (url.protocol !== "https:" || (isIP(hostname) && !isPublic(hostname))) throw refused();
  }
  return url;
}

async function resolveChecked(hostname: string, resolve: Resolve): Promise<LookupAddress[]> {
  const addresses = await resolve(hostname);
  const allowed = hostname === "localhost" ? loopback : isPublic;
  if (!addresses.length || !addresses.every(({ address }) => allowed(address))) throw refused();
  return addresses;
}

export async function checkAddress(address: string, resolve: Resolve = resolveAll): Promise<void> {
  const hostname = host(parseAddress(address));
  if (!isIP(hostname)) {
    try {
      await resolveChecked(hostname, resolve);
    } catch {
      throw refused();
    }
  }
}

export function checkedLookup(resolve: Resolve = resolveAll): LookupFunction {
  return (hostname, options, callback) => {
    void resolveChecked(hostname, resolve).then(
      (addresses) => {
        if (options.all) callback(null, addresses);
        else callback(null, addresses[0].address, addresses[0].family);
      },
      (error: unknown) => callback(error instanceof Error ? error : refused(), ""),
    );
  };
}

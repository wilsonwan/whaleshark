import fs from "node:fs";
import { BlockList, isIPv4, isIPv6 } from "node:net";
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";

// Tailscale's own ranges.
const tailnetRanges = new BlockList();
tailnetRanges.addSubnet("100.64.0.0", 10, "ipv4");
tailnetRanges.addSubnet("fd7a:115c:a1e0::", 48, "ipv6");

function isTailnetAddress(address: string): boolean {
  return tailnetRanges.check(address, isIPv6(address) ? "ipv6" : "ipv4");
}

export function routes(): string {
  try {
    const fd = fs.openSync("/proc/net/route", "r");
    try {
      const bytes = Buffer.alloc(64 * 1024);
      const length = fs.readSync(fd, bytes);
      return bytes.toString("utf8", 0, length);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return "";
  }
}

function defaultRoute(table: string) {
  let best: string | undefined;
  let metric = Infinity;
  for (const line of table.split("\n")) {
    const [name, dest, , flags, , , cost, mask] = line.trim().split(/\s+/);
    if (
      dest === "00000000" &&
      mask === "00000000" &&
      parseInt(flags!, 16) & 1 &&
      Number(cost) < metric
    ) {
      best = name;
      metric = Number(cost);
    }
  }
  return best;
}

function privateV4(ip: string) {
  return /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(ip);
}

interface TailnetSelf {
  TailscaleIPs?: unknown;
  sshHostKeys?: unknown;
}

function tailnetSelf(status: string): TailnetSelf | undefined {
  try {
    const data = JSON.parse(status) as { BackendState?: unknown; Self?: TailnetSelf } | null;
    return data?.BackendState === "Running" ? data.Self : undefined;
  } catch {
    return undefined;
  }
}

function tailnetIPs(status: string): unknown[] {
  const ips = tailnetSelf(status)?.TailscaleIPs;
  return Array.isArray(ips) ? ips : [];
}

/** The host keys Tailscale SSH answers with. Empty while Tailscale SSH is off. */
export function tailscaleSshKeys(status: string): string[] {
  const keys = tailnetSelf(status)?.sshHostKeys;
  return Array.isArray(keys) ? keys.filter((key) => typeof key === "string") : [];
}

type Interfaces = Record<string, Pick<NetworkInterfaceInfo, "address" | "internal">[] | undefined>;

/** Whether a network interface leads only to containers and virtual machines of this computer. */
const isOfContainers = (name: string) =>
  /^(docker|br-|veth|virbr|cni|podman|lxc|lxd|vnet)/.test(name);

/** Differs after the addresses of this computer changed at which others may reach it. */
export const ownNetwork = (interfaces: Interfaces = networkInterfaces()) =>
  JSON.stringify(
    Object.entries(interfaces)
      .filter(([name]) => !isOfContainers(name))
      .map(([name, list = []]) => [name, list.map(({ address }) => address)]),
  );

export function candidates(interfaces: Interfaces, table: string, status: string) {
  const first = defaultRoute(table);
  const local = new Set<string>();
  const ipv4: string[] = [];
  const ipv6: string[] = [];
  const names = Object.keys(interfaces).sort();
  for (const name of first ? [first, ...names.filter((name) => name !== first)] : names) {
    if (isOfContainers(name)) continue;
    for (const { address, internal } of interfaces[name] ?? []) {
      if (internal || local.has(address) || address.includes("%")) continue;
      if (isIPv4(address) && privateV4(address)) ipv4.push(address);
      else if (isIPv6(address) && /^f[cd]/i.test(address) && !isTailnetAddress(address))
        ipv6.push(address);
      else if (!(isIPv4(address) || isIPv6(address)) || !isTailnetAddress(address)) continue;
      local.add(address);
    }
  }
  const ips = tailnetIPs(status).filter(
    (ip): ip is string => typeof ip === "string" && local.has(ip),
  );
  const tailnet = ips.find(isIPv4) ?? ips.find(isIPv6);
  const lan = [...ipv4, ...ipv6].filter((ip) => !ips.includes(ip));
  return [...(tailnet ? [tailnet] : []), ...lan]
    .slice(0, 8)
    .map((address) => ({ address, tailnet: address === tailnet }));
}

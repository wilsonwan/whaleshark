import fs from "node:fs";
import { isIPv4, isIPv6 } from "node:net";
import type { NetworkInterfaceInfo } from "node:os";
import { isTailnetHost } from "../ssh/tailnet";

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

function tailnetIPs(status: string): unknown[] {
  try {
    const data = JSON.parse(status) as {
      BackendState?: unknown;
      Self?: { TailscaleIPs?: unknown };
    } | null;
    if (data?.BackendState === "Running" && Array.isArray(data.Self?.TailscaleIPs))
      return data.Self.TailscaleIPs;
  } catch {
    return [];
  }
  return [];
}

type Interfaces = Record<string, Pick<NetworkInterfaceInfo, "address" | "internal">[] | undefined>;

export function candidates(interfaces: Interfaces, table: string, status: string) {
  const first = defaultRoute(table);
  const local = new Set<string>();
  const ipv4: string[] = [];
  const ipv6: string[] = [];
  const names = Object.keys(interfaces).sort();
  for (const name of first ? [first, ...names.filter((name) => name !== first)] : names) {
    if (/^(docker|br-|veth|virbr|cni|podman|lxc|lxd|vnet)/.test(name)) continue;
    for (const { address, internal } of interfaces[name] ?? []) {
      if (internal || local.has(address) || address.includes("%")) continue;
      if (isIPv4(address) && privateV4(address)) ipv4.push(address);
      else if (isIPv6(address) && /^f[cd]/i.test(address) && !isTailnetHost(address))
        ipv6.push(address);
      else if (!(isIPv4(address) || isIPv6(address)) || !isTailnetHost(address)) continue;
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

import { BlockList, isIP } from "node:net";

const own = new BlockList();
own.addSubnet("127.0.0.0", 8);
own.addSubnet("0.0.0.0", 8);
own.addAddress("::1", "ipv6");
own.addAddress("::", "ipv6");

/** Whether an address leads to the computer that calls it, and so to another one after a move. */
export function meansThisComputer(address: string): boolean {
  const host = new URL(address).hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  const family = isIP(host);
  if (family) return own.check(host, family === 6 ? "ipv6" : "ipv4");
  return host === "localhost" || host.endsWith(".localhost") || host === "localhost.localdomain";
}

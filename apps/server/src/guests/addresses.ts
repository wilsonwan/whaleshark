import { isIPv4, isIPv6 } from "node:net";

/** Whom a way in lets through: this computer alone, the person's Tailscale network, or everybody. */
export type Audience = "here" | "network" | "anyone";

/** The start of the addresses that Tailscale gives to devices, fd7a:115c:a1e0::/48. */
const networkStart = "fd7a:115c:a1e0:";

export interface Address {
  /**
   * The same for everybody who shares a connection to the internet: an IPv4 address or a /64. In
   * the person's Tailscale network, where all share one /64, it is the address of the device.
   */
  one: string;
  /** The /48 of an IPv6 address, which one customer of a provider may hold as a whole. */
  wide: string | undefined;
  audience: Audience;
}

function groupsOf(address: string): string[] {
  const [head = "", tail] = address.split("::");
  const split = (part: string) => (part ? part.split(":") : []);
  const before = split(head);
  const after = split(tail ?? "");
  const missing = tail === undefined ? 0 : 8 - before.length - after.length;
  return [...before, ...Array<string>(missing).fill("0"), ...after];
}

function readIPv4(address: string): Address {
  const [first, second] = address.split(".").map(Number) as [number, number];
  const isNetwork = first === 100 && second >= 64 && second < 128;
  return {
    one: address,
    wide: undefined,
    audience: first === 127 ? "here" : isNetwork ? "network" : "anyone",
  };
}

/** Undefined for what is no address. An IPv4 address in the form of IPv6 is read as IPv4. */
export function readAddress(given: string): Address | undefined {
  if (isIPv4(given)) return readIPv4(given);
  const [plain = ""] = given.split("%");
  if (!isIPv6(plain)) return undefined;
  const groups = groupsOf(new URL(`http://[${plain}]`).hostname.slice(1, -1));
  if (groups.slice(0, 5).every((group) => group === "0") && groups[5] === "ffff") {
    const bytes = groups.slice(6).flatMap((group) => {
      const value = Number.parseInt(group, 16);
      return [value >> 8, value & 255];
    });
    return readIPv4(bytes.join("."));
  }
  const whole = groups.join(":");
  if (whole.startsWith(networkStart)) return { one: whole, wide: undefined, audience: "network" };
  const isHere = groups.every((group, index) => group === (index === 7 ? "1" : "0"));
  return {
    one: `${groups.slice(0, 4).join(":")}:`,
    wide: `${groups.slice(0, 3).join(":")}:`,
    audience: isHere ? "here" : "anyone",
  };
}

export function mayEnter({ audience: from }: Address, audience: Audience): boolean {
  return audience === "anyone" || from === audience;
}

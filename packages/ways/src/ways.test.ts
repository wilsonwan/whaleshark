import { describe, expect, test } from "vite-plus/test";
import { keptWays, leadsElsewhere, wayKind } from "./ways";

const way = (address: string, port = 22) => ({ address, port });
const own = {
  lo: [{ address: "127.0.0.1", internal: true }],
  eth0: [
    { address: "192.168.1.7", internal: false },
    { address: "fd12::7", internal: false },
  ],
  tailscale0: [{ address: "100.101.1.7", internal: false }],
} as unknown as Parameters<typeof leadsElsewhere>[1];

test.each([
  ["192.168.1.5", "local"],
  ["10.4.0.5", "local"],
  ["172.31.0.5", "local"],
  ["fd12::5", "local"],
  ["100.101.1.5", "tailnet"],
  ["fd7a:115c:a1e0::5", "tailnet"],
  ["172.32.0.5", undefined],
  ["203.0.113.5", undefined],
  ["kiln.example", undefined],
])("%s is %s", (address, kind) => expect(wayKind(address)).toBe(kind));

describe("an address that a server tells", () => {
  test.each(["192.168.1.5", "100.101.1.5", "fd12::5"])("may lead to %s", (address) =>
    expect(leadsElsewhere(way(address), own)).toBe(true),
  );

  test.each([
    "127.0.0.1",
    "127.8.0.1",
    "::1",
    "::ffff:127.0.0.1",
    "0.0.0.0",
    "::",
    "169.254.169.254",
    "fe80::5",
    "224.0.0.1",
    "255.255.255.255",
    "203.0.113.5",
    "localhost",
    "kiln.example",
    "192.168.1.7",
    "::ffff:192.168.1.7",
    "100.101.1.7",
    "fd12:0:0::7",
  ])("does not lead to %s", (address) => expect(leadsElsewhere(way(address), own)).toBe(false));
});

describe("the ways that are kept", () => {
  const all = () => true;

  test("follow the computer to another network", () => {
    const before = [way("100.101.1.5"), way("192.168.1.5")];
    const told = [way("100.101.1.5"), way("10.0.0.5", 2222)];
    expect(keptWays(told, before, all, 8)).toEqual(told);
  });

  test("stay while the server tells none of their kind", () => {
    const before = [way("100.101.1.5"), way("192.168.1.5")];
    expect(keptWays([way("10.0.0.5")], before, all, 8)).toEqual([way("10.0.0.5"), before[0]]);
    expect(keptWays([], before, all, 8)).toEqual(before);
  });

  test("hold nothing that is not accepted, now or from before", () => {
    const accepts = ({ address }: { address: string }) => address.startsWith("10.");
    expect(keptWays([way("127.0.0.1")], [way("192.168.1.5")], accepts, 8)).toEqual([]);
  });
});

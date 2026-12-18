import { expect, test } from "vite-plus/test";
import { candidates } from "./addresses";

const addresses = (...ips: string[]) => ips.map((address) => ({ address, internal: false }));
const v4 = "100.64.0.1";
const v6 = "fd7a:115c:a1e0::2";
const running = (ips: unknown[]) =>
  JSON.stringify({ BackendState: "Running", Self: { TailscaleIPs: ips } });
const routes = `Iface Destination Gateway Flags RefCnt Use Metric Mask
eth0 00000000 0100000A 0003 0 0 100 00000000
wlan0 00000000 0100000A 0003 0 0 10 00000000
eth1 00000000 0100000A 0003 0 0 5 000000FF
eth2 00000000 0100000A 0000 0 0 0 00000000`;

test("tailnet IPv4 before default LAN, other interfaces by name, then unique local IPv6", () => {
  const interfaces = {
    tailscale0: addresses(v6, v4, "100.100.12.34"),
    eth2: addresses("172.31.255.255", "fc00::1"),
    wlan0: addresses("192.168.1.2", "fdff::1"),
    eth0: addresses("10.0.0.1", "172.16.0.1"),
    eth1: addresses("10.0.0.1", "192.168.1.3"),
  };
  expect(
    candidates(interfaces, routes, running([null, "100.65.0.1", v6, v4, "100.100.12.34"])).map(
      (a) => a.address,
    ),
  ).toEqual([
    v4,
    "192.168.1.2",
    "10.0.0.1",
    "172.16.0.1",
    "192.168.1.3",
    "172.31.255.255",
    "fdff::1",
    "fc00::1",
  ]);
  expect(candidates(interfaces, "", running([v6, "100.64.2.1"]))[0]).toEqual({
    address: v6,
    tailnet: true,
  });
  expect(candidates(interfaces, "", "")[0]).toEqual({ address: "10.0.0.1", tailnet: false });
});

test("ignore stopped, malformed and non-local tailnet data", () => {
  const interfaces = { tun: addresses(v4, v6) };
  for (const status of [
    "",
    "null",
    "{",
    running([{}, 42, "100.64.2.3"]),
    running([v4]).replace("Running", "Stopped"),
    '{"BackendState":"Running","Self":{"TailscaleIPs":"100.64.0.1"}}',
  ])
    expect(candidates(interfaces, "", status)).toEqual([]);
});

test("exclude non-LAN and invalid addresses even in the status reply", () => {
  const bad = [
    "127.0.0.1",
    "::1",
    "0.0.0.0",
    "169.254.1.2",
    "fe80::2",
    "8.8.8.8",
    "2001:db8::1",
    "172.15.255.255",
    "172.32.0.0",
    "192.169.1.2",
    "10.1.2.999",
    "-p",
    "fd00::1%a",
    "fdzz::2",
  ];
  const interfaces = { eth: [...addresses(...bad), { address: "10.1.1.1", internal: true }] };
  expect(candidates(interfaces, "", running(bad))).toEqual([]);
});

test.each(["docker", "br-", "veth", "virbr", "cni", "podman", "lxc", "lxd", "vnet"])(
  "exclude %s interfaces",
  (prefix) => {
    expect(
      candidates({ [prefix + "1"]: addresses(v4, "10.1.2.3", "fc00::2") }, "", running([v4])),
    ).toEqual([]);
  },
);

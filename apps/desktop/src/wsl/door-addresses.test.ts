import { expect, test } from "vite-plus/test";
import { doorAddresses, firstAddress } from "./door-addresses";

const at = (...addresses: string[]) => addresses.map((address) => ({ address, internal: false }));

test("a phone gets Tailscale's address first, then the network this computer is on", () => {
  const found = doorAddresses(
    {
      "Loopback Pseudo-Interface 1": [{ address: "127.0.0.1", internal: true }],
      "vEthernet (WSL (Hyper-V firewall))": at("172.20.0.1"),
      "VMware Network Adapter VMnet8": at("192.168.75.1"),
      "VirtualBox Host-Only Network": at("192.168.56.1"),
      "Ethernet 2": at("fe80::1", "10.0.0.9"),
      WLAN: at("192.168.1.20", "2001:db8::1"),
      Tailscale: at("100.101.102.103", "fd7a:115c:a1e0::1"),
      Mobilfunk: at("100.70.1.1", "203.0.113.4", "169.254.3.3", "172.32.0.1"),
    },
    "192.168.1.20",
  );
  expect(found).toEqual([
    { address: "100.101.102.103", adapter: "Tailscale", tailnet: true },
    { address: "192.168.1.20", adapter: "WLAN", tailnet: false },
    { address: "10.0.0.9", adapter: "Ethernet 2", tailnet: false },
  ]);
});

test("asking for the first address ends with or without a network", async () => {
  expect(await firstAddress()).toSatisfy(
    (address) => address === undefined || /^\d+(\.\d+){3}$/.test(String(address)),
  );
});

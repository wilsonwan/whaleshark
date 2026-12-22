import { EventEmitter } from "node:events";
import { expect, test, vi } from "vite-plus/test";
import { checkWhenBack, networkOf } from "./back";

test("a computer that wakes and a window that comes to the front check the connections", () => {
  const check = vi.fn();
  const window = new EventEmitter();
  const power = new EventEmitter();
  checkWhenBack({ checkConnections: check }, window, power);
  expect(check).not.toHaveBeenCalled();
  power.emit("resume");
  window.emit("focus");
  expect(check.mock.calls).toEqual([[true], [false]]);
});

test("the network is told by the addresses others reach this computer by", () => {
  const address = (address: string, internal = false) =>
    ({ address, internal, family: "IPv4", netmask: "", mac: "", cidr: null }) as const;
  const home = networkOf({ lo: [address("127.0.0.1", true)], wlan0: [address("192.0.2.7")] });
  expect(home).toBe("192.0.2.7");
  expect(networkOf({ wlan0: [address("192.0.2.7"), address("fe80::1")] })).toBe(home);
  expect(networkOf({ wlan0: [address("198.51.100.4")] })).not.toBe(home);
  expect(networkOf({ wlan0: undefined })).toBe("");
});

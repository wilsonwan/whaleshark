import { expect, test } from "vite-plus/test";
import { mayEnter, readAddress, type Address } from "./addresses.ts";

const read = (address: string) => readAddress(address) as Address;

test("an address is one of its kind, however it is written", () => {
  expect(read("203.0.113.7")).toEqual({ one: "203.0.113.7", wide: undefined, audience: "anyone" });
  for (const same of ["::ffff:203.0.113.7", "::ffff:cb00:7107", "0:0:0:0:0:FFFF:203.0.113.7"])
    expect(read(same)).toEqual(read("203.0.113.7"));
  expect(read("2001:db8:1:2::9")).toEqual(read("2001:0DB8:0001:0002:ffff:ffff:ffff:1%eth0"));
  expect(read("2001:db8:1:2::9").one).not.toBe(read("2001:db8:1:3::9").one);
  expect(read("2001:db8:1:2::9").wide).toBe(read("2001:db8:1:3::9").wide);
  expect(read("2001:db8:1:2::9").wide).not.toBe(read("2001:db8:2:2::9").wide);
  expect(read("2001:db8::").one).toBe("2001:db8:0:0:");
});

test("in the person's network each device is one, although all share a /64", () => {
  const first = read("fd7a:115c:a1e0::1");
  expect(first).toEqual({ one: "fd7a:115c:a1e0:0:0:0:0:1", wide: undefined, audience: "network" });
  expect(read("fd7a:115c:a1e0::2").one).not.toBe(first.one);
  expect(read("FD7A:115C:A1E0:0::0:1")).toEqual(first);
});

test("what is no address is refused", () => {
  for (const text of ["", "localhost", "203.0.113", "203.0.113.7:80", "[::1]", "::1::", "%lo"])
    expect(readAddress(text)).toBeUndefined();
});

test("each way in lets its own people through", () => {
  const network = ["100.64.0.0", "100.127.255.255", "::ffff:100.64.0.1", "fd7a:115c:a1e0::1"];
  const outside = [
    "100.63.255.255",
    "100.128.0.0",
    "fd7a:115c:a1e1::1",
    "fd7a:115c:a1::1",
    "192.168.1.4",
    "10.0.0.1",
    "fe80::1",
  ];
  const here = ["127.0.0.1", "127.8.9.1", "::ffff:127.0.0.1", "::1"];
  for (const address of [...network, ...outside, ...here]) {
    expect(mayEnter(read(address), "anyone")).toBe(true);
    expect({ address, may: mayEnter(read(address), "network") }).toEqual({
      address,
      may: network.includes(address),
    });
    expect({ address, may: mayEnter(read(address), "here") }).toEqual({
      address,
      may: here.includes(address),
    });
  }
});

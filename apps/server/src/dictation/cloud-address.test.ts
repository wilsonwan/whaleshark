import { isIP } from "node:net";
import { expect, test } from "vite-plus/test";
import { checkAddress, checkedLookup, type Resolve } from "./cloud-address.ts";

const refused = {
  code: "invalid_params",
  message:
    "This address is not allowed: it must be https to a public address, or an address on this connection's computer.",
};
const answers =
  (...addresses: string[]): Resolve =>
  async () =>
    addresses.map((address) => ({ address, family: isIP(address) }));
const publicOnly = answers("1.1.1.1", "2606:4700:4700::1111");

test.each([
  "speech.example",
  "//speech.example",
  "https:speech.example",
  "https://",
  "https:///speech.example",
  "https://speech.example/a b",
  "https://speech.example\\test",
  "ftp://127.0.0.1",
  "http://speech.example",
  "http://1.1.1.1",
  "https://me@speech.example",
  "https://:password@speech.example",
  "https://speech.example?",
  "https://speech.example#",
  "https://speech.example?v=1",
  "https://speech.example/#v",
])("refuses %s", async (address) => {
  await expect(checkAddress(address, publicOnly)).rejects.toMatchObject(refused);
});

test("a custom address can have at most 2048 characters", async () => {
  const longest = "https://speech.example/".padEnd(2048, "a");
  await checkAddress(longest, publicOnly);
  await expect(checkAddress(`${longest}b`, publicOnly)).rejects.toMatchObject(refused);
});

test.each([
  "0.255.255.255",
  "10.0.0.1",
  "100.64.0.0",
  "100.127.255.255",
  "169.254.169.254",
  "172.16.0.0",
  "172.31.255.255",
  "192.0.0.120",
  "192.168.0.11",
  "198.18.1.1",
  "198.19.255.255",
  "224.1.2.3",
  "239.255.255.255",
  "240.0.0.1",
  "255.255.255.255",
  "0x0a000001",
  "3232235777",
  "[::]",
  "[::192.168.0.1]",
  "[fe80::1]",
  "[febf::1]",
  "[fc00::1]",
  "[fdff::1]",
  "[ff02::1]",
  "[::ffff:127.0.0.1]",
  "[::ffff:a00:1]",
  "[64:ff9b::192.168.0.1]",
  "[64:ff9b::7f00:1]",
  "[2002:ac10:aa::1]",
  "[2002:7f00:1::]",
])("refuses a non-public host %s as a literal or in a DNS answer", async (host) => {
  await expect(checkAddress(`https://${host}/v1`, publicOnly)).rejects.toMatchObject(refused);
  const ip = new URL(`https://${host}`).hostname.replace(/^\[|\]$/g, "");
  await expect(
    checkAddress("https://speech.example", answers("1.1.1.1", ip)),
  ).rejects.toMatchObject(refused);
});

test.each([
  "http://127.0.0.1:8080/v1",
  "https://127.255.255.254",
  "http://[::1]",
  "https://[::1]:8080",
  "https://100.63.255.255",
  "https://100.128.0.0",
  "https://172.15.255.255",
  "https://172.32.0.0",
  "https://[::ffff:1.1.1.1]",
  "https://[64:ff9b::101:101]",
  "https://[2002:101:101::]",
  "https://[2606:4700:4700::1111]",
])("accepts %s without consulting DNS", async (address) => {
  await checkAddress(address, answers());
});

test("localhost only takes loopback answers, and other hosts only public answers", async () => {
  await checkAddress("http://localhost", answers("::1", "127.0.0.1"));
  await expect(checkAddress("https://localhost", answers("::1", "1.1.1.1"))).rejects.toMatchObject(
    refused,
  );
  await expect(checkAddress("https://speech.example", answers("127.0.0.1"))).rejects.toMatchObject(
    refused,
  );
  await expect(checkAddress("https://speech.example", answers())).rejects.toMatchObject(refused);
  await expect(
    checkAddress("https://speech.example", async () => {
      throw new Error("DNS");
    }),
  ).rejects.toMatchObject(refused);
});

test.each([true, false])("the connection checks every answer even with all = %s", async (all) => {
  function connect(resolve: Resolve) {
    return new Promise((accept, reject) => {
      checkedLookup(resolve)("speech.example", { all }, (error, addresses, family) => {
        if (error) reject(error);
        else accept(all ? addresses : { address: addresses, family });
      });
    });
  }
  const expected = await publicOnly("speech.example");
  expect(await connect(publicOnly)).toEqual(all ? expected : expected[0]);
  await expect(connect(answers("1.1.1.1", "10.0.0.5"))).rejects.toMatchObject(refused);
});

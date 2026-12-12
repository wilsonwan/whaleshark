import { mcpDefinitionSchema } from "@whaleshark/protocol";
import { isIP } from "node:net";
import { expect, test, vi } from "vite-plus/test";
import { destination, requestHeaders, type Http } from "./http.ts";

const listener = new URL("http://127.0.0.1:4222/mcp");
const url = new URL("https://docs.example:4443/mcp/path?q=1#ignore");
const answer = (address: string) => ({ address, family: isIP(address) });
const publicIp = answer("8.8.8.8");
const local = answer("127.1.2.3");
const literal = (ip: string, protocol = "https") =>
  new URL(protocol + "://" + (isIP(ip) === 6 ? "[" + ip + "]" : ip));

test("each connection checks all answers and pins the address, original host and port", async () => {
  const addresses = Array.from({ length: 64 }, () => publicIp);
  addresses[63] = answer("1.1.1.1");
  const resolve = vi.fn(async () => addresses);
  const options = await destination(url, listener, resolve);
  expect(options).toMatchObject({
    hostname: publicIp.address,
    port: 4443,
    path: "/mcp/path?q=1",
    agent: false,
    servername: url.hostname,
    rejectUnauthorized: true,
    maxHeaderSize: 16384,
  });
  const verify = (subjectaltname: string) =>
    options.checkServerIdentity!(publicIp.address, { subjectaltname } as never);
  expect(verify("DNS:docs.example")).toBeUndefined();
  expect(verify("DNS:other.example")).toBeInstanceOf(Error);
  expect(verify("IP Address:" + publicIp.address)).toBeInstanceOf(Error);
  expect(resolve).toHaveBeenCalledExactlyOnceWith(url.hostname);
  addresses.push(publicIp);
  await expect(destination(url, listener, resolve)).rejects.toThrow();
  addresses.pop();
  addresses[63] = local;
  await expect(destination(url, listener, resolve)).rejects.toThrow();
  addresses.length = 0;
  await expect(destination(url, listener, resolve)).rejects.toThrow();
  for (const ip of ["2606:4700:4700::1111", "::ffff:8.8.8.8"]) {
    await expect(destination(url, listener, async () => [answer(ip)])).resolves.toMatchObject({
      hostname: ip,
    });
  }
});
test("only explicitly saved private addresses use HTTPS and only loopback uses HTTP", async () => {
  for (const ip of ["10.1.0.2", "172.31.1.1", "192.168.1.9", "fd11::1", "::ffff:10.0.0.1"]) {
    await expect(destination(literal(ip), listener)).resolves.toMatchObject({
      rejectUnauthorized: true,
      servername: "",
    });
    await expect(destination(literal(ip, "http"), listener)).rejects.toThrow();
    await expect(destination(url, listener, async () => [publicIp, answer(ip)])).rejects.toThrow();
  }
  for (const ip of ["127.0.0.1", "127.255.1.1", "::1"]) {
    await expect(destination(literal(ip, "http"), listener)).resolves.toMatchObject({
      hostname: ip,
    });
  }
  const host = new URL("http://localhost/");
  await expect(destination(host, listener, async () => [local, publicIp])).rejects.toThrow();
  await expect(destination(host, listener, async () => [local])).resolves.toMatchObject({
    hostname: local.address,
  });
  await expect(destination(listener, listener)).rejects.toThrow();
  await expect(destination(new URL("http://127.0.0.1:0"), listener)).rejects.toThrow();
  await expect(
    destination(new URL("http://localhost:4222"), listener, async () => [
      answer("::ffff:127.0.0.1"),
    ]),
  ).rejects.toThrow();
});
test("special destinations fail even as literals and mapped addresses", async () => {
  for (const ip of [
    "0.0.0.0",
    "100.64.0.1",
    "169.254.1.1",
    "192.0.0.1",
    "192.0.2.2",
    "192.88.99.1",
    "198.18.1.1",
    "198.51.100.8",
    "203.0.113.1",
    "224.1.1.2",
    "255.255.255.255",
    "::",
    "fe80::1",
    "ff00::1",
    "2001:db8::1",
    "2002:7f00:1::",
    "3fff::1",
    "64:ff9b::127.0.0.1",
    "2001::1",
  ]) {
    for (const address of isIP(ip) === 4 ? [ip, "::ffff:" + ip] : [ip]) {
      await expect(destination(literal(address), listener)).rejects.toThrow();
      await expect(
        destination(url, listener, async () => [publicIp, answer(address)]),
      ).rejects.toThrow();
    }
  }
});
const saved: Http = {
  kind: "http",
  url: url.href,
  headers: { Accept: "anything" },
  secretHeaders: [],
  auth: "none",
};
test("transport headers prevail, secret names cannot override them and all fields fit 64 KiB", () => {
  const build = (headers: Record<string, string>, secrets: Record<string, string> = {}) =>
    requestHeaders(url, { ...saved, headers }, secrets, "POST", 11, "session", "version");
  for (const key of [
    "Host",
    "Origin",
    "coNNection",
    "Keep-Alive",
    "Proxy-Connection",
    "Forwarded",
    "X-HTTP-Method-Override",
    "X-Method-Override",
    "Transfer-Encoding",
    "Content-Length",
    "MCP-Session-ID",
    "mcp-protocol-version",
    "X-Forwarded-Host",
    "Proxy-Authorization",
    "Last-Event-ID",
    "Upgrade",
    "Expect",
    "Trailer",
    "TE",
    "Content-Encoding",
  ]) {
    expect(() => build({ [key]: "value" })).toThrow();
    expect(() => build({}, { [key]: "value" })).toThrow();
  }
  for (const key of ["Accept", "Content-Type", "Accept-Encoding"])
    expect(() => build({}, { [key]: "value" })).toThrow();
  for (const value of ["x\ry", "x\ny", "🐋", "x\0", " trailing "])
    expect(() => build({}, { key: value })).toThrow();
  expect(() => build({ Authorization: "value" })).toThrow();
  expect(() => build({ key: "one" }, { KEY: "two" })).toThrow();
  expect(() =>
    requestHeaders(url, { ...saved, auth: "oauth" }, { authorization: "value" }, "GET", 0),
  ).toThrow();
  const fixed = Object.entries(build({ x: "" })).reduce(
    (n, [k, v]) => n + k.length + v.length + 4,
    2,
  );
  const fits = "x".repeat(65536 - fixed);
  expect(build({ x: fits }).x?.length).toBe(fits.length);
  expect(() => build({ x: fits + "x" })).toThrow();
});

test("the saved canonical URL can use exactly 2048 characters after escaping", () => {
  const parse = (url: string) =>
    mcpDefinitionSchema.safeParse({ name: "docs", enabled: true, transport: { ...saved, url } });
  const raw = "https://docs.example/a b".padEnd(2046, "x");
  const canonical = new URL(raw).href;
  expect(canonical).toHaveLength(2048);
  expect(parse(raw).data?.transport).toMatchObject({ url: canonical });
  expect(parse(canonical).success).toBe(true);
  expect(parse(raw + "x").success).toBe(false);
  expect(parse(canonical + "x").success).toBe(false);
});

test("a bearer header is only added on the exact saved OAuth HTTPS destination", () => {
  const transport: Http = {
    kind: "http",
    headers: {},
    secretHeaders: [],
    auth: "oauth",
    url: url.href,
  };
  const headers = (target: URL, source: Http) =>
    requestHeaders(target, source, {}, "GET", 0, undefined, undefined, "test-only");
  expect(headers(url, transport).authorization === "Bearer test-only").toBe(true);
  expect(() => headers(new URL("/other", url), transport)).toThrow();
  expect(() => headers(url, { ...transport, auth: "none" })).toThrow();
  expect(() => headers(listener, { ...transport, url: listener.href })).toThrow();
});

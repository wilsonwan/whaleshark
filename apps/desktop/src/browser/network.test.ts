import { publicDestination, websiteNetwork, websitePort } from "./website-network";
import { EventEmitter, once } from "node:events";
import { connect } from "node:net";
import type { Session, WebContents } from "electron";
import { test, expect, vi } from "vite-plus/test";
import { address, bounded, destination } from "./address";
import { requests, restrictHeaders, guard, pin } from "./network";

const origin = "http://127.0.0.1:5173";
test.each([
  "0",
  "http://[::2]:80",
  "ftp://127.0.0.1",
  "https://localhost:",
  "http://localhost:0",
  "http://localhost:65536",
  "http://localhost:000001",
  "http://127.1",
  "http://127.0.00.1",
  "http://2130706433",
  "http://0x7f000001",
  "http://0.0.0.0",
  "http://127.0.0.1.",
  "http://%31%32%37.0.0.1",
  "http://127.0.0.1.evil",
  "http://localhost@127.0.0.1",
  "http://@127.0.0.1",
  "http://user:password@localhost",
  "http://localhost\\x",
  "http://localhost/ x",
  "http://localhost/\x00",
  "http://localhost/\u0085",
  "http://localhost/\n",
  "http:////localhost",
  "//localhost",
  "https://other.test",
  "localhost:",
  "localhost:0",
  "localhost:5173@other.test",
  "localhost.other.test",
  "localhost@127.0.0.1",
  "other.test:80",
])("rejects %j before loading", (value) => expect(address(value, true)).toBeUndefined());

test.each([
  ["localhost:4567", "http://localhost:4567/"],
  ["127.0.0.1:4567", "http://127.0.0.1:4567/"],
  ["LocalHost:4567/a?b#c", "http://localhost:4567/a?b#c"],
  ["localhost", "http://localhost/"],
])("opens %j as it is typed", (typed, href) => {
  expect(address(typed, true)?.href).toBe(href);
  expect(address(typed)).toBeUndefined();
});
test("only typed input accepts shorthand and both forms have a code point limit", () => {
  expect(address("HTTP://LOCALHOST:00080/a?b#c", true)?.href).toBe("http://localhost/a?b#c");
  expect(address("https://localhost", true)?.href).toBe("https://localhost/");
  expect(address("http://localhost")).toBeUndefined();
  expect(bounded("🌱".repeat(2048))).toBe(true);
  expect(bounded("🌱".repeat(2049))).toBe(false);
  const limit = (origin + "/").padEnd(2048, "a");
  expect(address(limit)?.href).toBe(limit);
  expect(address(limit + "a")).toBeUndefined();
  expect(address(origin + "/" + "a".repeat(2048) + "/..")).toBeUndefined();
  expect(address(limit.slice(0, -1) + "é")).toBeUndefined();
  expect(address("http://localhost:65535", true)?.port).toBe("65535");
});
test("only matching socket and HTTP requests may start and receive a response while bound", () => {
  const onBeforeRequest = vi.fn(),
    onHeadersReceived = vi.fn(),
    blocked = vi.fn();
  let live = true;
  requests(
    { webRequest: { onBeforeRequest, onHeadersReceived } } as unknown as Session,
    origin,
    () => live,
    blocked,
  );
  for (const [url, resourceType, ok] of [
    [origin + "/a", "mainFrame", true],
    [origin, "subFrame", true],
    ["ws://127.0.0.1:5173/", "webSocket", true],
    ["ws://127.0.0.1:5173/", "mainFrame", false],
    ["wss://127.0.0.1:5173/", "webSocket", false],
    ["http://127.0.0.1:5174", "image", false],
    ["https://127.0.0.1:5173", "xhr", false],
    ["http://localhost:5173", "script", false],
    ["file:///", "subFrame", false],
  ]) {
    for (const fn of [onBeforeRequest, onHeadersReceived]) {
      const done = vi.fn();
      fn.mock.calls[0]![0]({ url, resourceType }, done);
      expect(!done.mock.calls[0]![0].cancel).toBe(ok);
    }
  }
  expect(blocked).toHaveBeenCalledOnce();
  live = false;
  for (const fn of [onBeforeRequest, onHeadersReceived]) {
    const done = vi.fn();
    fn.mock.calls[0]![0]({ url: origin, resourceType: "mainFrame" }, done);
    expect(done).toHaveBeenCalledWith({ cancel: true });
  }
  expect(destination("wss://127.0.0.1/", "https://127.0.0.1", true)).toBe(true);
});
test("the server cannot replace the connection policy and its own CSP still applies", () => {
  const headers = restrictHeaders(
    {
      "cOntent-security-Policy": ["script-src 'none'"],
      "CONNECTION-ALLOWLIST": ["*"],
      "Connection-Allowlist-Report-Only": ["*"],
      Link: ["hint"],
      "Alt-Svc": ["other"],
      NEL: ["report"],
      "Reporting-Endpoints": ["x"],
      "Report-To": ["x"],
      "X-DNS-Prefetch-Control": ["on"],
      "Cache-Control": ["public"],
    },
    origin,
  );
  expect(Object.keys(headers)).toHaveLength(4);
  expect(headers["Connection-Allowlist"]).toEqual(["(response-origin)"]);
  expect(headers["Content-Security-Policy"][0]).toBe("script-src 'none'");
  for (const directive of [
    "worker-src 'none'",
    "object-src 'none'",
    "frame-src " + origin,
    "form-action " + origin,
    "connect-src " + origin + " ws://127.0.0.1:5173",
  ])
    expect(headers["Content-Security-Policy"][1]).toContain(directive);
  expect(headers["Cache-Control"]).toEqual(["no-store"]);
  expect(headers["X-DNS-Prefetch-Control"]).toEqual(["off"]);
});
test("navigation, authentication and certificates fail closed", () => {
  const wc = new EventEmitter();
  const report = vi.fn();
  guard(wc as WebContents, (url) => destination(url, origin), report);
  for (const name of ["will-redirect", "will-navigate", "will-frame-navigate"]) {
    const preventDefault = vi.fn();
    wc.emit(name, { preventDefault, url: origin + "/ok", isMainFrame: true });
    expect(preventDefault).not.toHaveBeenCalled();
    wc.emit(name, { preventDefault, url: "other:", isMainFrame: false });
    wc.emit(name, { preventDefault, url: "https://127.0.0.1/", isMainFrame: true });
    expect(preventDefault).toHaveBeenCalledTimes(2);
  }
  expect(report).toHaveBeenCalledTimes(3);
  for (const name of ["certificate-error", "select-client-certificate", "login"]) {
    const preventDefault = vi.fn(),
      cb = vi.fn();
    if (name === "certificate-error") wc.emit(name, { preventDefault }, "", "", {}, cb);
    else wc.emit(name, { preventDefault }, {}, {}, cb);
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(cb.mock.calls).toEqual([name === "certificate-error" ? [false] : []]);
    expect(report).toHaveBeenLastCalledWith(name === "login" ? "login" : "certificate");
  }
});
test("unverified proxy rules or an existing preload prevent use", async () => {
  const p = {
    getPreloadScripts: () => [],
    setProxy: vi.fn(),
    forceReloadProxyConfig: vi.fn(),
    resolveProxy: vi.fn(() => "DIRECT"),
  };
  await expect(pin(p as unknown as Session, origin, 4321)).rejects.toThrow();
  expect(p.forceReloadProxyConfig).toHaveBeenCalledOnce();
  expect(p.setProxy).toHaveBeenCalledWith({
    mode: "fixed_servers",
    proxyRules: "http://127.0.0.1:4321",
    proxyBypassRules: "<-loopback>,http://127.0.0.1:5173,ws://127.0.0.1:5173",
  });
  await expect(
    pin({ ...p, getPreloadScripts: () => [{}] } as unknown as Session, origin, 4321),
  ).rejects.toThrow();
  expect(p.setProxy).toHaveBeenCalledOnce();
});

test("only the guest load warning is filtered, and normal warning delivery resumes immediately", () => {
  const wc = new EventEmitter();
  guard(wc as WebContents, () => true, vi.fn());
  const emit = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
  try {
    const warning = "Failed to load URL: " + origin + "/ with error: ERR_EMPTY_RESPONSE";
    wc.emit("did-fail-provisional-load", {}, -324, "ERR_EMPTY_RESPONSE", origin + "/", true);
    process.emitWarning("unrelated", "electron");
    process.emitWarning(warning, "electron");
    expect(emit).toHaveBeenCalledExactlyOnceWith("unrelated", "electron");
    expect(Reflect.get(process, "emitWarning")).toBe(emit);
    process.emitWarning(warning, "electron");
    expect(emit).toHaveBeenCalledTimes(2);
  } finally {
    emit.mockRestore();
  }
});

test("IPv6 loopback pages keep HTTP and WebSocket requests on their exact origin", async () => {
  const local = "http://[::1]:5173";
  expect(address(local, true)?.origin).toBe(local);
  expect(destination(local + "/page", local)).toBe(true);
  expect(destination("ws://[::1]:5173/", local, true)).toBe(true);
  expect(destination(origin, local)).toBe(false);
  expect(destination(local, origin)).toBe(false);
  expect(destination("http://[::1]:5174/", local)).toBe(false);
  const p = {
    getPreloadScripts: () => [],
    setProxy: vi.fn(),
    forceReloadProxyConfig: vi.fn(),
    resolveProxy: (url: string) =>
      [local, "ws://[::1]:5173"].includes(url) ? "DIRECT" : "PROXY 127.0.0.1:4321",
  };
  await pin(p as unknown as Session, local, 4321);
  expect(p.setProxy).toHaveBeenCalledWith(
    expect.objectContaining({
      proxyBypassRules: "<-loopback>,http://[::1]:5173,ws://[::1]:5173",
    }),
  );
});

test("website redirects, frames, resources and sockets stay on public destinations", () => {
  const onBeforeRequest = vi.fn(),
    onHeadersReceived = vi.fn(),
    blocked = vi.fn();
  requests(
    { webRequest: { onBeforeRequest, onHeadersReceived } } as unknown as Session,
    undefined,
    () => true,
    blocked,
  );
  for (const [url, resourceType, ok] of [
    ["https://example.test/", "mainFrame", true],
    ["https://redirect.test/guide", "mainFrame", true],
    ["https://t.example.com/p?x=100%&y=1", "mainFrame", true],
    ["https://t.example.com/p?x=a\\b", "image", true],
    ["https://a_b.example.com/x.js", "script", true],
    ["https://cdn.test/a.js", "script", true],
    ["https://cdn.test/image?" + "a".repeat(2500), "image", true],
    ["https://media.test/", "subFrame", true],
    ["wss://events.test/", "webSocket", true],
    ["ws://127.0.0.1/", "webSocket", false],
    [origin, "mainFrame", false],
    ["https://private.local/", "image", false],
    ["http://[::ffff:127.0.0.1]/", "xhr", false],
    ["http://169.254.169.254/", "subFrame", false],
    ["http://10.0.0.1/", "script", false],
    ["http://192.168.1.2/", "image", false],
    ["file:///", "image", false],
    ["whaleshark-page://example.test/", "subFrame", false],
  ]) {
    for (const fn of [onBeforeRequest, onHeadersReceived]) {
      const done = vi.fn();
      fn.mock.calls[0]![0]({ url, resourceType }, done);
      expect(!done.mock.calls[0]![0].cancel).toBe(ok);
    }
  }
  expect(blocked).toHaveBeenCalledOnce();
});

test("the website connection uses only checked addresses and refuses a mixed DNS answer", async () => {
  const remote = { address: "93.184.216.34", family: 4 };
  const resolve = vi.fn(async () => [remote]);
  expect(await publicDestination("docs.example.test", resolve)).toBe(remote.address);
  expect(resolve).toHaveBeenCalledOnce();
  for (const address of [
    "127.0.0.1",
    "::1",
    "::ffff:192.168.1.2",
    "fc00::1",
    "fe80::1",
    "100.64.0.1",
    "172.16.0.1",
  ]) {
    expect(await publicDestination(address, resolve)).toBeUndefined();
    expect(
      await publicDestination("docs.example.test", async () => [
        remote,
        { address, family: address.includes(":") ? 6 : 4 },
      ]),
    ).toBeUndefined();
  }
});

test("website partitions send even loopback through the filter and reject direct fallback", async () => {
  let proxy = "";
  const partition = {
    getPreloadScripts: () => [],
    setProxy: vi.fn(({ proxyRules }: { proxyRules: string }) => {
      proxy = proxyRules.replace("socks5://", "SOCKS5 ");
    }),
    forceReloadProxyConfig: vi.fn(),
    resolveProxy: vi.fn(() => proxy),
  };
  const problem = vi.fn();
  const setup = () => websiteNetwork(partition as unknown as Session, () => true, problem);
  const stop = await setup();
  const port = Number(proxy.split(":").at(-1));
  try {
    expect(websitePort(port)).toBe(true);
    expect(proxy).toMatch(/^SOCKS5 127\.0\.0\.1:\d+$/);
    expect(partition.resolveProxy).toHaveBeenCalledWith("http://127.0.0.1/");
    const client = connect(port, "127.0.0.1");
    try {
      const greeting = once(client, "data");
      client.write(Buffer.from([5, 1, 0]));
      expect((await greeting)[0]).toEqual(Buffer.from([5, 0]));
      const closed = once(client, "close");
      client.write(Buffer.from([5, 1, 0, 1, 127, 0, 0, 1, 0, 80]));
      await closed;
      expect(problem).toHaveBeenCalledWith("127.0.0.1", 80, "blocked");
    } finally {
      client.destroy();
    }
  } finally {
    stop();
  }
  expect(websitePort(port)).toBe(false);
  partition.resolveProxy.mockReturnValue("DIRECT");
  await expect(setup()).rejects.toThrow("unavailable");
});

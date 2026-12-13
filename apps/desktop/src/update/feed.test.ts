import { createHash } from "node:crypto";
import { once } from "node:events";
import { request } from "node:http";
import { Agent } from "node:https";
import { createServer, type Socket } from "node:net";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { payload } from "../../../../scripts/release-manifest";
import { testSignature } from "../../../../scripts/test-release-signature";
import { release, releaseFeed, Unsigned } from "./feed";
import { releases, Requests, tags, Unreadable, type Connect } from "./requests";

const version = "1.2.3";
const linux = payload(version)[0].name;
const text = (body: string) =>
  "HTTP/1.1 200 OK\r\nContent-Length: " + Buffer.byteLength(body) + "\r\n\r\n" + body;
const redirect = (url: string, code = 302) =>
  "HTTP/1.1 " + code + " Redirect\r\nLocation: " + url + "\r\n\r\n";
const latest = redirect(tags + version);
const asset = "https://release-assets.githubusercontent.com/delivery?token=123";
const origin = releases + "/download/v" + version + "/";
const hash = (name: string) => createHash("sha256").update(name).digest("hex");
const lines = payload(version).map(({ name }) => hash(name) + "  " + name + "\n");
const sums = lines.join("");
const { keyText, armour } = testSignature(Buffer.from(sums));
const signed = [latest, text(sums), text(armour())];
let server: ReturnType<typeof createServer>;
let transport: Requests;
let replies: (string | ((socket: Socket) => void))[];
let calls: string[];
const connect = vi.fn<Connect>();
let loopback: Connect;
const signal = new AbortController().signal;
const sockets = new Set<Socket>();

beforeEach(async () => {
  replies = [];
  calls = [];
  server = createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.once("close", () => sockets.delete(socket));
    socket.once("data", () => {
      const reply = replies.shift();
      if (typeof reply === "function") reply(socket);
      else socket.end(reply ?? "");
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error();
  loopback = (url, options) => {
    calls.push(url);
    return request({ ...options, agent: false, host: "127.0.0.1", port: address.port });
  };
  connect.mockReset().mockImplementation(loopback);
  transport = new Requests("1.0.0", connect);
});
afterEach(async () => {
  vi.useRealTimers();
  for (const socket of sockets) socket.destroy();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const feed = (key = keyText, platform: "linux" | "windows" = "linux") =>
  releaseFeed("1.0.0", key, platform, transport);

test.each(["linux", "windows"] as const)(
  "pins signed %s files to the discovered tag and uses an isolated TLS agent",
  async (platform) => {
    replies.push(latest, redirect(asset), text(sums), text(armour()), text(linux));
    const api = feed(keyText, platform);
    const offer = await api.check(signal);
    expect(offer).toEqual({
      version,
      digest: hash(payload(version)[platform === "linux" ? 0 : 1].name),
    });
    expect(calls).toEqual([
      releases + "/latest",
      origin + "SHA256SUMS",
      asset,
      origin + "SHA256SUMS.sig",
    ]);
    const receive = vi.fn(async () => {});
    if (platform === "linux") {
      await api.image(offer!, signal, receive);
      expect(calls.at(-1)).toBe(origin + linux);
      expect(receive).toHaveBeenCalledExactlyOnceWith(
        Buffer.from(linux),
        linux.length,
        linux.length,
      );
    } else expect(() => api.image(offer!, signal, receive)).toThrow();
    expect(new Set(connect.mock.calls.map(([, options]) => options.agent)).size).toBe(calls.length);
    for (const { value } of connect.mock.results) expect(value.maxHeadersCount).toBe(0);
    for (const [, options] of connect.mock.calls) {
      expect(options.agent).toMatchObject({ maxCachedSessions: 0 });
      expect(options.agent).toBeInstanceOf(Agent);
      expect((options.agent as Agent).options).toMatchObject({
        keepAlive: false,
        rejectUnauthorized: true,
      });
      expect((options.agent as Agent).options.proxyEnv).toBeUndefined();
      expect(options).toMatchObject({
        method: "GET",
        maxHeaderSize: 16384,
        rejectUnauthorized: true,
      });
      expect(options.headers).toEqual({ "User-Agent": "Whaleshark/1.0.0", Connection: "close" });
      expect(options.auth).toBeUndefined();
    }
  },
);

test("versions, discovery boundaries and exact redirect locations", async () => {
  for (const v of ["0.0.1", "999.999.999", "0.999.0"]) expect(release(v)).toBe(true);
  for (const v of [
    "0.0.0",
    "01.1.1",
    "1.01.0",
    "1.1.00",
    "1.0.0+dev",
    "2.3.0-rc",
    "1.1000.0",
    "1.2.1000",
    "1000.1.0",
    "v1.2.3",
    "2.0.0\n",
  ])
    expect(release(v)).toBe(false);
  for (const v of ["1.0.0", "0.999.999"]) {
    replies.push(redirect(tags + v));
    expect(await feed().check(signal)).toBeUndefined();
  }
  for (const reply of [
    text("no redirect"),
    redirect(tags + version, 304),
    redirect(tags + version + "\r\nLocation: " + tags + version),
    ...[
      "",
      "2.0.0?",
      "2.0.0#",
      "2.0.0+dev",
      "2.0.0-rc",
      "2.0.%30",
      "2.0.00",
      "v2.0.0",
      "0.0.0",
      "1".repeat(257),
    ].map((v) => redirect(tags + v)),
    ...[
      "http://github.com",
      "https://user@github.com",
      "https://github.com.evil",
      "https://github.com:443",
    ].map((host) => redirect(tags.replace("https://github.com", host) + version)),
    redirect(tags.replace("wilsonwan", "other") + version),
  ]) {
    replies.push(reply);
    await expect(feed().check(signal)).rejects.toThrow();
  }
  expect(new Set(calls)).toEqual(new Set([releases + "/latest"]));
});

test("even authentic signatures cannot authorise a malformed or different file set", async () => {
  const malformed = [
    ...lines.flatMap((line) => [
      sums.replace(line, ""),
      sums.replace(line, line.replace("  ", "  x")),
      sums.replace(line, line + line),
    ]),
    sums + lines[0],
    lines.toReversed().join(""),
    sums.trimEnd(),
    sums + "\n",
    sums.replaceAll("\n", "\r\n"),
    "\ufeff" + sums,
    sums.replace("  ", " "),
    sums.replace("  ", "   "),
    sums.replace("  ", "  ../"),
    sums.replace(linux, linux.toLowerCase()),
    sums.replace(version, "1.2.4"),
    sums.replaceAll(version, "1.2.4"),
    sums.replace("android-" + version, "android-2.0.0"),
    sums.replace(/[a-f]/, "A"),
    sums.replace(/./, ""),
  ];
  for (const body of malformed) {
    const signature = testSignature(Buffer.from(body));
    replies.push(latest, text(body), text(signature.armour()));
    await expect(feed(signature.keyText).check(signal)).rejects.toThrow();
  }
  expect(calls).toHaveLength(malformed.length * 3);
});

test("unavailable, substituted or damaged signatures and oversized metadata withdraw the offer", async () => {
  for (const [body, sig, key] of [
    ["malformed", text(armour()), keyText],
    [sums, text(armour()), ""],
    [sums, text(armour()), testSignature(Buffer.from(sums)).keyText],
    [sums, text("bad"), keyText],
    [sums, "HTTP/1.1 404 Missing\r\n\r\n", keyText],
  ]) {
    replies.push(latest, text(body), sig);
    await expect(feed(key).check(signal)).rejects.toBeInstanceOf(Unsigned);
  }
  for (const prefix of [[latest], [latest, text(sums)]]) {
    replies.push(...prefix, text("x".repeat(4097)));
    await expect(feed().check(signal)).rejects.toThrow();
  }
  expect(calls.every((url) => !url.endsWith(linux))).toBe(true);
});

test("only five distinct asset hops are allowed, never to an unapproved destination", async () => {
  const run = () => transport.file(origin + linux, signal, 4, async () => {});
  const hops = [301, 302, 303, 307, 308].map((code, i) => redirect(asset + i, code));
  replies.push(...hops, text("good"));
  await run();
  replies.push(...hops, redirect(asset + 6));
  await expect(run()).rejects.toThrow();
  expect(calls).not.toContain(asset + 6);
  replies.push(redirect(asset), redirect(asset));
  await expect(run()).rejects.toThrow();
  for (const url of [
    asset.replace("https", "http"),
    asset.replace("https://", "https://user@"),
    asset.replace(".com/", ".com.evil/"),
    asset.replace(".com/", ".com:8888/"),
    "//example.org",
    asset + "#",
    asset + "\\x",
    asset + " x",
    asset + "\r\nLocation: " + asset,
    asset + "x".repeat(8193 - asset.length),
  ]) {
    for (let step = 1; step <= 3; step++) {
      const before = calls.length;
      replies.push(...signed.slice(0, step), redirect(url));
      await expect(
        (async () => {
          const api = feed();
          const offer = await api.check(signal);
          await api.image(offer!, signal, async () => {});
        })(),
      ).rejects.toThrow();
      expect(calls).toHaveLength(before + step + 1);
    }
  }
  replies.push(redirect(asset.padEnd(8192, "a")), text("good"));
  await run();
});

test("checks framing and counts chunked bytes even without a stated length", async () => {
  const run = () => transport.file(origin + linux, signal, 4, async () => {});
  const chunked = "Transfer-Encoding: chunked\r\n\r\n";
  for (const headers of [
    "Content-Length: 0\r\n\r\n",
    "Content-Length: 3\r\n\r\nab",
    "Content-Length: 2\r\n\r\nabc",
    "Connection: close\r\nContent-Length: 2\r\n\r\nabc",
    "Content-Length: 5\r\n\r\n12345",
    "Content-Length: x\r\n\r\na",
    "Content-Length: 1\r\nContent-Length: 1\r\n\r\na",
    "Content-Length: 1\r\n" + chunked + "1\r\na\r\n0\r\n\r\n",
    "Content-Range: bytes 1-2/3\r\n\r\na",
    "Content-Encoding: gzip\r\n\r\na",
    "X-Large: " + "a".repeat(16385) + "\r\n\r\na",
    "\r\n12345",
    chunked + "4\r\na",
    chunked + "3\r\nabc\r\n2\r\nde\r\n0\r\n\r\n",
  ]) {
    replies.push("HTTP/1.1 200 OK\r\n" + headers);
    await expect(run(), headers.slice(0, 40)).rejects.toThrow();
  }
  replies.push("HTTP/1.1 206 Partial\r\n\r\na");
  await expect(run()).rejects.toThrow();
  replies.push("HTTP/1.1 200 OK\r\n" + chunked + "4\r\n1234\r\n0\r\n\r\n");
  await run();
});

function event() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("a two minute deadline covers discovery and all metadata hops", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  for (const target of [tags + version, asset + "1", asset + "2", asset + "3", asset + "4"]) {
    replies.push((socket) => {
      vi.advanceTimersByTime(24000);
      socket.end(redirect(target));
    });
  }
  await expect(feed().check(signal)).rejects.toThrow();
  expect(calls).toHaveLength(5);
});

test("first data, progress and payload deadlines close the transport", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  for (const ms of [30000, 60000, 1800000]) {
    let socket!: Socket;
    let sent = event();
    replies.push((s) => {
      socket = s;
      if (ms === 30000) sent.resolve();
      else s.write("HTTP/1.1 200 OK\r\n\r\nx");
    });
    const result = feed().image({ version, digest: hash(linux) }, signal, async () =>
      sent.resolve(),
    );
    const failure = expect(result).rejects.toThrow();
    await sent.promise;
    const end = once(socket, "close");
    for (let i = 0; i < ms - 30000; i += 30000) {
      await vi.advanceTimersByTimeAsync(30000);
      if (ms > 60000) {
        sent = event();
        socket.write("x");
        await sent.promise;
      }
    }
    await vi.advanceTimersByTimeAsync(29999);
    expect(socket.destroyed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await failure;
    await end;
  }
});

test("cancellation closes an in-flight response before another hop", async () => {
  const abort = new AbortController();
  const disconnected = event();
  replies.push((socket) => {
    socket.once("close", disconnected.resolve);
    socket.write("HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\na");
  });
  const receive = vi.fn(async () => abort.abort());
  await expect(transport.file(origin + linux, abort.signal, 4, receive)).rejects.toThrow();
  await disconnected.promise;
  expect(receive).toHaveBeenCalledOnce();
  expect(calls).toEqual([origin + linux]);
});

test("an asset redirect cycle stops before requesting a repeated URL", async () => {
  replies.push(redirect(asset), redirect(asset + "2"), redirect(asset), text("ok"));
  await expect(transport.file(origin + linux, signal, 4, async () => {})).rejects.toBeInstanceOf(
    Unreadable,
  );
  expect(calls).toEqual([origin + linux, asset, asset + "2"]);
});

test.each([
  ["content-encoding", "identity"],
  ["transfer-encoding", "chunked"],
])("duplicate %s fields are refused before the first byte", async (header, value) => {
  const receive = vi.fn(async () => {});
  connect.mockImplementationOnce((url, options) => {
    const req = loopback(url, options);
    req.on("response", (response) => {
      response.headersDistinct[header] = [value, value];
    });
    return req;
  });
  replies.push("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\nok");
  await expect(transport.file(origin + linux, signal, 4, receive)).rejects.toBeInstanceOf(
    Unreadable,
  );
  expect(receive).not.toHaveBeenCalled();
});

test("the header count cannot hide a field inside the byte limit", async () => {
  replies.push(
    "HTTP/1.1 200 OK\r\n" + "X: a\r\n".repeat(2001) + "Content-Range: bytes 1-2/3\r\n\r\nok",
  );
  await expect(transport.file(origin + linux, signal, 4, async () => {})).rejects.toBeInstanceOf(
    Unreadable,
  );
});

import { createHash, generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { request } from "node:http";
import { Agent } from "node:https";
import { createServer, type Socket } from "node:net";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { payload } from "../../../../scripts/release-manifest";
import { testSignature } from "../../../../scripts/test-release-signature";
import { release, releaseFeed, Unsigned } from "./feed";
import { nightlyPointer, releases, Requests, tags, Unreadable, type Connect } from "./requests";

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
const entry = (name: string) => hash(name) + "  " + name + "\n";
const lines = payload(version).map(({ name }) => entry(name));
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
    const name = payload(version).find((file) => file.group === platform)!.name;
    replies.push(latest, redirect(asset), text(sums), text(armour()), text(name));
    const api = feed(keyText, platform);
    const offer = await api.check(signal);
    expect(offer).toEqual({
      version,
      digest: hash(name),
      ...(platform === "windows" && { serverDigest: hash("server-release.json") }),
    });
    expect(calls).toEqual([
      releases + "/latest",
      origin + "SHA256SUMS",
      asset,
      origin + "SHA256SUMS.sig",
    ]);
    const receive = vi.fn(async () => {});
    await api.image(offer!, signal, receive);
    expect(calls.at(-1)).toBe(origin + name);
    expect(receive).toHaveBeenCalledExactlyOnceWith(Buffer.from(name), name.length, name.length);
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

function serve(body: string) {
  const signature = testSignature(Buffer.from(body));
  replies.push(latest, text(body), text(signature.armour()));
  return signature.keyText;
}

describe.each(["linux", "windows"] as const)("a signed list on %s", (platform) => {
  const needed = payload(version)
    .filter(({ group }) => group === platform || (platform === "windows" && group === "list"))
    .map(({ name }) => name);
  const mac = entry("Whaleshark-" + version + "-arm64.dmg");
  const spaces = " ".repeat(2);

  test.each([
    ["an extra file first", mac + sums],
    ["an extra file in the middle", lines.toSpliced(3, 0, mac).join("")],
    ["an extra file last", sums + mac],
    ["another order", lines.toReversed().join("")],
    ["only the needed files", needed.map(entry).join("")],
    ...payload(version)
      .filter(({ name }) => !needed.includes(name))
      .map(({ name }) => ["no " + name, sums.replace(entry(name), "")]),
  ])("with %s is accepted", async (_, body) => {
    const key = serve(body);
    expect(await feed(key, platform).check(signal)).toEqual({
      version,
      digest: hash(needed[0]),
      ...(platform === "windows" && { serverDigest: hash(needed[1]) }),
    });
  });

  test.each([
    ...needed.map((name) => ["no " + name, sums.replace(entry(name), "")]),
    ...needed.map((name) => [name + " twice", sums + entry(name)]),
    ["an unknown file twice", mac + sums + mac],
    ["no files", "\n"],
    ["no final newline", sums.trimEnd()],
    ["a blank line last", sums + "\n"],
    ["a blank line in the middle", lines.toSpliced(3, 0, "\n").join("")],
    ["carriage returns", sums.replaceAll("\n", "\r\n")],
    ["a byte order mark", "\ufeff" + sums],
    ["an unknown file after one space", sums + mac.replace(spaces, " ")],
    ["an unknown file after three spaces", sums + mac.replace(spaces, spaces + " ")],
    ["an unknown file with an uppercase digest", sums + "A" + mac.slice(1)],
    ["an unknown file with a short digest", sums + mac.slice(1)],
    ...[
      "",
      "folder/file",
      "../file",
      "folder\\file",
      ".file",
      "-file",
      "two words",
      "file+1",
      "caf\u00e9",
      "a".repeat(129),
    ].map((name) => ["the name " + JSON.stringify(name), sums + entry(name)]),
    ["the files of another version", sums.replaceAll(version, "1.2.4")],
    ["the files of an older version", sums.replaceAll(version, "1.2.2")],
    ["a needed name in lowercase", sums.replace(needed[0], needed[0].toLowerCase())],
  ])("with %s is refused as unreadable", async (_, body) => {
    const key = serve(body);
    await expect(feed(key, platform).check(signal)).rejects.toBeInstanceOf(Unreadable);
    expect(calls).toHaveLength(3);
  });

  test("over the size limit is refused before its signature is read", async () => {
    const extra = Array.from({ length: 30 }, (_, index) => entry("a".repeat(99) + index));
    const key = serve(sums + extra.join(""));
    await expect(feed(key, platform).check(signal)).rejects.toThrow();
    expect(calls).toHaveLength(2);
  });

  test("is refused as unsigned when a file is added after signing", async () => {
    replies.push(latest, text(sums + mac), text(armour()));
    await expect(feed(keyText, platform).check(signal)).rejects.toBeInstanceOf(Unsigned);
  });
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
  replies.push(redirect(asset), redirect(asset), text("good"));
  await expect(run()).rejects.toBeInstanceOf(Unreadable);
  expect(calls.filter((url) => url === asset)).toHaveLength(1);
  expect(replies.pop()).toEqual(text("good"));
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
    "Content-Encoding: identity\r\n".repeat(2) + "Content-Length: 4\r\n\r\ngood",
    "Transfer-Encoding: chunked\r\n" + chunked + "4\r\ngood\r\n0\r\n\r\n",
    "X: a\r\n".repeat(2001) + "Content-Range: bytes 1-2/3\r\n\r\nok",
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

describe("a nightly build", () => {
  const running = "0.0.1-nightly.20261221.1";
  const offered = "0.0.1-nightly.20261222.1";
  const nightlyOrigin = releases + "/download/v" + offered + "/";
  const nightlySums = payload(offered)
    .map(({ name }) => entry(name))
    .join("");
  const nightlyKey = generateKeyPairSync("ed25519");
  const releaseKey = generateKeyPairSync("ed25519");
  const nightlySigned = testSignature(Buffer.from(nightlySums), "nightly", nightlyKey);
  const pointer = (body: unknown) => [redirect(asset), text(JSON.stringify(body))];
  const nightly = (platform: "linux" | "windows" = "linux", key = nightlySigned.keyText) =>
    releaseFeed(running, key, platform, new Requests(running, connect));
  const offer = (platform: "linux" | "windows") => ({
    version: offered,
    digest: hash(payload(offered).find(({ group }) => group === platform)!.name),
    ...(platform === "windows" && { serverDigest: hash("server-release.json") }),
  });

  test.each(["linux", "windows"] as const)(
    "on %s reads the pointer, checks the nightly key and downloads from the nightly's tag",
    async (platform) => {
      const name = payload(offered).find(({ group }) => group === platform)!.name;
      replies.push(
        ...pointer({ version: offered, published: "2026-12-22T03:00:00Z" }),
        text(nightlySums),
        text(nightlySigned.armour()),
        text(name),
      );
      const api = nightly(platform);
      const found = await api.check(signal);
      expect(found).toEqual(offer(platform));
      expect(calls).toEqual([
        nightlyPointer,
        asset,
        nightlyOrigin + "SHA256SUMS",
        nightlyOrigin + "SHA256SUMS.sig",
      ]);
      expect(nightlyPointer).toBe(
        "https://github.com/wilsonwan/whaleshark/releases/download/nightly-feed/nightly.json",
      );
      const receive = vi.fn(async () => {});
      await api.image(found!, signal, receive);
      expect(calls.at(-1)).toBe(nightlyOrigin + name);
      expect(receive).toHaveBeenCalledExactlyOnceWith(Buffer.from(name), name.length, name.length);
      expect(connect.mock.calls[0]![1].headers).toEqual({
        "User-Agent": "Whaleshark/" + running,
        Connection: "close",
      });
    },
  );

  test.each([
    ["a missing pointer", ["HTTP/1.1 404 Missing\r\nContent-Length: 0\r\n\r\n"]],
    ["a pointer missing behind its redirect", [redirect(asset), "HTTP/1.1 404 Missing\r\n\r\n"]],
    ["the running nightly", pointer({ version: running })],
    ["an older nightly", pointer({ version: "0.0.1-nightly.20261220.9" })],
    ["an older base", pointer({ version: "0.0.0-nightly.20261230.1" })],
    ["a stable release", pointer({ version: "0.0.2" })],
    ["a tag name", pointer({ version: "v" + offered })],
    ["a release candidate", pointer({ version: "0.0.2-rc.1" })],
    ["an impossible date", pointer({ version: "0.0.1-nightly.20261232.1" })],
    ["a counter past 99", pointer({ version: "0.0.1-nightly.20261222.100" })],
    ["a number", pointer({ version: 1 })],
    ["no version", pointer({ tag: offered })],
    ["a list", pointer([offered])],
    ["a bare string", pointer(offered)],
    ["text", [redirect(asset), text("version=" + offered)]],
    [
      "invalid UTF-8",
      [
        redirect(asset),
        (socket: Socket) =>
          socket.end(Buffer.from("HTTP/1.1 200 OK\r\nContent-Length: 1\r\n\r\n\xff", "latin1")),
      ],
    ],
  ])("treats %s as no update", async (_, answer) => {
    replies.push(...answer);
    expect(await nightly().check(signal)).toBeUndefined();
    expect(calls.every((url) => !url.startsWith(releases + "/download/v"))).toBe(true);
  });

  test("never reads the latest stable release", async () => {
    replies.push(...pointer({ version: offered }), text(nightlySums), text(nightlySigned.armour()));
    await nightly().check(signal);
    expect(calls).not.toContain(releases + "/latest");
  });

  test.each([
    [
      "an oversized pointer",
      [redirect(asset), text(JSON.stringify({ version: offered }).padEnd(4097))],
    ],
    ["a pointer redirected elsewhere", [redirect("https://example.com/nightly.json")]],
    ["a lost connection", [(socket: Socket) => socket.destroy()]],
  ])("fails the check for %s", async (_, answer) => {
    replies.push(...answer);
    await expect(nightly().check(signal)).rejects.toThrow();
    expect(calls.every((url) => !url.startsWith(releases + "/download/v"))).toBe(true);
  });

  test.each([
    ["the release key", testSignature(Buffer.from(nightlySums), "stable", releaseKey).armour()],
    [
      "the nightly key under the release namespace",
      testSignature(Buffer.from(nightlySums), "stable", nightlyKey).armour(),
    ],
    ["another nightly key", testSignature(Buffer.from(nightlySums), "nightly").armour()],
  ])("refuses a nightly signed by %s", async (_, armour) => {
    replies.push(...pointer({ version: offered }), text(nightlySums), text(armour));
    await expect(nightly().check(signal)).rejects.toBeInstanceOf(Unsigned);
  });

  test("refuses to trust the release key it does not carry", async () => {
    const stable = testSignature(Buffer.from(nightlySums), "stable", releaseKey);
    replies.push(...pointer({ version: offered }), text(nightlySums), text(stable.armour()));
    await expect(nightly("linux", stable.keyText).check(signal)).rejects.toBeInstanceOf(Unsigned);
  });

  test("does not download a stable release or an older nightly", async () => {
    for (const version of ["0.0.2", "0.0.1-nightly.20261220.1", running])
      expect(() =>
        nightly().image({ version, digest: hash(linux) }, signal, async () => {}),
      ).toThrow(Unreadable);
    expect(calls).toEqual([]);
  });

  test("a two minute deadline covers the pointer and all metadata hops", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    for (const target of [asset + "1", asset + "2", asset + "3", asset + "4", asset + "5"]) {
      replies.push((socket) => {
        vi.advanceTimersByTime(24000);
        socket.end(redirect(target));
      });
    }
    await expect(nightly().check(signal)).rejects.toThrow();
    expect(calls).toHaveLength(5);
  });

  describe("offered to a stable build", () => {
    const stableSums = sums;
    test.each([
      ["the nightly key", testSignature(Buffer.from(stableSums), "nightly", nightlyKey).armour()],
      [
        "the nightly key under the release namespace",
        testSignature(Buffer.from(stableSums), "stable", nightlyKey).armour(),
      ],
    ])("a stable-looking release signed by %s is refused", async (_, armour) => {
      const trusted = testSignature(Buffer.from(stableSums), "stable", releaseKey).keyText;
      replies.push(latest, text(stableSums), text(armour));
      await expect(feed(trusted).check(signal)).rejects.toBeInstanceOf(Unsigned);
      expect(calls).not.toContain(nightlyPointer);
    });

    test("a latest release that is a nightly is refused", async () => {
      replies.push(redirect(tags + offered));
      await expect(feed().check(signal)).rejects.toBeInstanceOf(Unreadable);
      expect(calls).toEqual([releases + "/latest"]);
    });

    test("a nightly offer is not downloaded", async () => {
      expect(() =>
        feed().image({ version: offered, digest: hash(linux) }, signal, async () => {}),
      ).toThrow(Unreadable);
      expect(calls).toEqual([]);
    });
  });
});

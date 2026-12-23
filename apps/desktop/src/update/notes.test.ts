import { once } from "node:events";
import { request } from "node:http";
import { createServer, type Socket } from "node:net";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { downloads } from "../../../../scripts/release-manifest";
import { notesLimit, releaseByTag, releaseNotes } from "./notes";
import { releases, Requests, type Connect } from "./requests";

const version = "1.2.3";
const ok = (body: string | Buffer, headers = "") =>
  Buffer.concat([
    Buffer.from(`HTTP/1.1 200 OK\r\n${headers}Content-Length: ${Buffer.byteLength(body)}\r\n\r\n`),
    Buffer.from(body),
  ]);
const status = (code: number, headers = "") =>
  `HTTP/1.1 ${code} Status\r\n${headers}Content-Length: 2\r\n\r\n{}`;
const published = (change: object = {}) =>
  JSON.stringify({ tag_name: "v" + version, draft: false, body: "## Notes", ...change });

let server: ReturnType<typeof createServer>;
let replies: (string | Buffer | ((socket: Socket) => void))[];
const connect = vi.fn<Connect>();
const sockets = new Set<Socket>();
const reader = (running = version, packaged = true) =>
  releaseNotes(running, packaged, new Requests(running, connect));

beforeEach(async () => {
  replies = [];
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
  connect
    .mockReset()
    .mockImplementation((_url, options) =>
      request({ ...options, agent: false, host: "127.0.0.1", port: address.port }),
    );
});
afterEach(async () => {
  vi.useRealTimers();
  for (const socket of sockets) socket.destroy();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test("the downloads are left out, and notes without them stay whole", async () => {
  const notes = "An automatic build.\n\n- A change";
  for (const body of [downloads(version) + notes, notes]) {
    replies.push(ok(published({ body })));
    expect(await reader()()).toEqual({ notes });
  }
});

test("it asks GitHub once for the running version, without signing in, and gives the notes as they are", async () => {
  const hostile = "<script>alert(1)</script> ![x](https://example.com/a.png)\u202e";
  replies.push(ok(published({ body: hostile })), ok(published({ body: null })));
  const read = reader();
  expect(await Promise.all([read(), read()])).toEqual([{ notes: hostile }, { notes: hostile }]);
  expect(connect).toHaveBeenCalledOnce();
  const [url, options] = connect.mock.lastCall!;
  expect(url).toBe("https://api.github.com/repos/wilsonwan/whaleshark/releases/tags/v1.2.3");
  expect(options.headers).toEqual({ "User-Agent": "Whaleshark/1.2.3", Connection: "close" });
  expect(options.auth).toBeUndefined();
  expect(await read()).toEqual({ notes: "" });
  expect(connect).toHaveBeenCalledTimes(2);
});

test("a build that was never released asks nothing", async () => {
  expect(await reader("1.2.3+abc")()).toEqual({ failure: "development" });
  expect(await reader("0.0.0")()).toEqual({ failure: "development" });
  expect(await reader(version, false)()).toEqual({ failure: "development" });
  expect(connect).not.toHaveBeenCalled();
});

test("a version without a release, a lost connection and a refusal are told apart", async () => {
  replies.push(status(404), (socket) => socket.destroy(), status(403), status(500));
  const read = reader();
  expect(await read()).toEqual({ failure: "missing" });
  expect(await read()).toEqual({ failure: "offline" });
  expect(await read()).toEqual({ failure: "unreadable" });
  expect(await read()).toEqual({ failure: "unreadable" });
});

test("no redirect is followed, not even to GitHub", async () => {
  for (const target of [
    "https://example.com/",
    releaseByTag + "1.2.4",
    releases + "/tag/v" + version,
    "https://release-assets.githubusercontent.com/notes",
  ]) {
    connect.mockClear();
    replies.push(status(302, `Location: ${target}\r\n`));
    expect(await reader()()).toEqual({ failure: "unreadable" });
    expect(connect).toHaveBeenCalledOnce();
  }
});

test.each([
  ["another tag", published({ tag_name: "v1.2.4" })],
  ["a draft", published({ draft: true })],
  ["notes that are not text", published({ body: { html: "x" } })],
  ["a list", "[]"],
  ["no JSON", "<html>"],
  ["broken UTF-8", Buffer.from([0x22, 0xff, 0x22])],
  ["too much", published({ body: "x".repeat(notesLimit) })],
])("a reply with %s is refused", async (_name, body) => {
  replies.push(ok(body));
  expect(await reader()()).toEqual({ failure: "unreadable" });
});

test("a compressed reply, and one that grows past the limit without a length, are refused", async () => {
  replies.push(ok(published(), "Content-Encoding: gzip\r\n"), (socket) => {
    socket.write("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n");
    socket.end("x".repeat(notesLimit + 1));
  });
  expect(await reader()()).toEqual({ failure: "unreadable" });
  expect(await reader()()).toEqual({ failure: "unreadable" });
});

test("a reply that trickles in ends after 30 seconds", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const arrived = new Promise<Socket>((resolve) => {
    replies.push((socket) => {
      socket.write("HTTP/1.1 200 OK\r\n\r\n{");
      resolve(socket);
    });
  });
  const result = reader()();
  const socket = await arrived;
  const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
  await vi.advanceTimersByTimeAsync(30000);
  expect(await result).toEqual({ failure: "offline" });
  await closed;
});

test("a nightly build reads the notes of its own pre-release, and a removed one is missing", async () => {
  const nightly = "0.0.1-nightly.20261222.1";
  const answer = {
    tag_name: "v" + nightly,
    draft: false,
    prerelease: true,
    body: "Built from main",
  };
  replies.push(
    ok(JSON.stringify(answer)),
    ok(JSON.stringify({ ...answer, body: "" })),
    status(404),
  );
  const read = reader(nightly);
  expect(await read()).toEqual({ notes: "Built from main" });
  expect(connect.mock.lastCall![0]).toBe(releaseByTag + nightly);
  expect(await read()).toEqual({ notes: "" });
  expect(await read()).toEqual({ failure: "missing" });
  expect(await reader("0.0.1-nightly.20261232.1")()).toEqual({ failure: "development" });
  expect(connect).toHaveBeenCalledTimes(3);
});

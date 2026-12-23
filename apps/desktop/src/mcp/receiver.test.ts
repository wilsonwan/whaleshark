import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { request } from "node:http";
import { connect, type Socket } from "node:net";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { listen } from "./receiver";

let controller: AbortController;
let state: string;
let host: string;
let port: number;
let path: string;
let code: string;
let receiver: Awaited<ReturnType<typeof listen>>;
const issuer = "https://issuer.example";
const message = "You can close this tab and return to Whaleshark.";
const clients = new Set<Socket>();

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  controller = new AbortController();
  receiver = await listen(controller.signal);
  const url = new URL(receiver.redirect);
  host = url.host;
  port = Number(url.port);
  path = url.pathname;
  state = randomBytes(32).toString("base64url");
  code = randomBytes(12).toString("hex");
});

afterEach(() => {
  controller.abort();
  for (const socket of clients) socket.destroy();
  clients.clear();
  vi.useRealTimers();
});

function client() {
  const socket = connect(port, "127.0.0.1");
  socket.on("error", () => {});
  clients.add(socket);
  socket.on("close", () => clients.delete(socket));
  return socket;
}

function closedSocket(socket: Socket) {
  return new Promise<void>((resolve) => socket.once("close", () => resolve()));
}

function raw(input: string) {
  return new Promise<string>((resolve, reject) => {
    const socket = client();
    let response = "";
    socket.on("data", (data: Buffer) => {
      response += data.toString();
    });
    socket.on("error", reject);
    socket.on("end", () => resolve(response));
    socket.write(input);
  });
}

function get(query: string) {
  return new Promise<{
    status: number | undefined;
    body: string;
    headers: Record<string, unknown>;
  }>((resolve, reject) => {
    const req = request(receiver.redirect + "?" + query, { agent: false }, (res) => {
      let body = "";
      res.on("data", (data: Buffer) => {
        body += data.toString();
      });
      res.on("error", reject);
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

test("only one well-formed return consumes the receiver", async () => {
  expect(receiver.redirect).toMatch(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/mcp\/callback$/);
  const valid = new URLSearchParams({ state, code, iss: issuer }).toString();
  expect(await get(valid)).toMatchObject({ status: 404, body: "" });
  const returned = receiver.wait(state, issuer, false);
  for (const query of [
    "",
    "code=x",
    "state=" + state,
    "state=wrong&code=x",
    valid + "&state=" + state,
    valid + "&%63ode=x",
    valid + "&error=refused",
    valid + "&iss=x",
    valid + "&new=x&new=y",
    valid + "&other=%",
    valid + "&other=%ff",
    valid + "#frag",
    "state=" + state + "&iss=wrong&code=x",
    ...[
      "code=",
      "code=%00",
      "code=%C0%AF",
      "code=" + "x".repeat(4097),
      "error=",
      "error=%7F",
      "error=%C3%A9",
      "error=a&error=b",
      "error=" + "x".repeat(101),
    ].map((field) => "state=" + state + "&" + field),
  ]) {
    const response = await raw(
      "GET " + path + "?" + query + " HTTP/1.1\r\nHost: " + host + "\r\n\r\n",
    );
    expect(response.startsWith("HTTP/1.1 404 ") && response.endsWith("\r\n\r\n")).toBe(true);
  }
  const good = "GET " + path + "?" + valid + " HTTP/1.1\r\nHost: " + host;
  for (const input of [
    good.replace("GET", "POST"),
    good.replace("GET", "HEAD"),
    good.replace(path, "/"),
    good.replace(path, "/x/.." + path),
    good.replace(host, "localhost:" + port),
    good.replace(host, "127.0.0.1"),
    good.replace(host, "127.0.0.1:0"),
    good.split("\r\n")[0]!,
    good + "\r\nhOSt: " + host,
    good + "\r\nBad header",
    good + "\r\nContent-Length: 1",
    good + "\r\nContent-Length: 0\r\nContent-Length: 0",
    good + "\r\nTransfer-Encoding: chunked",
    good + "\r\nExpect: 100-continue",
    good + "\r\n\r\nbody",
  ])
    expect((await raw(input + "\r\n\r\n")).startsWith("HTTP/1.1 404 ")).toBe(true);
  const result = await get(valid);
  expect(result).toEqual({
    status: 200,
    body: message,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "content-length": String(message.length),
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      connection: "close",
    },
  });
  const value = await returned;
  expect(value?.code === code && value.state === state).toBe(true);
  await expect(get(valid)).rejects.toMatchObject({ code: "ECONNREFUSED" });
});

test.each([1, 4096])("allows a %i-byte code with exactly 8 KiB on the wire", async (size) => {
  const returned = receiver.wait(state, issuer, false);
  const prefix =
    "GET " +
    path +
    "?state=" +
    state +
    "&code=" +
    "a".repeat(size) +
    " HTTP/1.1\r\nHost: " +
    host +
    "\r\nContent-Length: 0\r\nX-Pad: ";
  const input = (bytes: number) => prefix.padEnd(bytes - 4, " ") + "\r\n\r\n";
  expect((await raw(input(8193))).startsWith("HTTP/1.1 404 ")).toBe(true);
  expect((await raw(input(8192))).endsWith(message)).toBe(true);
  expect((await returned)?.code?.length).toBe(size);
});

test.each([1, 100])(
  "discards the provider's %i-character error and its description",
  async (size) => {
    const returned = receiver.wait(state, issuer, false);
    expect(
      await get(
        new URLSearchParams({ state, error: "~".repeat(size), error_description: code }).toString(),
      ),
    ).toMatchObject({ status: 200, body: message });
    const value = await returned;
    expect(Object.keys(value!)).toEqual(["state"]);
  },
);

test("simultaneous valid responses get one success", async () => {
  const returned = receiver.wait(state, issuer, false);
  const query = "state=" + state + "&code=" + code;
  const responses = await Promise.all([get(query).catch(() => null), get(query).catch(() => null)]);
  expect(responses.filter((r) => r?.status === 200)).toHaveLength(1);
  expect((await returned)?.code === code).toBe(true);
});

test("four stalled sockets expire ten seconds after accept even when still writing", async () => {
  const returned = receiver.wait(state, issuer, false);
  const stalled: Socket[] = [];
  for (let i = 0; i < 4; i++) {
    const socket = client();
    await once(socket, "connect");
    socket.write("GET ");
    stalled.push(socket);
  }
  const extra = client();
  await closedSocket(extra);
  vi.advanceTimersByTime(9999);
  for (const socket of stalled) {
    expect(socket.destroyed).toBe(false);
    socket.write("/");
  }
  const closed = Promise.all(stalled.map(closedSocket));
  vi.advanceTimersByTime(1);
  await closed;
  expect((await get("state=" + state + "&code=x")).status).toBe(200);
  await returned;
});

test("cancellation releases an incomplete request and the pending wait", async () => {
  const returned = receiver.wait(state, issuer, false);
  const socket = client();
  await once(socket, "connect");
  const closed = closedSocket(socket);
  controller.abort();
  await closed;
  expect(await returned).toBeUndefined();
  await expect(get("")).rejects.toMatchObject({ code: "ECONNREFUSED" });
});

test.each([
  ["code", true],
  ["code", false],
  ["error", true],
  ["error", false],
])("an answer with %s and no issuer, expected: %s", async (kind, expected) => {
  const returned = receiver.wait(state, issuer, expected);
  const query = "state=" + state + "&" + kind + "=" + code;
  expect((await get(query + "&iss=wrong")).status).toBe(404);
  expect((await get("state=wrong&" + kind + "=" + code)).status).toBe(404);
  expect((await get(query)).status).toBe(200);
  expect(await returned).toEqual({
    state,
    ...(expected ? { issuerMissing: true } : kind === "code" && { code }),
  });
});

test("an expected issuer that is there is taken", async () => {
  const returned = receiver.wait(state, issuer, true);
  expect((await get(String(new URLSearchParams({ state, code, iss: issuer })))).status).toBe(200);
  expect(await returned).toEqual({ state, code });
});

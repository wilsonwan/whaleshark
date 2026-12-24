import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import type { IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { startProvider } from "../dictation/test-cloud.ts";
import { TestClock } from "../test-sessions.ts";
import { eventsFile, tracesFile } from "./files.ts";
import { RecordReceiver } from "./receiver.ts";
import { Record } from "./record.ts";
import { longestWaitMs, maxWaitingBytes, sendMs } from "./sender.ts";

const key = "sk-zebrafish-4f9a1c7e";

interface Message {
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
}

let dataDir: string;
let clock: TestClock;
let logged: string[];
let got: Message[];
let status: (path: string) => number;
let service: Awaited<ReturnType<typeof startProvider>>;
let record: Record;
let receiver: RecordReceiver;

function startReceiver(): void {
  record = new Record({ now: () => clock.now(), steady: () => clock.now() });
  record.gather({ "service.name": "whaleshark-server", "service.version": "1.2.3" });
  record.useFolder({ dataDir, uid: process.getuid!(), log: (line) => logged.push(line) });
  receiver = new RecordReceiver({ record, dataDir, log: (line) => logged.push(line), clock });
  receiver.start();
  record.keep(true);
}

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "ws-receiver-"));
  clock = new TestClock();
  logged = [];
  got = [];
  status = () => 200;
  service = await startProvider(async (request, response) => {
    const body = await text(request);
    got.push({ path: request.url!, headers: request.headers, body });
    response.writeHead(status(request.url!), { location: `${service.origin}/elsewhere` }).end("{}");
  });
  startReceiver();
});
afterEach(async () => {
  await receiver.remove();
  await record.close();
  await service.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const slowCall = (method: "ping" | "git.status" | "agents.list") => {
  const span = record.start("call", { "whaleshark.method": method });
  clock.jump(500);
  span.end();
  return record.flushed();
};
const messages = (count: number) => vi.waitFor(() => expect(got).toHaveLength(count));
const problem = (expected: string | undefined) =>
  vi.waitFor(() => expect(receiver.state().problem).toBe(expected));

/** The entries of an OTLP message, below what names their kind. */
const entries = (message: string) => Object.values(JSON.parse(message) as object).flat();
const sent = (path: string) =>
  got.filter((message) => message.path === path).flatMap(({ body }) => entries(body));
const kept = (file: string) =>
  readFileSync(join(dataDir, "record", file), "utf8")
    .trimEnd()
    .split("\n")
    .flatMap(entries);

test("nothing is sent without an address, and nothing from before it was set", async () => {
  expect(receiver.state()).toEqual({ address: null, keySet: false });
  await slowCall("ping");
  clock.advance(sendMs * 100);
  expect(clock.pending).toBe(0);
  expect(service.requests).toBe(0);

  await receiver.set({ address: `${service.origin}/otlp/` });
  const before = kept(tracesFile).length;
  await slowCall("git.status");
  record.event("quick_work");
  await record.flushed();
  clock.advance(sendMs);
  await messages(2);
  expect(sent("/otlp/v1/traces")).toEqual(kept(tracesFile).slice(before));
  expect(sent("/otlp/v1/logs")).toEqual(kept(eventsFile));
  expect(JSON.stringify(got)).not.toContain("call ping");
  expect(got[0]!.headers["content-type"]).toBe("application/json");
  expect(got[0]!.headers.authorization).toBeUndefined();
});

test("the key is private, goes only to its own address and is never told", async () => {
  await receiver.set({ address: service.origin, key });
  expect(receiver.state()).toEqual({ address: service.origin, keySet: true });
  const folder = join(dataDir, "record-receiver");
  expect(statSync(folder).mode & 0o777).toBe(0o700);
  expect(statSync(join(folder, "keys", "record-receiver")).mode & 0o777).toBe(0o600);
  await slowCall("ping");
  clock.advance(sendMs);
  await messages(1);
  expect(got[0]!.headers.authorization).toBe(`Bearer ${key}`);

  await receiver.set({ address: service.origin });
  expect(receiver.state().keySet).toBe(true);
  await receiver.test({ address: `${service.origin}/other` });
  expect(got.slice(1).map(({ headers }) => headers.authorization)).toEqual([undefined, undefined]);
  await receiver.set({ address: `${service.origin}/other` });
  expect(receiver.state().keySet).toBe(false);

  const files = readdirSync(join(dataDir, "record")).map((name) =>
    readFileSync(join(dataDir, "record", name), "utf8"),
  );
  expect([...files, ...logged, ...got.map(({ body }) => body)].join("\n")).not.toMatch(
    /zebrafish|127\.0\.0\.1/,
  );
});

test("a saved receiver goes on after a start, and a removed one leaves nothing", async () => {
  await receiver.set({ address: service.origin, key });
  await record.close();
  startReceiver();
  expect(receiver.state()).toEqual({ address: service.origin, keySet: true });
  await slowCall("ping");
  clock.advance(sendMs);
  await messages(1);

  await slowCall("ping");
  await receiver.remove();
  await slowCall("ping");
  expect(clock.pending).toBe(0);
  expect(receiver.state()).toEqual({ address: null, keySet: false });
  expect(readdirSync(join(dataDir, "record-receiver", "keys"))).toEqual([]);
  expect(readdirSync(join(dataDir, "record-receiver"))).toEqual(["keys"]);
  expect(service.requests).toBe(1);
});

test("what a busy receiver does not take is sent again after growing waits", async () => {
  status = () => 503;
  await receiver.set({ address: service.origin });
  await slowCall("ping");
  clock.advance(sendMs);
  await problem("The receiver answered HTTP 503.");
  await vi.waitFor(() => expect(clock.pending).toBe(1));
  await slowCall("git.status");
  clock.advance(sendMs);
  expect(service.requests).toBe(1);
  clock.advance(sendMs);
  await messages(2);
  await vi.waitFor(() => expect(clock.pending).toBe(1));
  status = () => 200;
  clock.advance(sendMs * 4);
  await messages(3);
  await problem(undefined);
  expect(got[2]!.body).toContain("call ping");
  expect(got[2]!.body).toContain("call git.status");
  expect(logged).toEqual([
    "Cannot send the record to its receiver: The receiver answered HTTP 503.",
  ]);
});

test("what a receiver refuses is not sent again, and a redirect is not followed", async () => {
  await receiver.set({ address: service.origin });
  for (const [code, text] of [
    [401, "The receiver wants a key."],
    [404, "The receiver has nothing at /v1/traces."],
    [302, "The receiver redirected the request."],
  ] as const) {
    status = () => code;
    await slowCall("ping");
    clock.advance(sendMs);
    await problem(text);
    expect(clock.pending).toBe(0);
  }
  expect(got.map(({ path }) => path)).toEqual(["/v1/traces", "/v1/traces", "/v1/traces"]);
});

test("a receiver that is away holds a bounded part of the record, the newest", async () => {
  const { origin } = service;
  await receiver.set({ address: origin });
  await service.close();
  await slowCall("ping");
  clock.advance(sendMs);
  await problem("The receiver could not be reached.");
  await vi.waitFor(() => expect(clock.pending).toBe(1));
  for (let line = 0; line < 100; line++) {
    for (let call = 0; call < 200; call++) {
      const span = record.start("call", { "whaleshark.method": "git.status" });
      clock.jump(500);
      span.end();
    }
    await record.flushed();
  }
  await slowCall("agents.list");
  service = await startProvider(
    async (request, response) => {
      got.push({ path: request.url!, headers: request.headers, body: await text(request) });
      response.end();
    },
    Number(new URL(origin).port),
  );
  clock.advance(longestWaitMs);
  await vi.waitFor(() => expect(got.at(-1)?.body).toContain("call agents.list"), 20_000);
  await problem(undefined);
  const arrived = got.reduce((sum, { body }) => sum + body.length, 0);
  expect(arrived).toBeLessThanOrEqual(maxWaitingBytes);
  expect(arrived).toBeGreaterThan(maxWaitingBytes / 2);
  expect(Math.max(...got.map(({ body }) => body.length))).toBeLessThanOrEqual(1024 * 1024);
  expect(got.map(({ body }) => body).join("")).not.toContain("call ping");
});

test("switching the record off drops what waits, and switching it on sends again", async () => {
  await receiver.set({ address: service.origin });
  await slowCall("ping");
  record.keep(false);
  await record.flushed();
  expect(clock.pending).toBe(0);
  record.keep(true);
  await slowCall("git.status");
  clock.advance(sendMs);
  await messages(1);
  expect(got[0]!.body).not.toContain("call ping");
});

test("a test sends two empty messages, saves nothing and says what is wrong", async () => {
  await receiver.test({ address: service.origin, key });
  expect(new Set(got.map(({ path, body }) => `${path} ${body}`))).toEqual(
    new Set(['/v1/logs {"resourceLogs":[]}', '/v1/traces {"resourceSpans":[]}']),
  );
  expect(receiver.state()).toEqual({ address: null, keySet: false });
  expect(readdirSync(dataDir)).toEqual(["record"]);
  status = (path) => (path === "/v1/logs" ? 404 : 200);
  await expect(receiver.test({ address: service.origin })).rejects.toThrow(
    "The receiver has nothing at /v1/logs.",
  );
  status = () => 403;
  await expect(receiver.test({ address: service.origin, key })).rejects.toThrow(
    "The receiver refused the key.",
  );
});

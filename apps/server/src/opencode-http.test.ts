import { randomBytes } from "node:crypto";
import { afterEach, expect, test, vi } from "vite-plus/test";
import type { AdapterEvent, AdapterOpenOptions } from "./adapter.ts";
import { maxEventBytes, OpenCodeHttp, readEvents } from "./opencode-http.ts";
import { OpenCodeSession, Reconnects } from "./opencode.ts";
import { MemoryProcesses, TestClock } from "./test-sessions.ts";

afterEach(() => vi.unstubAllGlobals());

function stream(...chunks: Buffer[]) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

test("reads split UTF-8, CRLF and multiline data, skips heartbeats and discards an incomplete event", async () => {
  const bytes = Buffer.from(
    ": heartbeat\r\n\r\nevent: done\r\ndata: 🐋\r\ndata: second\r\n\r\ndata:3\n\ndata:4\n\ndata:partial",
  );
  const at = bytes.indexOf("🐋") + 2;
  const events: string[] = [];
  await readEvents(
    stream(bytes.subarray(0, at), bytes.subarray(at, at + 3), bytes.subarray(at + 3)),
    (text) => events.push(text),
    () => {
      throw new Error("Unexpected overflow");
    },
  );
  expect(events).toEqual(["🐋\nsecond", "3", "4"]);
});

test("accepts exactly 16 MiB, drops one byte more across fields or on one line, and reads on", async () => {
  const first = Buffer.from("data: " + "é".repeat((maxEventBytes - 6) / 2));
  const last = Buffer.from("\n\ndata: ok\n\n");
  const sizes: number[] = [];
  const dropped: number[] = [];
  await readEvents(
    stream(
      first,
      Buffer.from("\n\n"),
      first,
      Buffer.from("x\n\n"),
      first.subarray(0, -6),
      Buffer.from("\ndata:x"),
      last,
    ),
    (text) => sizes.push(Buffer.byteLength(text)),
    (bytes) => dropped.push(bytes),
  );
  expect(sizes).toEqual([maxEventBytes - 6, 2]);
  expect(dropped).toEqual([maxEventBytes + 1, maxEventBytes + 1]);
});

test("rotates a stream at its byte budget", async () => {
  const chunk = Buffer.from("data: é\n\n");
  const got: string[] = [];
  await readEvents(stream(chunk, chunk), (text) => got.push(text), vi.fn(), chunk.length);
  expect(got).toEqual(["é"]);
});

test("allows five reconnects in a rolling minute", () => {
  const limit = new Reconnects();
  for (let i = 0; i < 5; i++) expect(limit.take(i)).toBe(true);
  expect(limit.take(59999)).toBe(false);
  expect(limit.take(60000)).toBe(true);
  expect(limit.take(60000)).toBe(false);
});

const origin = "http://127.0.0.1:40001";
function setup() {
  const raw: string[] = [],
    drops: string[] = [],
    logs: string[] = [];
  const events: AdapterEvent[] = [];
  const clock = new TestClock();
  const open: AdapterOpenOptions = {
    env: {},
    folder: "/project",
    trusted: true,
    mode: "full-access",
    model: null,
    thinkingLevel: null,
    sessionId: "a",
    reference: undefined,
    processes: new MemoryProcesses(),
    log: (line) => logs.push(line),
    rawLog: (line) => raw.push(line),
    drop: (reason) => drops.push(reason),
    report: (event) => events.push(event),
  };
  const password = randomBytes(32).toString("base64url");
  const credential = Buffer.from("opencode:" + password).toString("base64");
  const http = new OpenCodeHttp(origin, password, open, clock);
  return { http, open, clock, raw, drops, logs, events, password, credential };
}

test("only the probe is anonymous and the server must identify the launched process and address", async () => {
  const { http, credential } = setup();
  let calls = 0;
  const seen: boolean[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const anonymous = ++calls % 2 === 1;
    seen.push(
      url === origin + "/api/info" &&
        init.redirect === "manual" &&
        new Headers(init.headers).get("Authorization") ===
          (anonymous ? null : "Basic " + credential),
    );
    if (anonymous) return new Response(null, { status: 401 });
    return Response.json({
      version: "2.5.1",
      pid: calls === 2 ? 13 : 12,
      urls: calls === 4 ? ["http://127.0.0.1:1"] : [origin],
    });
  });
  await expect(http.ready(12)).rejects.toThrow("could not start");
  await expect(http.ready(12)).rejects.toThrow("could not start");
  await http.ready(12);
  expect(seen).toEqual(Array(6).fill(true));
});

test("bounds pending requests, aborts them on close and removes timers", async () => {
  const { http, clock } = setup();
  vi.stubGlobal(
    "fetch",
    (_url: string, { signal }: { signal: AbortSignal }) =>
      new Promise((_resolve, reject) =>
        signal.addEventListener("abort", () => reject(new Error())),
      ),
  );
  const pending = Array.from({ length: 16 }, () => http.get("/session"));
  await expect(http.get("/session")).rejects.toThrow("too many");
  expect(clock.pending).toBe(16);
  http.close();
  expect((await Promise.allSettled(pending)).every((r) => r.status === "rejected")).toBe(true);
  expect(clock.pending).toBe(0);
});

test("stops reading a response over the limit before EOF", async () => {
  const { http } = setup();
  const cancel = vi.fn();
  vi.stubGlobal(
    "fetch",
    () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(Buffer.alloc(maxEventBytes));
            controller.enqueue(Buffer.from("!"));
          },
          cancel,
        }),
      ),
  );
  await expect(http.get("/info")).rejects.toThrow("over 16 MiB");
  await vi.waitFor(() => expect(cancel).toHaveBeenCalled());
});

test("bounds error replies, ignores the wrong success status and refuses a non-event stream", async () => {
  const { http, drops, raw, password, credential } = setup();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ message: password + credential + "x".repeat(2000) }, { status: 500 }),
      )
      .mockResolvedValueOnce(Response.json({ data: 1 }, { status: 201 }))
      .mockResolvedValueOnce(Response.json({})),
  );
  const message = await http.get("/session").catch((error: Error) => error.message);
  expect(
    typeof message === "string" &&
      message.startsWith("[hidden][hidden]") &&
      message.length === 2000,
  ).toBe(true);
  expect(raw.some((line) => line.includes(password) || line.includes(credential))).toBe(false);
  expect(await http.get("/session")).toBeUndefined();
  await expect(http.events()).rejects.toThrow("lost touch");
  expect(drops).toEqual([
    "unexpected OpenCode reply status",
    "unexpected OpenCode reply to /event",
  ]);
});

test("ignores foreign, early, malformed and repeated ends and scrubs echoes before reporting", async () => {
  const { http, open, events, raw, logs, drops, clock, password, credential } = setup();
  const id = "ses_1";
  let feed!: ReadableStreamDefaultController<Uint8Array>;
  const input = new ReadableStream<Uint8Array>({
    start(controller) {
      feed = controller;
    },
  });
  const close = vi.fn(async () => feed.close());
  const session = new OpenCodeSession(open, { http, events: input, process: { close } }, clock);
  const send = (type: string, data: Record<string, unknown> = {}) =>
    feed.enqueue(
      Buffer.from("data: " + JSON.stringify({ type, data: { sessionID: id, ...data } }) + "\n\n"),
    );
  vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string);
    if (body.location) return Response.json({ data: { id } });
    return Response.json({ data: { id: body.id, type: "user", sessionID: id } });
  });
  await session.startTurn("test");
  send("session.execution.succeeded");
  send("session.execution.started");
  send("session.execution.succeeded", { sessionID: "ses_other" });
  send("session.execution.failed", { error: 1 });
  const part = { assistantMessageID: "msg_1", ordinal: 0 };
  send("session.text.delta", { ...part, delta: password.slice(0, 20) });
  send("session.text.delta", { ...part, delta: password.slice(20) });
  send("session.text.ended", { ...part, text: password + credential });
  send("session.execution.succeeded");
  send("session.execution.succeeded");
  send("session.text.ended", { ...part, text: "late" });
  await vi.waitFor(() => expect(logs.length).toBe(1));
  await session.close();
  expect(drops).toHaveLength(3);
  expect(events.filter((e) => e.type === "turn-ended")).toEqual([
    { type: "turn-ended", outcome: "done" },
  ]);
  expect(
    events
      .filter((e) => e.type === "text-appended")
      .map((e) => e.text)
      .join("") === "[hidden]",
  ).toBe(true);
  const out = JSON.stringify({ events, raw, logs, drops });
  expect(out.includes(password) || out.includes(credential)).toBe(false);
  expect(JSON.stringify(events).includes("late")).toBe(false);
});

test("a rebuild has a single byte budget across message pages", async () => {
  const { http } = setup();
  const budget = { remaining: 5 };
  vi.stubGlobal("fetch", () => new Response("[]"));
  expect(await http.get("/message", budget)).toEqual([]);
  expect(await http.get("/message", budget)).toEqual([]);
  await expect(http.get("/message", budget)).rejects.toThrow("over 16 MiB");
});

test("a failed resume keeps the reference and never sends a prompt", async () => {
  const { http, open, events, clock } = setup();
  const close = vi.fn(async () => {});
  const input = new ReadableStream<Uint8Array>();
  const session = new OpenCodeSession(
    { ...open, reference: "ses_known" },
    { http, events: input, process: { close } },
    clock,
  );
  const fetch = vi.fn(() => Response.json({ message: "Store unavailable" }, { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  await session.startTurn("test");
  expect(events).toEqual([{ type: "turn-ended", outcome: "failed", error: "Store unavailable" }]);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalled();
});

test("a plan switch needs a 204 response before a prompt can be submitted", async () => {
  const { http, open, events, drops, clock } = setup();
  const close = vi.fn(async () => {});
  const input = new ReadableStream<Uint8Array>();
  const session = new OpenCodeSession(open, { http, events: input, process: { close } }, clock);
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ data: { id: "ses_a", agent: "plan" } }))
    .mockResolvedValueOnce(Response.json({}));
  vi.stubGlobal("fetch", fetch);
  await session.startTurn("test");
  expect(events.at(-1)).toMatchObject({ type: "turn-ended", outcome: "failed" });
  expect(drops).toEqual(["unexpected OpenCode reply status"]);
  expect(fetch).toHaveBeenCalledTimes(2);
});

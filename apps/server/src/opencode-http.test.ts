import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { maxItemBytes } from "@whaleshark/protocol";
import { jsonBytes } from "./item-size.ts";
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
  const message = await http.get("/session").catch((error: unknown) => {
    if (!(error instanceof Error)) throw error;
    return error.message;
  });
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
  let inbox = "";
  const send = (type: string, data: Record<string, unknown> = {}) =>
    feed.enqueue(
      Buffer.from("data: " + JSON.stringify({ type, data: { sessionID: id, ...data } }) + "\n\n"),
    );
  vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
    if (_url.endsWith("/command")) return Response.json({ data: [] });
    const body = JSON.parse(init.body as string);
    if (body.location) return Response.json({ data: { id } });
    inbox = body.id;
    return Response.json({ data: { id: body.id, type: "user", sessionID: id } });
  });
  await session.startTurn("test");
  send("session.execution.succeeded");
  send("session.inbox.enqueued", { inboxID: inbox });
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
  expect(
    raw.some((line) => line.includes(password.slice(0, 20)) || line.includes(password.slice(20))),
  ).toBe(false);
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

function pendingReply() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

function channel() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const input = new ReadableStream<Uint8Array>({
    start(value) {
      controller = value;
    },
  });
  return {
    input,
    send(
      type: string,
      data: Record<string, unknown> = {},
      identity?: { id: string; created: number; durable?: { seq: number } },
    ) {
      controller.enqueue(
        Buffer.from(
          "data: " +
            JSON.stringify({ ...identity, type, data: { sessionID: "ses_a", ...data } }) +
            "\n\n",
        ),
      );
    },
    disconnect: () => controller.close(),
  };
}

function transport(
  options: {
    reference?: string;
    route?: (path: string, init: RequestInit) => Response | Promise<Response> | undefined;
    prompt?: () => Response | Promise<Response>;
    request?: () => Response | Promise<Response>;
    pending?: (path: string) => unknown[];
    page?: (id: string, page: number) => Response | Promise<Response>;
  } = {},
) {
  const state = setup();
  const { open, clock, http } = state;
  let active = channel();
  let id = "";
  const paths: string[] = [];
  let pages = 0;
  const close = vi.fn(async () => active.disconnect());
  const session = new OpenCodeSession(
    { ...open, reference: options.reference },
    { http, events: active.input, process: { close } },
    clock,
  );
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    const path = url.slice(origin.length + 4);
    const custom = options.route?.(path, init);
    if (custom) return custom;
    if (path === "/command") return Response.json({ data: [] });
    paths.push(path);
    if (path === "/session") return Response.json({ data: { id: "ses_a" } });
    if (path === "/event") {
      active = channel();
      return new Response(active.input, { headers: { "Content-Type": "text/event-stream" } });
    }
    if (init.method === "GET" && (path.endsWith("/form") || path.endsWith("/permission")))
      return Response.json({ data: options.pending?.(path) ?? [] });
    if (path.includes("/message?")) {
      pages++;
      return (
        options.page?.(id, pages) ?? Response.json({ data: [{ type: "user", id: "msg_old" }] })
      );
    }
    if (path.endsWith("/prompt")) {
      id = JSON.parse(init.body as string).id;
      return (
        options.prompt?.() ?? Response.json({ data: { id, type: "user", sessionID: "ses_a" } })
      );
    }
    if (path.includes("/interrupt")) return Response.json({ interrupted: true });
    return options.request?.() ?? new Response(null, { status: 204 });
  });
  const send = (...args: Parameters<typeof active.send>) => active.send(...args);
  const enqueue = () => send("session.inbox.enqueued", { inboxID: id });
  const begin = () => {
    enqueue();
    send("session.execution.started");
  };
  const reconnect = async () => {
    active.disconnect();
    await vi.waitFor(() => expect(pages).toBeGreaterThan(0));
  };
  return {
    ...state,
    session,
    paths,
    close,
    send,
    enqueue,
    begin,
    reconnect,
    id: () => id,
    pages: () => pages,
  };
}

const livePart = { assistantMessageID: "msg_current", ordinal: 0 };

test.each(["session.idle", "session.execution.failed"])(
  "only the current enqueue admits events after the acknowledgement (%s)",
  async (end) => {
    const { session, send, begin, events, id } = transport();
    await session.startTurn("first");
    begin();
    const previous = id();
    send("session.execution.succeeded");
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe("turn-ended"));
    events.length = 0;
    await session.startTurn("second");
    send("session.inbox.enqueued", { inboxID: previous });
    send("session.inbox.delivered", { inboxID: previous });
    if (end !== "session.idle") {
      send("session.execution.started");
      send("session.text.ended", { ...livePart, text: "old" });
    }
    send(end, { error: { type: "old", message: "old" } });
    begin();
    send("session.text.ended", { ...livePart, text: "current" });
    send("session.execution.succeeded");
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe("turn-ended"));
    await session.close();
    expect(events).toMatchObject([
      { type: "item-added", content: { text: "current" } },
      { type: "turn-ended", outcome: "done" },
    ]);
  },
);

test.each(["delivered", "interrupted"])(
  "reconnect before the user message is stored (%s)",
  async (action) => {
    const { session, send, enqueue, events, reconnect, id } = transport();
    await session.startTurn("test");
    enqueue();
    await reconnect();
    if (action === "delivered") {
      send("session.inbox.delivered", { inboxID: id() });
      send("session.text.ended", { ...livePart, text: "current" });
      send("session.execution.succeeded");
    } else send("session.execution.interrupted", { reason: "user" });
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe("turn-ended"));
    await session.close();
    expect(events.slice(2)).toMatchObject(
      action === "delivered"
        ? [
            { type: "item-added", content: { text: "current" } },
            { type: "turn-ended", outcome: "done" },
          ]
        : [{ type: "turn-ended", outcome: "interrupted" }],
    );
  },
);

test.each(["pending", "malformed"])(
  "a stop follows the enqueue once with a %s acknowledgement",
  async (kind) => {
    const reply = pendingReply();
    const { session, id, enqueue, send, paths, events, drops } = transport({
      prompt: () => reply.promise,
    });
    const starting = session.startTurn("stop");
    await vi.waitFor(() => expect(id()).not.toBe(""));
    if (kind === "malformed") {
      reply.resolve(new Response("{"));
      await starting;
      session.interrupt();
      enqueue();
      send("session.execution.started");
    } else {
      session.interrupt();
      enqueue();
    }
    await vi.waitFor(() =>
      expect(paths.filter((path) => path.endsWith("/interrupt?resume=false"))).toHaveLength(1),
    );
    send("session.execution.interrupted", { reason: "user" });
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "interrupted" }));
    reply.resolve(Response.json({ data: { id: id(), type: "user", sessionID: "ses_a" } }));
    await starting;
    await session.close();
    expect(drops).toHaveLength(kind === "malformed" ? 1 : 0);
    expect(paths.filter((path) => path.includes("/interrupt"))).toHaveLength(1);
  },
);

test.each(["prompt", "permission"])(
  "a 401 on a late %s answer closes the connection",
  async (kind) => {
    const late = pendingReply();
    const { session, id, begin, send, paths, events, close } = transport({
      [kind === "prompt" ? "prompt" : "request"]: () => late.promise,
    });
    const pending = session.startTurn("test");
    await vi.waitFor(() => expect(id()).not.toBe(""));
    begin();
    if (kind === "permission") send("permission.asked", { id: "per_1" });
    send("session.execution.succeeded");
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }));
    if (kind === "permission") expect(paths.at(-1)).toContain("/permission/");
    late.resolve(new Response(null, { status: 401 }));
    await pending;
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    expect(events.filter((e) => e.type === "turn-ended")).toHaveLength(1);
  },
);

const permission = { id: "per_1", action: "shell", resources: ["cat notes.txt"] };
const form = { sessionID: "ses_a", id: "frm_1", fields: [{ key: "name", type: "string" }] };

test("enqueued requests open once and are released on settlement without carrying a reply to the next turn", async () => {
  const { session, enqueue, send, paths, events, raw } = transport();
  await session.startTurn("first");
  enqueue();
  send("permission.asked", { ...permission, sessionID: "ses_foreign" });
  send("form.created", { form: { ...form, sessionID: "ses_foreign" } });
  for (let n = 0; n < 2; n++) {
    send("permission.asked", permission);
    send("form.created", { form });
  }
  await vi.waitFor(() => expect(events.filter((e) => e.type === "request")).toHaveLength(2));
  const first = events.filter((e) => e.type === "request")[0];
  expect(paths).toHaveLength(2);
  send("session.idle");
  await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }));
  expect(raw.join(" ")).toContain('per_1/reply {"decision":"reject"}');
  expect(raw.join(" ")).toContain("DELETE /api/session/ses_a/form/frm_1");
  await session.startTurn("second");
  enqueue();
  send("permission.asked", permission);
  await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: "request" }));
  session.answer(first.key, { kind: "approval", choice: "once" });
  expect(paths.filter((p) => p.includes("/permission/"))).toHaveLength(1);
  send("permission.replied", { requestID: "per_1", reply: "reject" });
  send("session.idle");
  await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }));
  expect(events.filter((e) => e.type === "request-withdrawn")).toHaveLength(1);
  await session.close();
});

test.each(["form.replied", "form.cancelled"])("%s withdraws only an open match", async (type) => {
  const { session, begin, send, paths, events } = transport();
  await session.startTurn("test");
  begin();
  send("form.created", { form });
  send(type, { id: form.id });
  send(type, { id: form.id });
  send("form.created", { form });
  send("session.execution.succeeded");
  await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }));
  expect(events.filter((e) => e.type === "request")).toHaveLength(1);
  expect(events.filter((e) => e.type === "request-withdrawn")).toHaveLength(1);
  expect(paths).toHaveLength(2);
  await session.close();
});

test("an unexpected delivery status fails the turn and repeated answers are ignored", async () => {
  const { session, begin, send, paths, events, drops } = transport({
    request: () => Response.json({}),
  });
  await session.startTurn("test");
  begin();
  send("permission.asked", permission);
  await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: "request" }));
  const { key } = events.filter((e) => e.type === "request")[0];
  session.answer(key, { kind: "approval", choice: "once" });
  session.answer(key, { kind: "approval", choice: "reject" });
  await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "failed" }));
  expect(drops).toContain("unexpected OpenCode reply status");
  expect(paths.filter((p) => p.includes("/permission/"))).toHaveLength(1);
});

test("stops paging when a cursor repeats and continues reading the stream", async () => {
  const { session, begin, reconnect, send, events, pages, drops } = transport({
    page: (_id, n) =>
      Response.json({ data: [{ type: "assistant" }], cursor: n < 4 ? { next: "again" } : {} }),
  });
  await session.startTurn("test");
  begin();
  await reconnect();
  await vi.waitFor(() => expect(drops).toContain("unexpected OpenCode reply to the message list"));
  send("session.execution.succeeded");
  await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }));
  await session.close();
  expect(pages()).toBe(2);
});

test.each(["before", "after"])(
  "a replacement stream that settles %s the last page continues the rebuilt text once",
  async (order) => {
    const page = pendingReply();
    const { session, begin, reconnect, send, events, id, raw } = transport({
      page: (_, n) =>
        n === 1
          ? Response.json({
              data: [
                {
                  type: "assistant",
                  id: livePart.assistantMessageID,
                  model: { id: "sample", providerID: "test" },
                  time: { created: 1 },
                  content: [{ type: "text", text: "La" }],
                },
              ],
              cursor: { next: "older" },
            })
          : page.promise,
    });
    await session.startTurn("test");
    begin();
    await reconnect();
    const finishPage = () => page.resolve(Response.json({ data: [{ type: "user", id: id() }] }));
    if (order === "after") {
      finishPage();
      await vi.waitFor(() =>
        expect(events.at(-1)).toMatchObject({
          type: "item-added",
          content: { kind: "agent", streaming: true },
        }),
      );
    }
    send("session.text.started", livePart);
    send("session.text.delta", { ...livePart, delta: "Last" });
    send("session.text.ended", { ...livePart, text: "Last" });
    send("session.execution.succeeded");
    if (order === "before") {
      await vi.waitFor(() =>
        expect(raw.some((line) => line.includes("session.execution.succeeded"))).toBe(true),
      );
      finishPage();
    }
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }));
    await session.close();
    expect(events.at(-2)).toMatchObject({
      type: "item-changed",
      content: { kind: "agent", text: "Last", streaming: false },
    });
  },
);

test("reads requests on the new stream while paging and discards a page for a settled turn", async () => {
  const page = pendingReply();
  const { session, begin, reconnect, send, paths, events, id, raw } = transport({
    page: () => page.promise,
  });
  await session.startTurn("first");
  const old = id();
  begin();
  await reconnect();
  send("permission.asked", permission);
  await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: "request" }));
  const { key } = events.filter((e) => e.type === "request")[0];
  session.answer(key, { kind: "approval", choice: "reject" });
  send("permission.asked", permission);
  await vi.waitFor(() => expect(paths.at(-1)).toContain("/permission/"));
  send("session.execution.interrupted", { reason: "user" });
  await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "interrupted" }));
  await session.startTurn("second");
  begin();
  page.resolve(
    Response.json({
      data: [
        { type: "idle", outcome: "failed" },
        { type: "user", id: old },
      ],
    }),
  );
  await vi.waitFor(() =>
    expect(raw.some((line) => line.includes("OpenCode history reply 200"))).toBe(true),
  );
  send("session.execution.succeeded");
  await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }));
  await session.close();
  expect(events.filter((e) => e.type === "turn-ended")).toHaveLength(2);
});

test("rejects a page above 200 messages", async () => {
  const { session, begin, reconnect, drops, send, events } = transport({
    page: (id) =>
      Response.json({
        data: [
          ...Array(199).fill({ type: "other" }),
          { type: "idle", outcome: "failed" },
          { type: "user", id },
        ],
      }),
  });
  await session.startTurn("test");
  begin();
  await reconnect();
  await vi.waitFor(() => expect(drops).toContain("unexpected OpenCode reply to the message list"));
  send("session.execution.succeeded");
  await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }));
  await session.close();
});

test("rejects a second advertised address on another interface", async () => {
  const { http } = setup();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(
        Response.json({ version: "2.5.1", pid: 12, urls: [origin, "http://0.0.0.0:40001"] }),
      ),
  );
  await expect(http.ready(12)).rejects.toThrow("could not start");
});

test("counts both CRLF bytes between fields and reports an oversized unterminated line", async () => {
  const first = Buffer.from("data: " + "a".repeat(maxEventBytes - 13));
  const lengths: number[] = [];
  const sizes: number[] = [];
  await readEvents(
    stream(
      first,
      Buffer.from("\r"),
      Buffer.from("\ndata:x\r\n\r\n"),
      first,
      Buffer.from("12345678"),
    ),
    (text) => sizes.push(text.length),
    (bytes) => lengths.push(bytes),
  );
  expect(sizes).toEqual([]);
  expect(lengths).toEqual([maxEventBytes + 1, maxEventBytes + 1]);
});

test("scrubs JSON escapes in keys, errors and raw logs and omits split delta values from the log", async () => {
  const { http, raw, password, credential } = setup();
  const escaped = (value: string) =>
    Array.from(value, (char) => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0")).join("");
  const key = escaped(password);
  const value = escaped(credential);
  vi.stubGlobal("fetch", () => new Response('{"data":{"' + key + '":"' + value + '"}}'));
  const reply = await http.get("/session");
  expect(JSON.stringify(reply) === '{"data":{"[hidden]":"[hidden]"}}').toBe(true);
  expect(
    raw.every(
      (line) => ![password, credential, key, value].some((secret) => line.includes(secret)),
    ),
  ).toBe(true);
});

test("a recovery spends the same byte budget on both pages", async () => {
  const first = { data: [{ type: "idle", outcome: "succeeded" }], cursor: { next: "more" } };
  const { session, begin, reconnect, events, http } = transport({
    page: (id, n) => Response.json(n === 1 ? first : { data: [{ type: "user", id }] }),
  });
  const get = vi.spyOn(http, "get");
  await session.startTurn("test");
  begin();
  await reconnect();
  await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }));
  const [a, b] = get.mock.calls.filter(([path]) => path.includes("/message?"));
  expect(a[1]).toBeDefined();
  expect(b[1]).toBe(a[1]);
  expect(b[1]?.remaining).toBeLessThan(maxEventBytes - Buffer.byteLength(JSON.stringify(first)));
  await session.close();
});

test("a waiting page does not delay live output past the recovery deadline", async () => {
  const page = pendingReply();
  const { session, begin, reconnect, send, events, clock, raw } = transport({
    page: () => page.promise,
  });
  await session.startTurn("test");
  begin();
  await reconnect();
  send("session.text.ended", { ...livePart, text: "after" });
  send("session.execution.succeeded");
  await vi.waitFor(() =>
    expect(raw.some((line) => line.includes("session.execution.succeeded"))).toBe(true),
  );
  clock.advance(999);
  expect(events.at(-1)?.type).toBe("commands");
  clock.advance(1);
  expect(events.slice(2)).toMatchObject([
    { type: "item-added", content: { text: "after" } },
    { outcome: "done" },
  ]);
  page.resolve(Response.json({ data: [] }));
  await session.close();
});

test("a streaming suffix matching the start of the password is released after punctuation", () => {
  const { open, clock, events } = setup();
  const http = new OpenCodeHttp(origin, "g" + randomBytes(32).toString("base64url"), open, clock);
  http.report({ type: "text-appended", key: "a", text: "Working" });
  expect(events).toEqual([{ type: "text-appended", key: "a", text: "Workin" }]);
  http.report({ type: "text-appended", key: "a", text: "…" });
  expect(events.at(-1)).toEqual({ type: "text-appended", key: "a", text: "g…" });
});

test("a recovered row masks a password that continues in a delta or a replacement", () => {
  const { http, password, events } = setup();
  for (const type of ["item-added", "item-changed"] as const) {
    http.report({
      type,
      key: "a",
      content: { kind: "thinking", streaming: true, text: password.slice(0, 20) },
    });
    http.report({ type: "text-appended", key: "a", text: password.slice(20) });
  }
  http.report({
    type: "item-changed",
    key: "a",
    content: { kind: "thinking", streaming: false, text: password },
  });
  expect(events.every((event) => !JSON.stringify(event).includes(password.slice(0, 20)))).toBe(
    true,
  );
  expect(events.filter((e) => e.type === "text-appended" && e.text === "[hidden]")).toHaveLength(2);
});

test("an acknowledgement permits a stop without accepting output from an old execution", async () => {
  const { session, paths, enqueue, send, events } = transport();
  await session.startTurn("test");
  session.interrupt();
  expect(paths.at(-1)).toContain("/interrupt?resume=false");
  enqueue();
  send("session.execution.interrupted", { reason: "user" });
  await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "interrupted" }));
  await session.close();
  expect(paths.filter((path) => path.includes("/interrupt"))).toHaveLength(1);
});

test("an exit while reporting an item prevents further reports from that turn", async () => {
  const { session, open, begin, send, events } = transport();
  const report = open.report;
  open.report = (event) => {
    report(event);
    if (event.type === "item-added") session.exited({ code: 1, signal: null });
  };
  await session.startTurn("test");
  begin();
  send("session.text.delta", { ...livePart, delta: "late" });
  await vi.waitFor(() => expect(events.some((event) => event.type === "exited")).toBe(true));
  await session.close();
  expect(events.map((e) => e.type)).toEqual(["reference", "commands", "item-added", "exited"]);
});

test("a turn records at most a thousand request ids and fails closed on overflow", async () => {
  const { session, begin, send, events, drops } = transport();
  await session.startTurn("test");
  begin();
  for (let n = 0; n < 1000; n++) {
    const id = "per_" + n;
    send("permission.asked", { ...permission, id });
    send("permission.replied", { requestID: id, reply: "once" });
  }
  send("permission.asked", { ...permission, id: "overflow" });
  await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "failed" }));
  expect(events.filter((e) => e.type === "request")).toHaveLength(1000);
  expect(drops).toEqual(["too many OpenCode requests"]);
});

test("sixteen requests can be open, a seventeenth closes the connection", async () => {
  const { session, begin, send, events, close } = transport();
  await session.startTurn("test");
  begin();
  for (let n = 0; n < 17; n++)
    send("permission.asked", { ...permission, id: String(n).padStart(1024, "_") });
  await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "failed" }));
  expect(events.filter((e) => e.type === "request")).toHaveLength(16);
  expect(close).toHaveBeenCalledOnce();
});

test.each(["", "../ab", "x".repeat(1025)])(
  "an invalid request id cannot become a route (%#)",
  async (id) => {
    const { session, begin, send, events, paths } = transport();
    await session.startTurn("test");
    begin();
    send("permission.asked", { ...permission, id });
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "failed" }));
    expect(paths).toHaveLength(2);
  },
);

test("passwords in approval reasons and form text never reach a client or the log", async () => {
  const { session, begin, send, events, password, raw, credential } = transport();
  await session.startTurn("test");
  begin();
  send("permission.asked", { ...permission, message: password });
  send("form.created", {
    form: { ...form, fields: [{ key: "a", type: "string", title: credential }] },
  });
  send("session.execution.succeeded");
  await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }));
  expect(events.filter((e) => e.type === "request")).toHaveLength(2);
  const seen = JSON.stringify({ events, raw });
  expect(seen.includes(password) || seen.includes(credential)).toBe(false);
  await session.close();
});

test("a full recovery buffer releases the events in order without waiting for another page", async () => {
  const page = pendingReply();
  const { session, begin, reconnect, send, events } = transport({ page: () => page.promise });
  await session.startTurn("test");
  begin();
  await reconnect();
  const padding = "x".repeat(maxEventBytes / 2);
  send("session.text.ended", { ...livePart, text: "first", padding });
  send("session.text.ended", { ...livePart, ordinal: 1, text: "second", padding });
  send("session.execution.succeeded");
  await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }), {
    timeout: 10000,
  });
  page.resolve(Response.json({ data: [] }));
  await session.close();
  expect(events.slice(2)).toMatchObject([
    { content: { text: "first" } },
    { content: { text: "second" } },
    { outcome: "done" },
  ]);
});

test.each([0, -1])(
  "only a current interruption in the snapshot can settle an undelivered prompt (%i)",
  async (offset) => {
    const { session, enqueue, reconnect, send, clock, events, raw } = transport({
      page: () =>
        Response.json({
          data: [
            { type: "idle", time: { created: clock.now() + offset }, outcome: "interrupted" },
            { type: "user", id: "msg_previous" },
          ],
        }),
    });
    await session.startTurn("test");
    enqueue();
    await reconnect();
    await vi.waitFor(() =>
      expect(raw.some((line) => line.includes("OpenCode history reply 200"))).toBe(true),
    );
    if (offset < 0) send("session.idle");
    await vi.waitFor(() =>
      expect(events.at(-1)).toMatchObject({ outcome: offset < 0 ? "done" : "interrupted" }),
    );
    await session.close();
  },
);

test("stop interrupts execution while its HTTP acknowledgement is pending", async () => {
  const reply = pendingReply();
  const { session, begin, id, paths, send, events } = transport({ prompt: () => reply.promise });
  const pending = session.startTurn("test");
  await vi.waitFor(() => expect(id()).not.toBe(""));
  begin();
  send("session.text.delta", { ...livePart, delta: "working" });
  await vi.waitFor(() => expect(events.at(-1)?.type).toBe("text-appended"));
  session.interrupt();
  expect(paths.at(-1)).toContain("interrupt?resume=false");
  send("session.execution.interrupted", { reason: "user" });
  await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "interrupted" }));
  reply.resolve(Response.json({ data: { type: "user", id: id(), sessionID: "ses_a" } }));
  await pending;
  await session.close();
  expect(paths.filter((path) => path.includes("/interrupt"))).toHaveLength(1);
});

test("reconnection reconciles missed requests and withdrawals without duplicating a replay", async () => {
  const { session, begin, send, reconnect, events } = transport({
    pending: (path) =>
      path.endsWith("/form") ? [form, { ...form, sessionID: "ses_other", id: "foreign" }] : [],
  });
  await session.startTurn("test");
  begin();
  send("permission.asked", permission);
  await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: "request" }));
  await reconnect();
  send("form.created", { form });
  send("session.execution.succeeded");
  await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }));
  expect(events.filter((e) => e.type === "request").map((e) => e.details.kind)).toEqual([
    "approval",
    "question",
  ]);
  expect(events.filter((e) => e.type === "request-withdrawn")).toHaveLength(1);
  await session.close();
});

test.each(["string", "multiselect"])(
  "a single-value %s answer with both a selection and text deletes the form and explains why",
  async (type) => {
    const { session, begin, send, events, logs, raw } = transport();
    await session.startTurn("test");
    begin();
    send("form.created", {
      form: {
        ...form,
        fields: [
          {
            type,
            maxItems: 1,
            key: "name",
            custom: true,
            options: [{ label: "Blue", value: "b" }],
          },
        ],
      },
    });
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: "request" }));
    session.answer(events.filter((e) => e.type === "request")[0].key, {
      kind: "question",
      answers: [{ chosen: ["Blue"], written: "green" }],
    });
    expect(logs).toEqual(["OpenCode asked a question Whaleshark cannot show."]);
    expect(events.at(-1)).toMatchObject({ content: { kind: "notice" } });
    expect(raw.join(" ")).toContain("DELETE /api/session/ses_a/form/frm_1");
    send("session.execution.succeeded");
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }));
    await session.close();
  },
);

test("a switch racing creation replaces the initial rules before the first prompt", async () => {
  const { session, paths, raw, begin, send, events, drops } = transport();
  const ready = pendingReply();
  const create = vi.spyOn(globalThis, "fetch").mockImplementationOnce(() => ready.promise);
  const turn = session.startTurn("first");
  await vi.waitFor(() => expect(create).toHaveBeenCalled());
  const change = session.setMode("ask");
  ready.resolve(Response.json({ data: { id: "ses_a" } }));
  create.mockImplementationOnce(async () => Response.json({ data: [] }));
  create.mockImplementationOnce(() =>
    Promise.resolve(Response.json([{ type: "document", info: { private: "private-setting" } }])),
  );
  expect(await change).toEqual({ outcome: "switched" });
  await turn;
  expect(paths).toEqual(["/session/ses_a", "/session/ses_a/prompt"]);
  begin();
  send("session.permissions", { permissions: ["private-setting"] });
  send("session.execution.succeeded");
  await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }));
  expect(raw.join(" ")).not.toContain("private-setting");
  expect(drops).toEqual([]);
  await session.close();
});

test.each([400, 409, 413, 500, 200])(
  "a PATCH returning %i never reports a successful switch",
  async (status) => {
    const { session, begin, events, send } = transport({
      request: () => Response.json({ message: "x".repeat(3000) }, { status }),
    });
    await session.startTurn("first");
    begin();
    const result = await session.setMode("full-access");
    expect(result.outcome).toBe(status === 400 ? "refused" : "failed");
    if (result.outcome !== "switched") expect(result.text.length).toBeLessThanOrEqual(1024);
    if (status === 400 || status === 409) {
      expect(session.closed).toBe(false);
      send("session.execution.succeeded");
      await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }));
    } else expect(session.closed).toBe(true);
    await session.close();
  },
);

test("unreadable settings prevent a prompt without narrowing the mode", async () => {
  const { session, events, paths } = transport({
    request: () => Response.json({ message: "No settings" }, { status: 400 }),
  });
  await session.setMode("accept-edits");
  await session.startTurn("test");
  expect(paths).toEqual(["/config"]);
  expect(events).toMatchObject([{ type: "turn-ended", outcome: "failed" }]);
});

test("a submitted prompt found in history recovers both outstanding requests", async () => {
  const { session, events, paths, reconnect, send } = transport({
    page: (id) => Response.json({ data: [{ id, type: "user" }] }),
    pending: (path) => (path.endsWith("/form") ? [form] : [{ ...permission, sessionID: "ses_a" }]),
  });
  await session.startTurn("test");
  await reconnect();
  send("session.text.ended", { ...livePart, text: "current" });
  await vi.waitFor(() => expect(events.some((e) => e.type === "item-added")).toBe(true));
  expect(paths).toEqual(
    expect.arrayContaining(["/session/ses_a/permission", "/session/ses_a/form"]),
  );
  await vi.waitFor(() =>
    expect(events.filter((e) => e.type === "request").map((e) => e.details.kind)).toEqual([
      "approval",
      "question",
    ]),
  );
  send("session.execution.succeeded");
  await vi.waitFor(() => expect(events.at(-1)?.type).toBe("turn-ended"));
  await session.close();
});

test.each(["permission.replied", "form.replied", "form.cancelled"])(
  "an earlier %s replay cannot close or suppress a reused request",
  async (type) => {
    const { session, begin, events, paths, send, clock } = transport();
    const identity = { id: "evt_first", created: clock.now() };
    const open = () =>
      type === "permission.replied"
        ? send("permission.asked", permission)
        : send("form.created", { form });
    const withdraw = () =>
      send(
        type,
        type === "permission.replied"
          ? { requestID: permission.id, reply: "reject" }
          : { id: form.id },
        identity,
      );
    await session.startTurn("first");
    begin();
    open();
    withdraw();
    send("session.execution.succeeded");
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe("turn-ended"));
    expect(events.filter((e) => e.type === "request-withdrawn")).toHaveLength(1);
    events.length = 0;
    await session.startTurn("second");
    begin();
    if (type === "form.cancelled") withdraw();
    open();
    if (type !== "form.cancelled") withdraw();
    send("session.text.ended", { ...livePart, text: "current" });
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe("item-added"));
    expect(events.filter((e) => e.type === "request-withdrawn")).toHaveLength(0);
    const requests = events.filter((e) => e.type === "request");
    expect(requests).toHaveLength(1);
    session.answer(
      requests[0].key,
      type === "permission.replied"
        ? { kind: "approval", choice: "once" }
        : { kind: "question", answers: [{ chosen: [], written: "yes" }] },
    );
    expect(paths.at(-1)).toMatch(/\/reply$/);
    send("session.execution.succeeded");
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe("turn-ended"));
    await session.close();
  },
);

test("stop with sixteen requests delivers every rejection and the interrupt", async () => {
  const { session, events, send, begin, paths, raw, close } = transport();
  await session.startTurn("test");
  begin();
  for (let i = 0; i < 16; i++) send("permission.asked", { ...permission, id: "per_" + i });
  await vi.waitFor(() => expect(events.filter((e) => e.type === "request")).toHaveLength(16));
  session.interrupt();
  await vi.waitFor(() => expect(paths.filter((p) => p.endsWith("/reply"))).toHaveLength(16));
  expect(paths).toContain("/session/ses_a/interrupt?resume=false");
  expect(raw.filter((line) => line.includes('{"decision":"reject"}'))).toHaveLength(16);
  expect(close).not.toHaveBeenCalled();
  send("session.execution.interrupted", { reason: "user" });
  await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "interrupted" }));
  await session.close();
});

test("a recovered replacement at the limit withdraws the old key first", async () => {
  const pending = Array.from({ length: 16 }, (_, i) => ({
    ...permission,
    sessionID: "ses_a",
    id: "p" + i,
  }));
  const { session, events, send, begin, reconnect } = transport({
    pending: (path) => (path.endsWith("/form") ? [form] : pending.slice(1)),
  });
  await session.startTurn("test");
  begin();
  for (const item of pending) send("permission.asked", item);
  await vi.waitFor(() => expect(events.filter((e) => e.type === "request")).toHaveLength(16));
  const first = events.filter((e) => e.type === "request")[0];
  await reconnect();
  await vi.waitFor(() =>
    expect(events.slice(-2)).toMatchObject([
      { type: "request-withdrawn", key: first.key },
      { type: "request", details: { kind: "question" } },
    ]),
  );
  send("session.execution.succeeded");
  await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }));
  await session.close();
});

test("a rejection from another client marks its matching tool declined", async () => {
  const { session, events, send, begin } = transport();
  await session.startTurn("test");
  begin();
  const part = { assistantMessageID: "msg_current", id: "call", executed: true };
  send("permission.asked", {
    ...permission,
    source: { id: part.id, messageID: part.assistantMessageID },
  });
  send("permission.replied", { requestID: permission.id, reply: "reject" });
  send("session.tool.input.started", { ...part, name: "shell" });
  send("session.tool.called", { ...part, input: { command: "pwd" } });
  send("session.tool.failed", { ...part, error: { type: "tool", message: "Declined" } });
  send("session.execution.succeeded");
  await vi.waitFor(() => expect(events.at(-1)?.type).toBe("turn-ended"));
  expect(events.at(-2)).toMatchObject({ content: { status: "declined" } });
  await session.close();
});

test.each([0, 1])("the complete kept form record at 1 MiB plus %i bytes", async (extra) => {
  const { session, events, send, begin, paths } = transport();
  await session.startTurn("test");
  begin();
  const id = "a".repeat(1024);
  const options = Array.from({ length: 16 }, (_, i) => ({
    label: String(i),
    value: i === 0 ? "" : "b".repeat(65536),
  }));
  const kept = {
    kind: "form",
    key: "x".repeat(36),
    path: "/session/ses_a/form/" + id,
    fields: [{ key: "name", list: false, options }],
  };
  options[0].value = "a".repeat(maxItemBytes - jsonBytes(kept) + extra);
  expect(jsonBytes(kept)).toBe(maxItemBytes + extra);
  send("form.created", {
    form: { ...form, id, fields: [{ type: "string", key: "name", options }] },
  });
  await vi.waitFor(() => expect(events.length).toBeGreaterThan(2));
  expect(events.at(-1)?.type).toBe(extra ? "item-added" : "request");
  if (extra) expect(paths).toContain(kept.path);
  send("session.execution.succeeded");
  await vi.waitFor(() => expect(events.at(-1)?.type).toBe("turn-ended"));
  await session.close();
});

test("a configured denial uses the exact resource without logging the private settings", async () => {
  const { session, password, credential, events, raw, logs, begin, send } = transport();
  const resource = "private/" + password + "/" + credential;
  const rule = { action: "edit", resource, effect: "deny" };
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockImplementationOnce(async () =>
      Response.json([{ type: "document", info: { permissions: [rule] } }]),
    );
  await session.setMode("accept-edits");
  await session.startTurn("test");
  const body = JSON.parse(fetch.mock.calls[1][1]?.body as string);
  expect(body.permissions.at(-1).resource === resource).toBe(true);
  begin();
  send("session.execution.succeeded");
  await vi.waitFor(() => expect(events.at(-1)?.type).toBe("turn-ended"));
  const published = JSON.stringify({ events, raw, logs });
  expect(
    [password, credential, "private/", "[hidden]"].some((value) => published.includes(value)),
  ).toBe(false);
  await session.close();
});

test("a new reply can close a reused request at the same timestamp and a delayed cancellation cannot", async () => {
  const { session, events, send, id, clock } = transport();
  const created = clock.now();
  for (const turn of [1, 2]) {
    await session.startTurn("test");
    send("session.inbox.enqueued", { inboxID: id() }, { id: "queued" + turn, created });
    send("form.created", { form });
    send("form.cancelled", { id: form.id }, { id: "delayed" + turn, created: created - 1 });
    send("session.execution.started");
    send("session.text.ended", { ...livePart, text: "still open" });
    send("form.replied", { id: form.id }, { id: "reply" + turn, created });
    send("session.execution.succeeded");
    await vi.waitFor(() => expect(events.at(-1)?.type).toBe("turn-ended"));
    expect(events.slice(-3)).toMatchObject([
      { type: "item-added" },
      { type: "request-withdrawn" },
      { type: "turn-ended" },
    ]);
    events.length = 0;
  }
  await session.close();
});

test("a malformed settings document ends preparation without reporting the document", async () => {
  const { session, paths, events, raw } = transport({
    request: () => new Response('{"privateSetting"'),
  });
  await session.setMode("ask");
  await session.startTurn("test");
  expect(paths).toEqual(["/config"]);
  expect(events.at(-1)).toMatchObject({
    outcome: "failed",
    error: expect.stringContaining("permission settings"),
  });
  expect(JSON.stringify({ raw, events })).not.toContain("privateSetting");
});

const example = {
  providerID: "p",
  id: "one",
  name: "One",
  variants: [{ id: "high" }],
  capabilities: { input: ["image"] },
};
const plain = { providerID: "p", id: "two", name: "Two", variants: [] };

function switching(post: (id: string) => Response | Promise<Response>) {
  let selected: unknown;
  const sent: string[] = [];
  const run = transport({
    route(path, init) {
      if (path === "/config") return Response.json([]);
      if (path === "/model") return Response.json({ data: [example, plain] });
      if (path === "/model/default") return Response.json({ data: example });
      if (path === "/session/ses_a/model") {
        selected = JSON.parse(init.body as string).model;
        const id = JSON.parse(init.body as string).model.id;
        sent.push(id);
        return post(id);
      }
      if (path === "/session/ses_a" && init.method === "GET")
        return Response.json({ data: { id: "ses_a", model: selected } });
    },
  });
  return { ...run, sent };
}

test("a late refusal cannot overwrite a newer pair", async () => {
  const late = pendingReply();
  const f = switching((id) => (id === "one" ? late.promise : new Response(null, { status: 204 })));
  await f.session.startTurn("start");
  f.begin();
  const first = f.session.setModel("p/one", "high");
  await vi.waitFor(() => expect(f.sent).toEqual(["one"]));
  f.clock.advance(10000);
  expect(await f.session.setModel("p/two", null)).toEqual({ outcome: "switched" });
  late.resolve(Response.json({}, { status: 400 }));
  expect(await first).toMatchObject({ outcome: "refused" });
  expect(f.sent).toEqual(["one", "two"]);
  expect(f.session.closed).toBe(false);
  f.send("session.execution.succeeded");
  await vi.waitFor(() => expect(f.events.at(-1)).toMatchObject({ outcome: "done" }));
  await f.session.close();
});

test("a late success which may have overwritten a later switch closes the connection", async () => {
  const late = pendingReply();
  const f = switching((id) => (id === "one" ? late.promise : new Response(null, { status: 204 })));
  await f.session.startTurn("start");
  f.begin();
  const first = f.session.setModel("p/one", "high");
  await vi.waitFor(() => expect(f.sent).toEqual(["one"]));
  f.clock.advance(10000);
  expect(await f.session.setModel("p/two", null)).toEqual({ outcome: "switched" });
  late.resolve(new Response(null, { status: 204 }));
  expect(await first).toMatchObject({ outcome: "failed" });
  await f.session.close();
  expect(f.events.at(-1)).toMatchObject({ outcome: "failed" });
});

test("only increasing, complete context snapshots for this session reach settlement", async () => {
  const values = [
    [0, 0, 5],
    [1, 9, 0],
    [2, -1, 5],
    [3, 1.5, 5],
    [4, Number.MAX_SAFE_INTEGER + 1, 5],
    [5, 8, 1.1],
    [6, 4, Number.MAX_SAFE_INTEGER + 1],
    [7, 8, 5],
    [7, 4, 5],
    [6, 3, 5],
    [8, 100, 10, "ses_other"],
    [9, 0],
  ];
  let reads = 0;
  const f = transport({
    route(path) {
      if (!path.endsWith("/context/usage")) return;
      const [throughSeq, measured, limit, sessionID = "ses_a"] = values[reads++];
      return Response.json({ data: { throughSeq, sessionID, window: { measured, limit } } });
    },
  });
  await f.session.startTurn("start");
  f.begin();
  for (let i = 0; i < values.length; i++) {
    f.send("session.usage.updated", { tokens: { input: 12345 } });
    await vi.waitFor(() =>
      expect(f.raw.filter((line) => line.includes("/context/usage"))).toHaveLength(i + 1),
    );
  }
  f.send("session.execution.succeeded");
  await vi.waitFor(() => expect(f.events.at(-1)).toMatchObject({ outcome: "done" }));
  expect(f.events.filter((e) => e.type === "context")).toEqual([
    { type: "context", used: 0, limit: 5 },
    { type: "context", used: 8, limit: 5 },
  ]);
  await f.session.close();
});

test("changed commands replace the list in full, malformed and repeated lists leave it alone", async () => {
  const lists = [[{ name: "first" }], [{ name: "first" }], null, [{}], []];
  let count = 0;
  const f = transport({
    route(path) {
      if (path === "/command") return Response.json({ data: lists[count++] });
    },
  });
  await f.session.startTurn("start");
  f.begin();
  for (let i = 1; i < lists.length; i++) {
    f.send("command.updated");
    await vi.waitFor(() => expect(count).toBe(i + 1));
  }
  f.send("session.execution.succeeded");
  await vi.waitFor(() => expect(f.events.at(-1)).toMatchObject({ outcome: "done" }));
  expect(f.events.filter((e) => e.type === "commands")).toMatchObject([
    { commands: [{ name: "first" }] },
    { commands: [] },
  ]);
  await f.session.close();
});

test("only a steer's own delivery counts, with twenty outstanding and more after consumption", async () => {
  const sent: string[] = [];
  const held = pendingReply();
  const f = transport({
    route(path, init) {
      if (!path.endsWith("/prompt")) return;
      const { id, resume } = JSON.parse(init.body as string);
      if (resume !== false) return;
      sent.push(id);
      if (sent.length === 1) return held.promise;
      return Response.json({ data: { type: "user", sessionID: "ses_a", delivery: "steer", id } });
    },
  });
  await f.session.startTurn("same");
  f.begin();
  const taken = () => f.events.filter((e) => e.type === "message-taken").map((e) => e.key);
  for (let i = 0; i < 21; i++) f.session.steer(String(i), "same", []);
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  f.send("session.inbox.enqueued", { inboxID: sent[0] });
  f.send("session.inbox.delivered", { inboxID: f.id() });
  f.send("session.inbox.delivered", { inboxID: sent[0], sessionID: "ses_other" });
  f.send("session.inbox.delivered", { inboxID: "msg_other" });
  f.send("session.inbox.delivered", { inboxID: sent[0] });
  f.send("session.inbox.delivered", { inboxID: sent[0] });
  await vi.waitFor(() => expect(taken()).toEqual(["0"]));
  held.resolve(
    Response.json({ data: { type: "user", sessionID: "ses_a", delivery: "steer", id: sent[0] } }),
  );
  await vi.waitFor(() => expect(sent).toHaveLength(20));
  for (const inboxID of sent.slice(1)) f.send("session.inbox.delivered", { inboxID });
  await vi.waitFor(() => expect(taken()).toHaveLength(20));
  f.session.steer("last", "same", []);
  await vi.waitFor(() => expect(sent).toHaveLength(21));
  f.send("session.inbox.delivered", { inboxID: sent[20] });
  f.send("session.execution.succeeded");
  f.send("session.inbox.delivered", { inboxID: sent[20] });
  await vi.waitFor(() => expect(f.events.at(-1)).toMatchObject({ outcome: "done" }));
  expect(taken()).toEqual([...Array.from({ length: 20 }, (_, i) => String(i)), "last"]);
  await f.session.close();
});

test("a stop racing delivery checks history when cancellation is a no-op", async () => {
  let pending = "";
  const f = transport({
    route(path, init) {
      if (path.endsWith("/prompt") && JSON.parse(init.body as string).resume === false) {
        pending = JSON.parse(init.body as string).id;
        return Response.json({
          data: { type: "user", id: pending, sessionID: "ses_a", delivery: "steer" },
        });
      }
      if (path.endsWith("/message/" + pending))
        return Response.json({ data: { type: "user", id: pending } });
    },
  });
  await f.session.startTurn("begin");
  f.begin();
  f.session.steer("taken", "text", []);
  await vi.waitFor(() => expect(pending).not.toBe(""));
  f.session.interrupt();
  f.send("session.execution.interrupted", { reason: "user" });
  await vi.waitFor(() => expect(f.events.at(-1)).toMatchObject({ outcome: "interrupted" }));
  expect(f.paths).toContain("/session/ses_a/inbox/" + pending);
  expect(f.events.slice(-2)).toMatchObject([
    { type: "message-taken", key: "taken" },
    { type: "turn-ended" },
  ]);
  await f.session.close();
});

test("a local command can complete without an execution and a plan command cannot start one", async () => {
  const submitted: string[] = [];
  const f = transport({
    route(path, init) {
      if (path === "/command")
        return Response.json({ data: [{ name: "local" }, { name: "plan" }] });
      if (path === "/config")
        return Response.json([{ info: { commands: { plan: { agent: "plan" } } } }]);
      if (path === "/session/ses_a/command") {
        submitted.push(JSON.parse(init.body as string).name);
        return new Response(null, { status: 204 });
      }
      if (path.endsWith("/inbox")) return Response.json({ data: [] });
      if (path === "/session/ses_a" && init.method === "GET")
        return Response.json({ data: { id: "ses_a", time: { created: 1 } } });
    },
  });
  await f.session.startTurn("/local");
  expect(f.events.at(-1)).toMatchObject({ outcome: "done" });
  await f.session.startTurn("/plan");
  await f.session.close();
  expect(f.events.at(-1)).toMatchObject({
    outcome: "failed",
    error: expect.stringContaining("plan mode"),
  });
  expect(submitted).toEqual(["local"]);
});

test("a queued command found before its event binds the server-assigned id", async () => {
  const f = transport({
    route(path) {
      if (path === "/command") return Response.json({ data: [{ name: "queued" }] });
      if (path === "/config") return Response.json([]);
      if (path.endsWith("/inbox"))
        return Response.json({
          data: [
            {
              type: "user",
              id: "msg_command",
              sessionID: "ses_a",
              time: { created: Number.MAX_SAFE_INTEGER },
            },
          ],
        });
    },
  });
  await f.session.startTurn("/queued");
  f.send("session.inbox.delivered", { inboxID: "msg_command" });
  f.send("session.execution.succeeded");
  await vi.waitFor(() => expect(f.events.at(-1)).toMatchObject({ outcome: "done" }));
  await f.session.close();
});

test("an unconfirmed steer closes the private server and fails the turn", async () => {
  const f = transport({
    route(path, init) {
      if (path.endsWith("/prompt") && JSON.parse(init.body as string).resume === false)
        return Response.json({
          data: { type: "user", sessionID: "ses_a", id: "msg_wrong", delivery: "steer" },
        });
    },
  });
  await f.session.startTurn("start");
  f.begin();
  f.session.steer("a", "next", []);
  await vi.waitFor(() => expect(f.events.at(-1)).toMatchObject({ outcome: "failed" }));
  expect(f.close).toHaveBeenCalledTimes(1);
  expect(f.events.some((e) => e.type === "message-taken")).toBe(false);
});

test("a steered command, a refused steer and invalid input stay untaken", async () => {
  const f = transport({
    route(path, init) {
      if (path === "/command") return Response.json({ data: [{ name: "review" }] });
      if (path.endsWith("/prompt") && JSON.parse(init.body as string).resume === false)
        return Response.json({}, { status: 400 });
    },
  });
  await f.session.startTurn("start");
  f.begin();
  f.session.steer("command", "/review", []);
  f.session.steer("invalid", "", []);
  f.session.steer("refused", "refuse", []);
  await vi.waitFor(() => expect(f.logs).toHaveLength(2));
  expect(f.raw.filter((line) => line.includes("/prompt"))).toHaveLength(2);
  f.send("session.execution.succeeded");
  await vi.waitFor(() => expect(f.events.at(-1)).toMatchObject({ outcome: "done" }));
  expect(f.events.some((e) => e.type === "message-taken")).toBe(false);
  await f.session.close();
});

test("a replayed automatic compaction updates its original key exactly once", async () => {
  const page = pendingReply();
  const f = transport({ page: () => page.promise });
  await f.session.startTurn("compact");
  f.begin();
  await f.reconnect();
  f.send("session.compaction.started", { reason: "auto" });
  f.send("session.compaction.ended", { reason: "auto" });
  await vi.waitFor(() => expect(f.raw.join(" ")).toContain("session.compaction.ended"));
  page.resolve(
    Response.json({
      data: [
        { type: "compaction", id: "msg_a", status: "completed", reason: "auto" },
        { type: "user", id: f.id() },
      ],
    }),
  );
  f.send("session.execution.succeeded");
  await vi.waitFor(() => expect(f.events.at(-1)).toMatchObject({ outcome: "done" }));
  const changes = f.events.filter((e) => e.type === "item-added" || e.type === "item-changed");
  expect(changes).toMatchObject([
    { type: "item-added", content: { status: "running" } },
    { type: "item-changed", content: { status: "done" } },
  ]);
  expect(changes[0].key).toBe(changes[1].key);
  await f.session.close();
});

test("stop cancels before a delayed post reply and repeats cancellation afterwards", async () => {
  const held = pendingReply();
  let pending = "";
  const f = transport({
    route(path, init) {
      if (path.endsWith("/prompt") && JSON.parse(init.body as string).resume === false) {
        pending = JSON.parse(init.body as string).id;
        return held.promise;
      }
      if (path.endsWith("/message/" + pending)) return Response.json({}, { status: 404 });
      if (path.endsWith("/inbox")) return Response.json({ data: [] });
    },
  });
  await f.session.startTurn("text");
  f.begin();
  f.session.steer("pending", "more", []);
  await vi.waitFor(() => expect(pending).not.toBe(""));
  f.session.interrupt();
  f.send("session.execution.interrupted", { reason: "user" });
  const cancellations = () => f.paths.filter((path) => path.endsWith("/inbox/" + pending));
  expect(cancellations()).toHaveLength(1);
  held.resolve(
    Response.json({ data: { type: "user", id: pending, delivery: "steer", sessionID: "ses_a" } }),
  );
  await vi.waitFor(() => expect(f.events.at(-1)).toMatchObject({ outcome: "interrupted" }));
  expect(cancellations()).toHaveLength(2);
  expect(f.events.some((e) => e.type === "message-taken")).toBe(false);
  await f.session.close();
});

test("the initial empty catalogue is refreshed on model.updated without logging provider settings", async () => {
  let count = 0;
  const f = transport({
    route(path) {
      if (path === "/model")
        return Response.json({
          data: count++ ? [{ ...example, settings: { key: "private-setting" } }] : [],
        });
      if (path === "/model/default") return Response.json({ data: example });
      if (path === "/config") return Response.json([]);
      if (path === "/session/ses_a")
        return Response.json({
          data: { id: "ses_a", model: { providerID: "p", id: "one", variant: "high" } },
        });
    },
  });
  await f.session.startTurn("text");
  f.begin();
  const pending = f.session.setModel("p/one", "high");
  await vi.waitFor(() => expect(count).toBe(1));
  f.send("model.updated");
  expect(await pending).toEqual({ outcome: "switched" });
  expect(count).toBe(2);
  expect(f.raw.join(" ")).not.toContain("private-setting");
  f.send("session.execution.succeeded");
  await vi.waitFor(() => expect(f.events.at(-1)).toMatchObject({ outcome: "done" }));
  await f.session.close();
});

function steerReply(id: string) {
  return Response.json({ data: { id, sessionID: "ses_a", type: "user", delivery: "steer" } });
}

function steerId(path: string, init: RequestInit): string | undefined {
  if (!path.endsWith("/prompt")) return;
  const body = JSON.parse(init.body as string);
  if (body.resume === false) return body.id;
}

test.each(["ses_a", "ses_other"])(
  "a lost submission reply is reconciled against %s history",
  async (sessionID) => {
    let pending = "";
    const f = transport({
      route(path, init) {
        const id = steerId(path, init);
        if (id) {
          pending = id;
          throw new Error("lost reply");
        }
        if (path.endsWith("/message/" + pending))
          return Response.json({ data: { id: pending, sessionID, type: "user" } });
      },
    });
    await f.session.startTurn("first");
    f.begin();
    f.session.steer("lost", "second", []);
    await vi.waitFor(() => expect(f.events.at(-1)).toMatchObject({ outcome: "failed" }));
    expect(f.raw.join(" ")).toContain("/message/" + pending);
    expect(f.events.filter((e) => e.type === "message-taken")).toHaveLength(
      sessionID === "ses_a" ? 1 : 0,
    );
  },
);

test("a foreign user message after cancellation is not a receipt", async () => {
  let pending = "";
  const f = transport({
    route(path, init) {
      const id = steerId(path, init);
      if (id) return steerReply((pending = id));
      if (path.endsWith("/message/" + pending))
        return Response.json({ data: { id: pending, type: "user", sessionID: "ses_other" } });
    },
  });
  await f.session.startTurn("first");
  f.begin();
  f.session.steer("a", "other", []);
  await vi.waitFor(() => expect(pending).toBeTruthy());
  f.session.interrupt();
  f.send("session.execution.interrupted", { reason: "user" });
  await vi.waitFor(() => expect(f.events.at(-1)).toMatchObject({ outcome: "interrupted" }));
  expect(f.events.some((e) => e.type === "message-taken")).toBe(false);
  await f.session.close();
});

test.each(["stop", "reconnect"])("delivery waits for an earlier receipt during %s", async (how) => {
  const held = pendingReply();
  const ids: string[] = [];
  const f = transport({
    page: () => held.promise,
    route(path, init) {
      const id = steerId(path, init);
      if (id) {
        ids.push(id);
        return steerReply(id);
      }
      if (path.endsWith("/message/" + ids[0])) return held.promise;
    },
  });
  await f.session.startTurn("first");
  f.begin();
  f.session.steer("one", "same", []);
  f.session.steer("two", "same", []);
  await vi.waitFor(() => expect(ids).toHaveLength(2));
  if (how === "reconnect") await f.reconnect();
  else {
    f.session.interrupt();
    await vi.waitFor(() => expect(f.raw.join(" ")).toContain("/message/" + ids[0]));
  }
  f.send("session.inbox.delivered", { inboxID: ids[1] });
  await vi.waitFor(() => expect(f.raw.join(" ")).toContain("session.inbox.delivered"));
  const taken = () => f.events.filter((e) => e.type === "message-taken").map((e) => e.key);
  expect(taken()).toEqual([]);
  const row = { id: ids[0], type: "user", sessionID: "ses_a" };
  held.resolve(Response.json({ data: how === "stop" ? row : [row, { id: f.id(), type: "user" }] }));
  await vi.waitFor(() => expect(taken()).toEqual(["one", "two"]));
  if (how === "stop") f.send("session.execution.interrupted", { reason: "user" });
  else f.send("session.execution.succeeded");
  await vi.waitFor(() => expect(f.events.at(-1)?.type).toBe("turn-ended"));
  await f.session.close();
});

test("stop has room for interruption and cancellation alongside other calls and refusals", async () => {
  const interrupt = pendingReply();
  const waiting: ReturnType<typeof pendingReply>[] = [];
  const paths: string[] = [];
  let pending = "";
  const f = transport({
    route(path, init) {
      paths.push(path);
      const id = steerId(path, init);
      if (id) return steerReply((pending = id));
      if (path.includes("/interrupt?")) return interrupt.promise;
      if (path.startsWith("/waiting") || path.endsWith("/reply")) {
        const p = pendingReply();
        waiting.push(p);
        return p.promise;
      }
      if (path.endsWith("/message/" + pending)) return Response.json({}, { status: 404 });
      if (path.endsWith("/inbox")) return Response.json({ data: [] });
    },
  });
  await f.session.startTurn("start");
  f.begin();
  f.session.steer("a", "more", []);
  for (let i = 0; i < 8; i++) f.send("permission.asked", { ...permission, id: "per_" + i });
  await vi.waitFor(() => expect(f.events.filter((e) => e.type === "request")).toHaveLength(8));
  const busy = Array.from({ length: 8 }, (_, i) => f.http.get("/waiting" + i));
  f.session.interrupt();
  expect(paths).toContain("/session/ses_a/interrupt?resume=false");
  await vi.waitFor(() => expect(paths).toContain("/session/ses_a/inbox/" + pending));
  interrupt.resolve(Response.json({ interrupted: true }));
  expect(waiting.length).toBeLessThanOrEqual(14);
  for (const p of waiting.splice(0, 8)) p.resolve(Response.json({}));
  await Promise.all(busy);
  await vi.waitFor(() => expect(waiting).toHaveLength(8));
  for (const p of waiting) p.resolve(new Response(null, { status: 204 }));
  f.send("session.execution.interrupted", { reason: "user" });
  await vi.waitFor(() => expect(f.events.at(-1)).toMatchObject({ outcome: "interrupted" }));
  expect(f.close).not.toHaveBeenCalled();
  await f.session.close();
});

test("history sets the durable mark, skips replay and preserves a different buffered compaction", async () => {
  const page = pendingReply();
  const f = transport({ page: () => page.promise });
  await f.session.startTurn("start");
  f.begin();
  await f.reconnect();
  const compaction = (id: string, seq: number) => {
    for (const phase of ["started", "ended"])
      f.send(
        "session.compaction." + phase,
        { inputID: id, reason: "auto" },
        { id: "evt_" + seq, created: seq, durable: { seq: seq++ } },
      );
  };
  compaction("msg_b", 12);
  await vi.waitFor(() => expect(f.raw.join(" ")).toContain("session.compaction.ended"));
  page.resolve(
    Response.json({
      data: [
        {
          id: "msg_a",
          type: "compaction",
          reason: "auto",
          status: "completed",
          durable: { seq: 11 },
        },
        { id: f.id(), type: "user" },
      ],
    }),
  );
  await vi.waitFor(() => expect(f.events.some((e) => e.type === "item-changed")).toBe(true));
  compaction("msg_a", 10);
  compaction("msg_b", 12);
  compaction("msg_old", 8);
  f.send("session.execution.succeeded");
  await vi.waitFor(() => expect(f.events.at(-1)?.type).toBe("turn-ended"));
  const added = f.events.filter((e) => e.type === "item-added");
  expect(added).toHaveLength(2);
  expect(f.events.filter((e) => e.type === "item-changed").map((e) => e.key)).toEqual(
    added.map((e) => e.key),
  );
  await f.session.close();
});

test("recovered compactions recognise live replay by id and older durable events without ids", async () => {
  const f = transport({
    page: (id) =>
      Response.json({
        data: [
          {
            type: "compaction",
            id: "msg_a",
            status: "completed",
            reason: "auto",
            durable: { seq: 10 },
          },
          { type: "user", id },
        ],
      }),
  });
  await f.session.startTurn("start");
  f.begin();
  await f.reconnect();
  await vi.waitFor(() => expect(f.events.some((e) => e.type === "item-changed")).toBe(true));
  f.send(
    "session.compaction.started",
    { reason: "auto" },
    { id: "old", created: 1, durable: { seq: 9 } },
  );
  f.send(
    "session.compaction.ended",
    { reason: "auto" },
    { id: "old2", created: 2, durable: { seq: 10 } },
  );
  f.send("session.compaction.started", { reason: "auto", inputID: "msg_a" });
  f.send("session.compaction.ended", { reason: "auto", inputID: "msg_a" });
  f.send("session.execution.succeeded");
  await vi.waitFor(() => expect(f.events.at(-1)?.type).toBe("turn-ended"));
  expect(f.events.filter((e) => e.type === "item-added")).toHaveLength(1);
  await f.session.close();
});

test("a command removed during lookup is submitted literally", async () => {
  let listed = true;
  const held = pendingReply();
  const f = transport({
    route(path) {
      if (path === "/command") return Response.json({ data: listed ? [{ name: "old" }] : [] });
      if (path === "/config") return held.promise;
      if (path.endsWith("/inbox")) return Response.json({ data: [] });
    },
  });
  const starting = f.session.startTurn("/old keep");
  await vi.waitFor(() => expect(f.raw.join(" ")).toContain("/api/config"));
  listed = false;
  f.send("command.updated");
  await vi.waitFor(() => expect(f.events.at(-1)).toMatchObject({ commands: [] }));
  held.resolve(Response.json([]));
  await starting;
  expect(f.paths).toContain("/session/ses_a/prompt");
  expect(f.raw.join(" ")).toContain("/old keep");
  f.begin();
  f.send("session.execution.succeeded");
  await vi.waitFor(() => expect(f.events.at(-1)?.type).toBe("turn-ended"));
  await f.session.close();
});

test.each(["blocked", "refresh", "reconnect"])(
  "a newly registered steered command waits for %s",
  async (how) => {
    const refresh = pendingReply(),
      first = pendingReply();
    const sent: string[] = [];
    let reads = 0;
    const f = transport({
      route(path, init) {
        if (path === "/command")
          return ++reads === 1 ? Response.json({ data: [] }) : refresh.promise;
        const id = steerId(path, init);
        if (id) {
          sent.push(id);
          return sent.length === 1 && how === "blocked" ? first.promise : steerReply(id);
        }
      },
    });
    await f.session.startTurn("start");
    f.begin();
    if (how === "blocked") {
      f.session.steer("first", "hello", []);
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      f.session.steer("cmd", "/new", []);
    }
    if (how === "reconnect") await f.reconnect();
    else f.send("command.updated");
    await vi.waitFor(() => expect(reads).toBe(2));
    if (how !== "blocked") f.session.steer("cmd", "/new", []);
    refresh.resolve(Response.json({ data: [{ name: "new" }] }));
    await vi.waitFor(() => expect(f.events.at(-1)).toMatchObject({ commands: [{ name: "new" }] }));
    if (how === "blocked") {
      first.resolve(steerReply(sent[0]));
      f.send("session.inbox.delivered", { inboxID: sent[0] });
    }
    f.session.steer("end", "end", []);
    await vi.waitFor(() => expect(sent.length).toBeGreaterThan(how === "blocked" ? 1 : 0));
    expect(f.raw.join(" ")).not.toContain("/new");
    f.send("session.inbox.delivered", { inboxID: sent.at(-1) });
    f.send("session.execution.succeeded");
    await vi.waitFor(() => expect(f.events.at(-1)?.type).toBe("turn-ended"));
    await f.session.close();
  },
);

function imageInput(cleanup: (fn: () => void) => void) {
  const dir = mkdtempSync(join(tmpdir(), "png-"));
  cleanup(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "a.png");
  writeFileSync(path, Buffer.from("89504e470d0a1a0a", "hex"));
  return { kind: "image", path, mediaType: "image/png", name: "a.png", size: 8 } as const;
}

test("an earlier unresolved text-only switch still blocks images after a later refusal", async ({
  onTestFinished,
}) => {
  const held = pendingReply();
  const f = switching((id) => (id === "two" ? held.promise : Response.json({}, { status: 400 })));
  await f.session.startTurn("start");
  f.begin();
  expect(await f.session.setModel("p/one", null)).toMatchObject({ outcome: "refused" });
  const first = f.session.setModel("p/two", null);
  await vi.waitFor(() => expect(f.sent).toEqual(["one", "two"]));
  f.clock.advance(10000);
  expect(await f.session.setModel("p/one", "high")).toMatchObject({ outcome: "refused" });
  f.session.steer("image", "", [imageInput(onTestFinished)]);
  await new Promise<void>((resolve) => setImmediate(resolve));
  held.resolve(new Response(null, { status: 204 }));
  await first;
  await f.session.close();
  expect(f.paths.filter((path) => path.endsWith("/prompt"))).toHaveLength(1);
});

test("an image turn refuses switching to a text-only model before selection", async ({
  onTestFinished,
}) => {
  const f = switching(() => new Response(null, { status: 204 }));
  await f.session.startTurn("start", [imageInput(onTestFinished)]);
  f.begin();
  expect(await f.session.setModel("p/two", null)).toMatchObject({ outcome: "refused" });
  expect(f.sent).toEqual([]);
  f.send("session.execution.succeeded");
  await vi.waitFor(() => expect(f.events.at(-1)?.type).toBe("turn-ended"));
  await f.session.close();
});

test("reset selects the configured default level and verifies the model id", async () => {
  let selected: unknown;
  let different = false;
  const f = transport({
    route(path, init) {
      if (path === "/config")
        return Response.json([
          { info: { model: { providerID: "p", model: "one", variant: "high" } } },
        ]);
      if (path === "/model") return Response.json({ data: [example, plain] });
      if (path === "/model/default") return Response.json({ data: example });
      if (path.endsWith("/model")) {
        selected = JSON.parse(init.body as string).model;
        return new Response(null, { status: 204 });
      }
      if (path === "/session/ses_a")
        return Response.json({
          data: {
            id: "ses_a",
            model: different ? { id: "two", providerID: "p", variant: "high" } : selected,
          },
        });
    },
  });
  await f.session.startTurn("hello");
  f.begin();
  expect(await f.session.setModel("p/two", "high")).toMatchObject({ outcome: "refused" });
  expect(selected).toBeUndefined();
  expect(await f.session.setModel(null, null)).toMatchObject({ outcome: "switched" });
  expect(selected).toEqual({ providerID: "p", id: "one", variant: "high" });
  different = true;
  expect(await f.session.setModel("p/one", "high")).toMatchObject({ outcome: "failed" });
  await f.session.close();
});

test("resume clears only Whaleshark steers and verifies the remaining inbox before prompting", async () => {
  const owned = "msg_ws_" + "a".repeat(32) + "_1";
  const foreign = { id: "msg_else", sessionID: "ses_a" };
  const calls: string[] = [];
  let swept = false;
  const f = transport({
    reference: "ses_a",
    route(path, init) {
      calls.push(path);
      if (path === "/session/ses_a" && init.method === "GET")
        return Response.json({ data: { id: "ses_a", location: { directory: "/project" } } });
      if (path.endsWith("/inbox"))
        return Response.json({ data: swept ? [foreign] : [foreign, { ...foreign, id: owned }] });
      if (path.endsWith("/inbox/" + owned) && init.method === "DELETE") swept = true;
    },
  });
  await f.session.startTurn("start");
  expect(calls.filter((p) => p.includes("/inbox") || p.endsWith("/prompt"))).toEqual([
    "/session/ses_a/inbox",
    "/session/ses_a/inbox/" + owned,
    "/session/ses_a/inbox",
    "/session/ses_a/prompt",
  ]);
  f.begin();
  f.send("session.execution.succeeded");
  await vi.waitFor(() => expect(f.events.at(-1)?.type).toBe("turn-ended"));
  await f.session.close();
});

test("context reads coalesce and the outstanding snapshot survives stop", async () => {
  const reads: ReturnType<typeof pendingReply>[] = [];
  const f = transport({
    route(path) {
      if (path.endsWith("/context/usage")) {
        const p = pendingReply();
        reads.push(p);
        return p.promise;
      }
    },
  });
  await f.session.startTurn("start");
  f.begin();
  for (let i = 0; i < 6; i++) f.send("session.usage.updated");
  await vi.waitFor(() =>
    expect(f.raw.filter((s) => s.includes("session.usage.updated"))).toHaveLength(6),
  );
  expect(reads).toHaveLength(1);
  const context = (n: number) =>
    Response.json({
      data: { sessionID: "ses_a", throughSeq: n, window: { measured: n, limit: 50 } },
    });
  reads[0].resolve(context(1));
  await vi.waitFor(() => expect(reads).toHaveLength(2));
  f.session.interrupt();
  f.send("session.execution.interrupted", { reason: "user" });
  await vi.waitFor(() => expect(f.raw.join(" ")).toContain("session.execution.interrupted"));
  reads[1].resolve(context(2));
  await vi.waitFor(() => expect(f.events.at(-1)).toMatchObject({ outcome: "interrupted" }));
  expect(f.events.filter((e) => e.type === "context").map((e) => e.used)).toEqual([1, 2]);
  await f.session.close();
});

test("attachment input and history keep data URLs and file names out of raw logs", async () => {
  const { http, raw } = setup();
  const files = [{ uri: "data:image/png;base64,aW1hZ2U=", name: "private-photo.png" }];
  vi.stubGlobal("fetch", () => Response.json({ data: [{ type: "user", files }] }));
  await http.post("/session/ses_a/prompt", { id: "msg_a", files });
  expect(raw.join(" ")).not.toContain("private-photo.png");
  await http.get("/session/ses_a/message?order=desc");
  expect(raw.join(" ")).not.toContain("aW1hZ2U=");
});

test("an automatic compaction with a distinct id may share a timestamp with history", async () => {
  const page = pendingReply();
  const f = transport({ page: () => page.promise });
  await f.session.startTurn("start");
  f.begin();
  await f.reconnect();
  f.send(
    "session.compaction.started",
    { inputID: "msg_b", reason: "auto" },
    { id: "other", created: 12 },
  );
  f.send("session.compaction.ended", { reason: "auto" });
  await vi.waitFor(() => expect(f.raw.join(" ")).toContain("session.compaction.ended"));
  page.resolve(
    Response.json({
      data: [
        { id: "msg_a", type: "compaction", time: { created: 12 }, status: "completed" },
        { id: f.id(), type: "user" },
      ],
    }),
  );
  f.send("session.execution.succeeded");
  await vi.waitFor(() => expect(f.events.at(-1)?.type).toBe("turn-ended"));
  expect(f.events.filter((e) => e.type === "item-changed").map((e) => e.content)).toMatchObject([
    { status: "done" },
    { status: "done" },
  ]);
  await f.session.close();
});

test("session calls queue within a bound and close releases every waiter", async () => {
  const { http, clock } = setup();
  http.reserveSessionCalls();
  const fetch = vi.fn(
    (_url: string, init: RequestInit) =>
      new Promise<Response>((_, reject) =>
        init.signal?.addEventListener("abort", () => reject(new Error())),
      ),
  );
  vi.stubGlobal("fetch", fetch);
  const work = Array.from({ length: 28 }, () => http.get("/model"));
  expect(fetch).toHaveBeenCalledTimes(12);
  await expect(http.get("/model")).rejects.toThrow("too many");
  http.close();
  expect((await Promise.allSettled(work)).every((r) => r.status === "rejected")).toBe(true);
  expect(clock.pending).toBe(0);
});

test.each(["session.step.failed", "session.execution.failed"])(
  "logs only bounded diagnostic fields for %s",
  async (type) => {
    const f = transport();
    const error = {
      type: "provider.invalid-request",
      status: 400,
      message: "private",
      response: "private",
      extra: "private",
    };
    for (const value of [
      error,
      { ...error, response: undefined },
      { ...error, type: "a".repeat(64) },
      { ...error, type: "a".repeat(65), status: "400" },
      { ...error, type: "bad value", status: null },
    ])
      f.send(type, { error: value });
    await vi.waitFor(() =>
      expect(f.raw.filter((line) => line.startsWith("OpenCode " + type))).toEqual([
        "OpenCode " + type + " type=provider.invalid-request status=400",
        "OpenCode " + type + " type=provider.invalid-request status=400",
        "OpenCode " + type + " type=" + "a".repeat(64) + " status=400",
        "OpenCode " + type,
        "OpenCode " + type,
      ]),
    );
    expect(f.raw.join(" ")).not.toContain("private");
    await f.session.close();
  },
);

test("an overflowing numeric status stays out of OpenCode diagnostics", async () => {
  const f = transport();
  vi.spyOn(f.http, "parse").mockReturnValueOnce(
    JSON.parse(
      '{"type":"session.step.failed","data":{"error":{"status":1e999,"type":"provider"}}}',
    ),
  );
  f.send("session.step.failed");
  await vi.waitFor(() => expect(f.raw).toContain("OpenCode session.step.failed type=provider"));
  expect(f.raw.join(" ")).not.toContain("Infinity");
  await f.session.close();
});

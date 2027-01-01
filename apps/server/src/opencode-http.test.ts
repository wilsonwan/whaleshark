import { DatabaseSync } from "node:sqlite";
import { FolderApprovals } from "./folder-approvals.ts";
import { plainText } from "./clean-text.ts";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import type { PermissionMode } from "@whaleshark/protocol";
import { afterEach, expect, test, vi } from "vite-plus/test";
import type { AdapterEvent, AdapterOpenOptions } from "./adapter.ts";
import { lostTouch, maxEventBytes, OpenCodeHttp, readEvents } from "./opencode-http.ts";
import { lateModelsMs, loadingMs } from "./opencode-models.ts";
import { OpenCodeSession } from "./opencode.ts";
import { OpenCodeMcp, configured, registration, toolActions } from "./opencode-mcp.ts";
import { idleConfig } from "./opencode-process.ts";
import { effect } from "./opencode-stand-in-scripts.ts";
import type { Rule } from "./opencode-permissions.ts";
import { MemoryProcesses, TestClock } from "./test-sessions.ts";

afterEach(() => vi.unstubAllGlobals());

const waitFor: typeof vi.waitFor = (callback, options) =>
  vi.waitFor(callback, {
    interval: 1,
    ...(typeof options === "number" ? { timeout: options } : options),
  });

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

const origin = "http://127.0.0.1:40001";
function setup() {
  const raw: string[] = [],
    drops: string[] = [],
    logs: string[] = [];
  const events: AdapterEvent[] = [];
  const points: AdapterEvent[] = [];
  const clock = new TestClock();
  const open: AdapterOpenOptions = {
    clean: plainText,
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
    report: (event) => (event.type === "point" ? points : events).push(event),
  };
  const password = randomBytes(32).toString("base64url");
  const credential = Buffer.from("opencode:" + password).toString("base64");
  const http = new OpenCodeHttp(origin, password, open, clock);
  return { http, open, clock, raw, drops, logs, events, points, password, credential };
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
  await waitFor(() => expect(cancel).toHaveBeenCalled());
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
  const session = new OpenCodeSession(
    open,
    { http, events: input, process: { close, exited: false } },
    clock,
  );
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
  await waitFor(() => expect(logs.length).toBe(1));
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

test("a failed resume keeps the reference and never sends a prompt", async () => {
  const { http, open, events, clock } = setup();
  const close = vi.fn(async () => {});
  const input = new ReadableStream<Uint8Array>();
  const session = new OpenCodeSession(
    { ...open, reference: "ses_known" },
    { http, events: input, process: { close, exited: false } },
    clock,
  );
  const fetch = vi.fn(() => Response.json({ message: "Store unavailable" }, { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  await session.startTurn("test");
  expect(events).toEqual([{ type: "turn-ended", outcome: "failed", error: "Store unavailable" }]);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(close).toHaveBeenCalled();
});

test.each([404, 204])(
  "an unconfirmed move (%i) keeps the conversation and sends no prompt",
  async (status) => {
    const f = transport({
      reference: "ses_a",
      movedFrom: (path) => path === "/old",
      route(path, init) {
        if (path === "/session/ses_a" && init.method === "GET")
          return Response.json({ data: { id: "ses_a", location: { directory: "/old" } } });
        if (path === "/session/ses_a/move") return new Response(null, { status });
      },
    });
    await f.session.startTurn("continue");
    expect(f.events).toEqual([
      {
        type: "turn-ended",
        outcome: "failed",
        error: "OpenCode could not move the conversation. Try again.",
      },
    ]);
    expect(f.id()).toBe("");
    await f.session.close();
  },
);

test("a copy made after a move changes only the fork's folder", async () => {
  const f = transport({
    copyOf: { reference: "ses_source" },
    movedFrom: (path) => path === "/old",
    route(path, init) {
      if (path === "/session/ses_source/fork")
        return Response.json({ data: { id: "ses_a", location: { directory: "/old" } } });
      if (path === "/session/ses_a" && init.method === "GET")
        return Response.json({ data: { id: "ses_a", location: { directory: "/project" } } });
      if (path.endsWith("/inbox")) return Response.json({ data: [] });
    },
  });
  await f.session.startTurn("aside");
  expect(f.paths.filter((path) => path.endsWith("/move"))).toEqual(["/session/ses_a/move"]);
  expect(f.events[0]).toEqual({ type: "reference", reference: "ses_a" });
  f.begin();
  f.send("session.execution.succeeded");
  await waitFor(() => expect(f.events.at(-1)).toMatchObject({ outcome: "done" }));
  await f.session.close();
});

test("a copy is forked from the saved session, gets the rules of its mode and its own reference", async () => {
  const calls: string[] = [];
  let forked: unknown;
  const f = transport({
    copyOf: { reference: "ses_source", upTo: { before: "msg_third" } },
    route(path, init) {
      if (path.endsWith("/fork")) forked = JSON.parse(init.body as string);
      if (path.startsWith("/session/")) calls.push(init.method + " " + path);
      if (path === "/config") return Response.json([]);
      if (path === "/session/ses_source/fork")
        return Response.json({ data: { id: "ses_a", location: { directory: "/project" } } });
      if (path.endsWith("/inbox")) return Response.json({ data: [] });
    },
  });
  await f.session.startTurn("aside");
  f.begin();
  f.send("session.execution.succeeded");
  await waitFor(() => expect(f.events.at(-1)).toMatchObject({ outcome: "done" }));
  expect(calls.slice(0, 2)).toEqual(["POST /session/ses_source/fork", "PATCH /session/ses_a"]);
  expect(calls.filter((call) => call.includes("ses_source"))).toHaveLength(1);
  expect(forked).toEqual({ before: "msg_third" });
  expect(f.points).toEqual([{ type: "point", point: { before: f.id() } }]);
  expect(f.events[0]).toEqual({ type: "reference", reference: "ses_a" });
  await f.session.close();
});

test.each([
  ["cannot find", 404, { message: "Unknown session" }, "conversation-gone"],
  [
    "answers with itself",
    200,
    { data: { id: "ses_source", location: { directory: "/project" } } },
    "turn-ended",
  ],
])("a copy of a session OpenCode %s sends no prompt", async (_, status, body, type) => {
  const f = transport({
    copyOf: { reference: "ses_source" },
    route: (path) =>
      path === "/session/ses_source/fork" ? Response.json(body, { status }) : undefined,
  });
  await f.session.startTurn("aside");
  await waitFor(() => expect(f.events.at(-1)?.type).toBe(type));
  expect(f.paths.filter((path) => path.endsWith("/prompt"))).toEqual([]);
  await f.session.close();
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
    offerFolder?: AdapterOpenOptions["offerFolder"];
    movedFrom?: (folder: string) => boolean;
    copyOf?: AdapterOpenOptions["copyOf"];
    tools?: AdapterOpenOptions["tools"];
    route?: (path: string, init: RequestInit) => Response | Promise<Response> | undefined;
    prompt?: () => Response | Promise<Response>;
    request?: () => Response | Promise<Response>;
    pending?: (path: string) => unknown[];
    page?: (id: string, page: number) => Response | Promise<Response>;
    close?: (session: OpenCodeSession) => void | Promise<void>;
    exited?: boolean;
  } = {},
) {
  const state = setup();
  const { open, clock, http } = state;
  let active = channel();
  let id = "";
  const paths: string[] = [];
  let pages = 0;
  let session!: OpenCodeSession;
  const close = vi.fn(async () => {
    if (options.close) await options.close(session);
    else active.disconnect();
  });
  session = new OpenCodeSession(
    {
      ...open,
      offerFolder: options.offerFolder,
      ...(options.movedFrom && { movedFrom: options.movedFrom }),
      reference: options.reference,
      copyOf: options.copyOf,
      tools: options.tools,
    },
    { http, events: active.input, process: { close, exited: options.exited ?? false } },
    clock,
  );
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    const path = url.slice(origin.length + 4);
    const custom = options.route?.(path, init);
    if (custom) return custom;
    if (path === "/command" || path.startsWith("/session?")) return Response.json({ data: [] });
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
    await waitFor(() => expect(pages).toBeGreaterThan(0));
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
    disconnect: () => active.disconnect(),
    id: () => id,
    pages: () => pages,
  };
}

const livePart = { assistantMessageID: "msg_current", ordinal: 0 };

function grant() {
  return {
    url: "http://127.0.0.1:40102/mcp",
    token: randomBytes(32).toString("base64url"),
    preAllowed: ["show_message", "terminal_read"],
    servers: [],
    release: vi.fn(),
  };
}

function preparingTools() {
  const tools = grant();
  const requests: (Rule[] | "prompt")[] = [];
  const state = {
    puts: 0,
    config: [] as unknown[],
    hold: undefined as ReturnType<typeof pendingReply> | undefined,
  };
  const connection = transport({
    tools,
    route(path, init) {
      if (path === "/mcp")
        return Response.json({
          data: state.puts ? [{ name: "whaleshark", status: { status: "connected" } }] : [],
        });
      if (path === "/config") return Response.json(state.config);
      if (init.method === "PUT") {
        state.puts++;
        return new Response(null, { status: 204 });
      }
      if (path === "/session" || init.method === "PATCH") {
        requests.push((JSON.parse(init.body as string) as { permissions: Rule[] }).permissions);
        if (state.hold) return state.hold.promise;
      }
      if (path.endsWith("/prompt")) requests.push("prompt");
      return;
    },
  });
  const finish = async () => {
    connection.begin();
    connection.send("session.execution.succeeded");
    await waitFor(() => expect(connection.events.at(-1)?.type).toBe("turn-ended"));
  };
  return { ...connection, tools, state, requests, finish };
}

const askAll = [
  { action: "*", resource: "*", effect: "ask" },
  { action: "subagent", resource: "*", effect: "deny" },
];
const withTools = [
  ...askAll,
  ...["whaleshark_show_message", "whaleshark_terminal_read"].map((action) => ({
    action,
    resource: "*",
    effect: "allow",
  })),
];

test.each([
  ["whaleshark.other", false],
  ["whaleshark", true],
] as const)("an empty runtime list does not hide configured %s", async (name, disabled) => {
  const { session, state, requests, tools, events, finish } = preparingTools();
  state.config = [{ type: "document", info: { mcp: { servers: { [name]: { disabled } } } } }];
  await session.setMode("ask");
  for (const text of ["first", "next"]) {
    await session.startTurn(text);
    await finish();
  }
  expect(state.puts).toBe(0);
  expect(tools.release).toHaveBeenCalledOnce();
  expect(requests).toEqual([askAll, "prompt", askAll, "prompt"]);
  expect(events.filter((event) => event.type === "item-added")).toMatchObject([
    {
      content: {
        kind: "notice",
        text: "OpenCode did not take Whaleshark's tools in this session. A server named whaleshark is already configured.",
      },
    },
  ]);
  await session.close();
});

test("a configured clash discovered only in the next rules document ends the grant", async () => {
  const { session, state, requests, tools, events, finish } = preparingTools();
  await session.setMode("ask");
  await session.startTurn("first");
  await finish();
  state.config = [
    { type: "document", info: { mcp: { servers: { "whaleshark.other": { disabled: true } } } } },
  ];
  await session.startTurn("next");
  await finish();
  expect(state.puts).toBe(1);
  expect(tools.release).toHaveBeenCalledOnce();
  expect(requests).toEqual([withTools, "prompt", askAll, "prompt"]);
  expect(events.filter((event) => event.type === "item-added")).toMatchObject([
    { content: { kind: "notice", text: "OpenCode dropped Whaleshark's tools in this session." } },
  ]);
  await session.close();
});

test("shutdown during a held permissions patch removes the allows before the prompt", async () => {
  const { session, state, requests, tools, send, finish } = preparingTools();
  await session.setMode("ask");
  await session.startTurn("first");
  await finish();
  requests.length = 0;
  const held = (state.hold = pendingReply());
  const next = session.startTurn("next");
  await waitFor(() => expect(requests).toEqual([withTools]));
  send("location.shutdown", {});
  await waitFor(() => expect(tools.release).toHaveBeenCalledOnce());
  state.hold = undefined;
  held.resolve(new Response(null, { status: 204 }));
  await next;
  expect(requests).toEqual([withTools, askAll, "prompt"]);
  await finish();
  await session.close();
});

test("an interrupt before preparation keeps the grant for the next turn", async () => {
  const { session, state, requests, tools, finish } = preparingTools();
  await session.setMode("ask");
  const first = session.startTurn("stopped");
  session.interrupt();
  await first;
  expect(state.puts).toBe(0);
  expect(requests).toEqual([]);
  expect(tools.release).not.toHaveBeenCalled();
  await session.startTurn("next");
  await finish();
  expect(state.puts).toBe(1);
  expect(requests).toEqual([withTools, "prompt"]);
  await session.close();
});

test("stderr marks withheld lines and does not print either piece of a split token", () => {
  const { http, raw } = setup();
  const { token } = grant();
  http.protect(token);
  http.stderr("stderr: first " + token.slice(0, 19));
  http.stderr("stderr: " + token.slice(19) + "!");
  http.stderr("stderr: \\u0041");
  http.stderr("stderr: ordinary.");
  expect(raw).toEqual([
    ...Array(3).fill("stderr: (a line was withheld to protect credentials)"),
    "stderr: ordinary.",
  ]);
});

test("the private PUT is authenticated separately and a pending registration shares one 30 second deadline", async () => {
  const { http, raw, logs, clock, open, credential, events } = setup();
  const tools = grant();

  const mcp = new OpenCodeMcp(tools, open, clock);
  let sent = false;
  let polls = 0;
  const reply = pendingReply();
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    if (url.endsWith("/config")) return Response.json([]);
    if (url.endsWith("/mcp")) {
      if (!sent) return Response.json({ data: [] });
      polls++;
      return polls === 1
        ? Response.json({ data: [{ name: "whaleshark", status: { status: "pending" } }] })
        : reply.promise;
    }
    sent =
      url === origin + "/api/experimental/mcp/whaleshark" &&
      init.method === "PUT" &&
      init.redirect === "manual" &&
      new Headers(init.headers).get("Authorization") === "Basic " + credential &&
      JSON.stringify(JSON.parse(init.body as string)) ===
        JSON.stringify({
          config: {
            type: "remote",
            url: tools.url,
            oauth: false,
            protocol: "legacy",
            headers: { Authorization: `Bearer ${tools.token}` },
          },
        });
    return new Response(null, { status: 204 });
  });
  const pending = mcp.check(http);
  await waitFor(() => expect(polls).toBe(1));
  clock.advance(100);
  await waitFor(() => expect(polls).toBe(2));
  clock.advance(29899);
  expect(tools.release).not.toHaveBeenCalled();
  clock.advance(1);
  expect(tools.release).toHaveBeenCalledTimes(1);
  reply.resolve(Response.json({ data: [{ name: "whaleshark", status: { status: "connected" } }] }));
  await pending;
  await mcp.check(http);
  mcp.notify();
  mcp.notify();
  mcp.close();
  expect(mcp.actions).toEqual([]);
  expect(events).toHaveLength(1);
  expect(logs).toHaveLength(1);
  expect(tools.release).toHaveBeenCalledTimes(1);
  expect(raw.filter((line) => line.includes("PUT"))).toEqual([
    "OpenCode PUT /api/experimental/mcp/whaleshark ",
  ]);
  expect(JSON.stringify([raw, logs, events]).includes(tools.token)).toBe(false);
  expect(clock.pending).toBe(0);
});

test("only a distinct token and the supplied loopback MCP path can reach the registration route", async () => {
  const { http, password, raw } = setup();
  const { token, url } = grant();
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  for (const address of [
    "http://localhost:42/mcp",
    "http://127.0.0.1:65536/mcp",
    url + "/extra",
    url + "?other",
    url.replace("http:", "https:"),
  ])
    await expect(http.register(address, token, new AbortController().signal)).rejects.toThrow(
      "Invalid",
    );
  for (const bearer of ["invalid", password, token + "x"])
    await expect(http.register(url, bearer, new AbortController().signal)).rejects.toThrow(
      "Invalid",
    );
  expect(fetch).not.toHaveBeenCalled();
  expect(raw).toEqual([]);
});

test.each(["close", "exit"])(
  "%s releases a pending handover and ignores a late 204",
  async (ending) => {
    const tools = grant();
    const reply = pendingReply();
    let started = false;
    const { session, paths, events } = transport({
      tools,
      route: (path, init) => {
        if (path === "/config") return Response.json([]);
        if (path === "/mcp") return Response.json({ data: [] });
        if (init.method === "PUT") {
          started = true;
          return reply.promise;
        }
        return;
      },
    });
    const turn = session.startTurn("not submitted");
    await waitFor(() => expect(started).toBe(true));
    const closed = ending === "close" ? session.close() : session.exited({ code: 1, signal: null });
    expect(tools.release).toHaveBeenCalledOnce();
    reply.resolve(new Response(null, { status: 204 }));
    await turn;
    await closed;
    expect(paths).not.toContain("/session");
    expect(paths.some((p) => p.endsWith("/prompt"))).toBe(false);
    expect(events.some((e) => e.type === "item-added")).toBe(false);
  },
);

test.each([200, 302, 307, 308, 403, 503])(
  "a registration status of %i never forwards the grant or exposes peer text",
  async (status) => {
    const { http, open, clock, logs, raw, drops, events } = setup();
    const tools = grant();
    let puts = 0;
    const mcp = new OpenCodeMcp(tools, open, clock);
    vi.stubGlobal("fetch", (url: string) => {
      if (url.endsWith("/mcp")) return Response.json({ data: [] });
      if (url.endsWith("/config")) return Response.json([]);
      puts++;
      return Response.json(
        { message: "peer " + tools.token },
        { status, headers: { location: tools.url + "/elsewhere" } },
      );
    });
    await mcp.check(http);
    mcp.notify();
    await mcp.check(http);
    expect(puts).toBe(1);
    expect(tools.release).toHaveBeenCalledOnce();
    expect(mcp.actions).toEqual([]);
    for (const value of ["peer", tools.token, tools.url])
      expect(JSON.stringify([logs, raw, drops, events]).includes(value)).toBe(false);
  },
);

test("cold config, normalised server names, malformed status and ambiguous confirmations", () => {
  const server = (name: string) => ({ name, status: { status: "disabled" } });
  for (const name of [
    "whaleshark",
    "whaleshark_",
    "whaleshark_extra",
    "whaleshark.extra",
    "whaleshark/other",
    "whaleshark😄",
  ]) {
    expect(
      configured([
        { type: "document", info: { mcp: { servers: { [name]: { disabled: true } } } } },
      ]),
    ).toBe(true);
    expect(registration({ data: [server(name)] }, false)).toBe("clash");
  }
  expect(registration({ data: [server("whaleshark-alt"), server("other")] }, false)).toBe("absent");
  const row = { name: "whaleshark", status: { status: "connected" } };
  expect(registration({ data: [row, row] }, true)).toBe("clash");
  expect(registration({ data: [{ ...row, integrationID: "configured" }] }, true)).toBe("clash");
  for (const data of [null, {}, [{}], [server("x".repeat(1025))], [{ name: "other" }]])
    expect(() => registration({ data }, false)).toThrow();
  for (const config of [null, [{}], [{ type: "document", info: { mcp: { servers: [] } } }]])
    expect(() => configured(config)).toThrow();
  const existing = {
    mcp: { servers: { personal: { disabled: true } } },
    experimental: { other: true },
  };
  expect(JSON.parse(idleConfig(JSON.stringify(existing))!)).toEqual({
    ...existing,
    experimental: { other: true, location_idle_timeout: false },
  });
  expect(idleConfig("not JSON")).toBeUndefined();
});

test("only entire distinct catalogue names can produce an action", () => {
  const longest = "a".repeat(40);
  expect(toolActions([longest])).toEqual(["whaleshark_" + longest]);
  for (const names of [[""], ["a.b"], ["a*"], [longest + "x"], ["a", "a"], ["1x"], ["a-"], ["a\n"]])
    expect(() => toolActions(names)).toThrow();
});

test.each(["create", "resume", "no tools", "empty", "refused"])(
  "%s rebuilds ordered permissions at every mode switch and turn",
  async (kind) => {
    const tools =
      kind === "no tools"
        ? undefined
        : {
            ...grant(),
            preAllowed: kind === "empty" ? [] : ["show_message", "terminal_read", "ask_for_secret"],
            asksPerson: kind === "empty" ? [] : ["schedule_create"],
          };
    const allows =
      kind === "refused"
        ? []
        : [...(tools?.preAllowed ?? []), ...(tools?.asksPerson ?? [])].map((name) => ({
            action: "whaleshark_" + name,
            resource: "*",
            effect: "allow",
          }));
    const deny = { action: "whaleshark_terminal_read", resource: "*", effect: "deny" };
    const other = { action: "other_show_message", resource: "*", effect: "deny" };
    const configs = [
      { type: "document", info: { permissions: [deny] } },
      { type: "document", info: { agents: { build: { permissions: [other] } } } },
    ];
    const writes: Rule[][] = [];
    let puts = 0;
    let lists = 0;
    const { session, begin, send, events } = transport({
      tools,
      reference: kind === "create" ? undefined : "ses_a",
      route: (path, init) => {
        if (path === "/config") return Response.json(configs);
        if (path === "/mcp") {
          lists++;
          return Response.json({
            data: puts ? [{ name: "whaleshark", status: { status: "connected" } }] : [],
          });
        }
        if (init.method === "PUT") {
          puts++;
          return new Response(null, { status: kind === "refused" ? 400 : 204 });
        }
        if (path === "/session/ses_a" && init.method === "GET")
          return Response.json({
            data: {
              id: "ses_a",
              location: { directory: "/project" },
              permissions: [{ action: "stale", resource: "*", effect: "allow" }],
            },
          });
        if (path.endsWith("/inbox")) return Response.json({ data: [] });
        if (init.method === "PATCH" || path === "/session")
          writes.push((JSON.parse(init.body as string) as { permissions: Rule[] }).permissions);
        return;
      },
    });
    for (const mode of ["ask", "accept-edits", "full-access", "ask"] as const) {
      const initial = writes.length;
      await session.setMode(mode);
      await session.startTurn("test");
      begin();
      send("session.execution.succeeded");
      await waitFor(() => expect(events.at(-1)?.type).toBe("turn-ended"));
      events.length = 0;
      const edit =
        mode !== "accept-edits"
          ? []
          : [
              { action: "edit", resource: "*", effect: "allow" },
              ...["/*", "..", "../*", "*/../*", "*/..", "*:*", "~*", ".", ""].map((resource) => ({
                action: "edit",
                resource,
                effect: "ask",
              })),
            ];
      const expected =
        mode === "full-access"
          ? [{ action: "*", resource: "*", effect: "allow" }]
          : [...askAll, ...edit, ...allows, deny, other];
      expect(writes.slice(initial)).toEqual(initial ? [expected, expected] : [expected]);
      if (mode !== "full-access") {
        const rules = writes.at(-1)!;
        for (const name of ["show_message", "ask_for_secret", "schedule_create"])
          expect(effect(rules, "whaleshark_" + name, "*")).toBe(allows.length ? "allow" : "ask");
        for (const name of [
          "whaleshark_terminal_create",
          "whaleshark_terminal_send",
          "whaleshark_show_message_more",
          "another_show_message",
        ])
          expect(effect(rules, name, "*")).toBe("ask");
        expect(effect(rules, "whaleshark_terminal_read", "*")).toBe("deny");
      }
    }
    expect(puts).toBe(tools ? 1 : 0);
    expect(lists).toBe(!tools ? 0 : kind === "refused" ? 1 : 5);
    await session.close();
    if (tools) expect(tools.release).toHaveBeenCalledOnce();
  },
);

test("a revoked grant stays filtered through reconnect, history, errors and the last stderr line", async () => {
  const tools = grant();
  const { token } = tools;
  let puts = 0;
  const { session, http, begin, send, reconnect, events, raw, logs, drops } = transport({
    tools,
    route: (path, init) => {
      if (path === "/config") return Response.json([]);
      if (path === "/mcp")
        return Response.json({
          data: puts ? [{ name: "whaleshark", status: { status: "connected" } }] : [],
        });
      if (init.method === "PUT") {
        puts++;
        return new Response(null, { status: 204 });
      }
      if (path === "/failure")
        return Response.json({ message: "x".repeat(1990) + token }, { status: 400 });
      return;
    },
    page: (id) =>
      Response.json({
        data: [
          {
            type: "assistant",
            id: livePart.assistantMessageID,
            model: { id: "test", providerID: "test" },
            time: { created: 1 },
            content: [{ type: "text", text: token }],
          },
          { type: "user", id },
        ],
      }),
  });
  await session.startTurn("test");
  begin();
  send("location.shutdown", {});
  await waitFor(() => expect(tools.release).toHaveBeenCalledOnce());
  await reconnect();
  await waitFor(() => expect(events.at(-1)).toMatchObject({ content: { text: "[hidden]" } }));
  const escaped = Array.from(
    token,
    (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
  ).join("");
  http.stderr("stderr: " + escaped);
  http.stderr("stderr: " + token);
  expect(http.parse(`{"${escaped}":"${escaped}"}`)).toEqual({ "[hidden]": "[hidden]" });
  await expect(http.get("/failure")).rejects.toThrow("x".repeat(1990) + "[hidden]");
  send("session.execution.failed", { error: { type: "tool", message: token } });
  await waitFor(() => expect(events.at(-1)?.type).toBe("turn-ended"));
  await session.close();
  expect(puts).toBe(1);
  for (const part of [token.slice(0, 10), token.slice(10), escaped])
    expect(JSON.stringify([events, raw, logs, drops]).includes(part)).toBe(false);
});

test("a permission request is bounded as a whole and /config denials are not scrubbed", async () => {
  const { http, raw } = setup();
  const { token } = grant();
  http.protect(token);
  const deny = { effect: "deny", action: token, resource: "*" };
  const config = [{ type: "document", info: { permissions: [deny] } }];
  const fetch = vi.fn(() => Response.json(config));
  vi.stubGlobal("fetch", fetch);
  expect(await http.get("/config")).toEqual(config);
  const body = { permissions: [deny, { ...deny, resource: "é".repeat(maxEventBytes / 2) }] };
  await expect(http.post("/session", body)).rejects.toThrow("16 MiB");
  await expect(http.patch("/session/ses_a", body)).rejects.toThrow("16 MiB");
  expect(fetch).toHaveBeenCalledOnce();
  expect(raw.join("").includes(token)).toBe(false);
});

test.each(["session.idle", "session.execution.failed"])(
  "only the current enqueue admits events after the acknowledgement (%s)",
  async (end) => {
    const { session, send, begin, events, id } = transport();
    await session.startTurn("first");
    begin();
    const previous = id();
    send("session.execution.succeeded");
    await waitFor(() => expect(events.at(-1)?.type).toBe("turn-ended"));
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
    await waitFor(() => expect(events.at(-1)?.type).toBe("turn-ended"));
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
    await waitFor(() => expect(events.at(-1)?.type).toBe("turn-ended"));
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

test("an exit during the lost-touch wait is reported without a lost-touch turn end", async () => {
  const f = transport({
    route: (path) =>
      path === "/event" ? Promise.reject(new TypeError("fetch failed")) : undefined,
    close: async () => {},
  });
  await f.session.startTurn("test");
  f.begin();
  f.disconnect();
  await waitFor(() => expect(f.clock.pending).toBe(1));
  expect(f.close).not.toHaveBeenCalled();
  f.session.exited({ code: 1, signal: null });
  await waitFor(() =>
    expect(f.events.at(-1)).toMatchObject({ type: "exited", code: 1, signal: null }),
  );
  expect(f.events.filter((event) => event.type === "turn-ended")).toEqual([]);
  await waitFor(() => expect(f.close).toHaveBeenCalledOnce());
});

test.each([
  [false, [{ type: "turn-ended", outcome: "failed", error: lostTouch }]],
  [true, []],
])(
  "after the lost-touch wait the server closes, and its exit keeps lost touch unless it came by itself: %s",
  async (exited, ends) => {
    const f = transport({
      route: (path) =>
        path === "/event" ? Promise.reject(new TypeError("fetch failed")) : undefined,
      exited,
      close: async (session) => {
        session.exited({ code: 0, signal: null });
      },
    });
    await f.session.startTurn("test");
    f.begin();
    f.disconnect();
    await waitFor(() => expect(f.clock.pending).toBe(1));
    f.clock.advance(999);
    expect(f.close).not.toHaveBeenCalled();
    f.clock.advance(1);
    await waitFor(() => expect(f.close).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(f.events.at(-1)).toMatchObject({ type: "exited", code: 0, signal: null }),
    );
    expect(f.events.filter((event) => event.type === "turn-ended")).toEqual(ends);
  },
);

test("a wrong password closes the server without waiting for an exit", async () => {
  const f = transport({
    route: (path) => (path.endsWith("/prompt") ? Response.json({}, { status: 401 }) : undefined),
  });
  await f.session.startTurn("test");
  expect(f.close).toHaveBeenCalledOnce();
  expect(f.clock.pending).toBe(0);
  await waitFor(() =>
    expect(f.events.at(-1)).toMatchObject({ type: "turn-ended", outcome: "failed" }),
  );
  expect(f.events.filter((event) => event.type === "turn-ended")).toEqual([
    {
      type: "turn-ended",
      outcome: "failed",
      error: "OpenCode's server refused Whaleshark's password.",
    },
  ]);
});

test("a stopped turn ends as interrupted when the server closes after lost touch", async () => {
  const f = transport({
    route: (path) =>
      path === "/event" ? Promise.reject(new TypeError("fetch failed")) : undefined,
    close: async (session) => {
      session.exited({ code: 0, signal: null });
    },
  });
  await f.session.startTurn("test");
  f.begin();
  f.session.interrupt();
  await waitFor(() => expect(f.clock.pending).toBe(0));
  f.disconnect();
  await waitFor(() => expect(f.clock.pending).toBe(1));
  f.clock.advance(1000);
  await waitFor(() => expect(f.close).toHaveBeenCalledOnce());
  await waitFor(() =>
    expect(f.events.at(-1)).toMatchObject({ type: "exited", code: 0, signal: null }),
  );
  expect(f.events.filter((event) => event.type === "turn-ended")).toEqual([
    { type: "turn-ended", outcome: "interrupted" },
  ]);
  await f.session.close();
});

const permission = { id: "per_1", action: "shell", resources: ["cat notes.txt"] };
const form = { sessionID: "ses_a", id: "frm_1", fields: [{ key: "name", type: "string" }] };

async function shellApprovals(
  reply?: () => Response | Promise<Response>,
  pending?: (path: string) => unknown[],
  offerFolder?: AdapterOpenOptions["offerFolder"],
) {
  const f = transport({
    offerFolder,
    pending,
    page: (id) => Response.json({ data: [{ type: "user", id }] }),
    route: (path) => {
      if (path === "/config") return Response.json([]);
      if (path.endsWith("/reply")) return reply?.();
    },
  });
  await f.session.setMode("ask");
  const start = async () => {
    await f.session.startTurn("check");
    f.begin();
  };
  const finish = async (cancel = false) => {
    const ended = () => f.events.filter((event) => event.type === "turn-ended");
    const before = ended().length;
    if (cancel) f.send("session.execution.interrupted", { reason: "user" });
    else f.send("session.execution.succeeded");
    await waitFor(() => expect(ended()).toHaveLength(before + 1));
  };
  const part = (id: string) => ({ assistantMessageID: "msg_1", id: "call_" + id });
  const call = (id: string, input: object, name = "shell") => {
    f.send("session.tool.input.started", { ...part(id), name });
    f.send("session.tool.called", { ...part(id), input, executed: false });
  };
  const request = (id: string, ...resources: string[]) =>
    f.send("permission.asked", {
      ...permission,
      id,
      resources,
      source: { type: "tool", messageID: "msg_1", id: "call_" + id },
    });
  const ask = (id: string, ...resources: string[]) => {
    call(id, { command: resources.join("\n") });
    request(id, ...resources);
  };
  const requests = () => f.events.filter((event) => event.type === "request");
  const answer = (index: number, choice = "allow-session") =>
    f.session.answer(requests()[index].key, { kind: "approval", choice });
  await start();
  return { ...f, start, finish, ask, call, request, requests, answer };
}

test.each(["delivered", "failed", "switched", "cancelled", "withdrawn", "rejected after delivery"])(
  "a folder answer that is %s needs delivery and completion",
  async (outcome) => {
    const db = new DatabaseSync(":memory:");
    const store = new FolderApprovals(db, () => 1234);
    const scope = { project: "p", path: process.cwd(), agent: "opencode" };
    const f = await shellApprovals(
      () => (outcome === "failed" ? Response.json({}) : new Response(null, { status: 204 })),
      undefined,
      store.bind(scope, plainText, () => true),
    );
    try {
      f.ask("a", "npm test");
      await waitFor(() => expect(f.requests()).toHaveLength(1));
      const [first] = f.requests();
      expect(first.folderEligible?.()).toBe(true);
      expect(first.details).toMatchObject({ folderChoice: { words: "Exactly npm test" } });
      if (outcome === "withdrawn") {
        f.send("permission.replied", { requestID: "a", reply: "reject" });
        await waitFor(() => expect(first.folderEligible?.()).toBe(false));
      }
      f.answer(0, "allow-folder");
      expect(store.list()).toEqual([]);
      const repeat = outcome === "delivered" || outcome === "rejected after delivery";
      if (repeat) {
        await waitFor(() => expect(f.raw.join(" ")).toContain('a/reply {"decision":"once"}'));
        f.ask("repeat", "npm test");
      }
      if (outcome === "rejected after delivery") {
        f.send("permission.replied", { requestID: "a", reply: "reject" });
        f.ask("again", "npm test");
      }
      if (outcome === "switched") {
        await f.session.setMode("accept-edits");
        f.ask("again", "npm test");
      }
      if (outcome === "failed")
        await waitFor(() => expect(f.events.at(-1)).toMatchObject({ outcome: "failed" }));
      else await f.finish(outcome === "cancelled");
      if (repeat) expect(f.raw.join(" ")).toContain('repeat/reply {"decision":"once"}');
      if (outcome === "switched" || outcome === "rejected after delivery")
        expect(f.requests()).toHaveLength(2);
      if (outcome !== "delivered") {
        expect(store.list()).toEqual([]);
        return;
      }
      expect(store.list()).toMatchObject([
        { ...scope, rule: { command: "npm test", ordinaryArguments: false } },
      ]);
      await f.start();
      f.ask("b", "npm test");
      f.ask("c", "npm test -- extra");
      f.call("d", { command: "cd pkg && npm test" });
      f.request("d", "npm test");
      await waitFor(() => expect(f.requests()).toHaveLength(3));
      expect(f.requests().at(-1)?.details).not.toHaveProperty("folderChoice");
      expect(f.raw.join(" ")).toContain('b/reply {"decision":"once"}');
      store.revoke([store.list()[0].id]);
      f.ask("e", "npm test");
      await waitFor(() => expect(f.requests()).toHaveLength(4));
      await f.finish();
    } finally {
      await f.session.close();
      db.close();
    }
  },
);

test("only later requests match a delivered shell rule, across turns until a mode switch", async () => {
  const f = await shellApprovals();
  f.ask("a", "ls -la");
  f.ask("b", "ls src");
  await waitFor(() => expect(f.requests()).toHaveLength(2));
  f.answer(0);
  f.answer(1, "reject");
  await f.finish();
  await f.start();
  f.ask("c", "ls src");
  f.ask("d", "ls src", "ls other");
  f.ask("e", "ls | sort");
  f.ask("f", "lsother src");
  await waitFor(() => expect(f.requests()).toHaveLength(5));
  expect(f.raw.join(" ")).toContain('c/reply {"decision":"once"}');
  expect(f.raw.join(" ")).toContain('b/reply {"decision":"reject"}');
  await f.finish();
  expect(await f.session.setMode("accept-edits")).toMatchObject({ outcome: "switched" });
  await f.start();
  f.ask("g", "ls -la");
  await waitFor(() => expect(f.requests()).toHaveLength(6));
  await f.finish();
  await f.session.close();
});

test("a granted command asks again when the call does more than its resources say", async () => {
  const f = await shellApprovals();
  f.ask("a", "ls");
  f.ask("b", "npm test");
  await waitFor(() => expect(f.requests()).toHaveLength(2));
  f.answer(0);
  f.answer(1);
  await f.finish();
  await f.start();
  const partOnly = "This may show only a part of the command";
  const cases: [string, object, string, object][] = [
    [
      "c",
      { command: "PATH=./evil; ls" },
      "ls",
      { details: { subject: { command: "PATH=./evil; ls" } } },
    ],
    [
      "d",
      { command: "export PATH=.:$PATH; ls" },
      "ls",
      { details: { subject: { command: "export PATH=.:$PATH; ls" } } },
    ],
    [
      "e",
      { command: "cd pkg && npm test" },
      "npm test",
      { details: { subject: { command: "cd pkg && npm test" } } },
    ],
    [
      "f",
      { command: "npm test", workdir: "pkg" },
      "npm test",
      {
        more: "Runs in the folder named on this card",
        details: { reason: "Runs in the folder pkg" },
      },
    ],
  ];
  for (const [id, input, resource] of cases) {
    f.call(id, input);
    f.request(id, resource);
  }
  f.request("g", "ls");
  f.request("h", "ls");
  f.call("h", { command: "ls" });
  f.call("i", { code: "return tools.shell({ command: 'PATH=./evil; ls' })" }, "execute");
  f.request("i", "ls");
  await waitFor(() => expect(f.requests()).toHaveLength(9));
  const later = f.requests().slice(2);
  expect(later).toMatchObject([
    ...cases.map(([, , , shown]) => shown),
    ...["g", "h", "i"].map(() => ({ more: partOnly, details: { subject: { command: "ls" } } })),
  ]);
  for (const { details } of later)
    expect(details).toMatchObject({ choices: [{ id: "once" }, { id: "reject" }] });
  expect(f.raw.join(" ")).not.toMatch(/[c-i]\/reply/);
  await f.finish();
  await f.session.close();
});

test("a request read again after a lost connection shows the whole command and offers one use", async () => {
  const waiting: unknown[] = [];
  const f = await shellApprovals(undefined, (path) =>
    path.endsWith("/permission") ? waiting : [],
  );
  f.ask("a", "ls");
  await waitFor(() => expect(f.requests()).toHaveLength(1));
  f.answer(0);
  await f.finish();
  await f.start();
  f.call("b", { command: "ls" });
  f.call("c", { command: "cd pkg && ls" });
  await waitFor(() =>
    expect(f.events.filter((event) => event.type === "item-changed")).toHaveLength(3),
  );
  for (const id of ["b", "c"])
    waiting.push({
      ...permission,
      sessionID: "ses_a",
      id,
      resources: ["ls"],
      source: { type: "tool", messageID: "msg_1", id: "call_" + id },
    });
  await f.reconnect();
  await waitFor(() => expect(f.requests()).toHaveLength(3));
  const choices = [{ id: "once" }, { id: "reject" }];
  expect(f.requests().slice(1)).toMatchObject([
    { details: { subject: { command: "ls" }, choices } },
    { details: { subject: { command: "cd pkg && ls" }, choices } },
  ]);
  expect(f.raw.join(" ")).not.toContain("b/reply");
  await f.finish();
  await f.session.close();
});

test("only the exact package command repeats, even after another turn is cancelled", async () => {
  const f = await shellApprovals();
  f.ask("a", "npm test");
  await waitFor(() => expect(f.requests()).toHaveLength(1));
  f.answer(0);
  await f.finish();
  await f.start();
  f.ask("b", "npm test");
  f.ask("c", "npm test -- extra");
  f.ask("d", "npm run build");
  await waitFor(() => expect(f.requests()).toHaveLength(3));
  expect(f.raw.join(" ")).toContain('b/reply {"decision":"once"}');
  f.answer(1);
  await f.finish(true);
  await f.start();
  f.ask("e", "npm test");
  f.ask("f", "npm test -- extra");
  await waitFor(() => expect(f.requests()).toHaveLength(4));
  expect(f.raw.join(" ")).toContain('e/reply {"decision":"once"}');
  expect(f.requests().at(-1)?.details).toMatchObject({ subject: { command: "npm test -- extra" } });
  await f.finish();
  await f.session.close();
});

test.each(["withdrawn", "cancelled", "switched", "once", "reject"])(
  "a shell choice that was %s does not grant anything to the next turn",
  async (end) => {
    const f = await shellApprovals();
    f.ask("a", "npm test");
    await waitFor(() => expect(f.requests()).toHaveLength(1));
    if (end === "withdrawn") {
      f.send("permission.replied", { requestID: "a", reply: "reject" });
      await waitFor(() => expect(f.events.at(-1)?.type).toBe("request-withdrawn"));
    }
    if (end === "switched") await f.session.setMode("accept-edits");
    f.answer(0, end === "once" || end === "reject" ? end : "allow-session");
    await f.finish(end === "cancelled");
    await f.start();
    f.ask("b", "npm test");
    await waitFor(() => expect(f.requests()).toHaveLength(2));
    await f.finish();
    await f.session.close();
  },
);

test("a rejection arriving before the reply finishes prevents a session grant", async () => {
  const response = pendingReply();
  const f = await shellApprovals(() => response.promise);
  f.ask("a", "ls -la");
  await waitFor(() => expect(f.requests()).toHaveLength(1));
  f.answer(0);
  f.send("permission.replied", { requestID: "a", reply: "reject" });
  f.ask("b", "ls src");
  await waitFor(() => expect(f.requests()).toHaveLength(2));
  response.resolve(new Response(null, { status: 204 }));
  await f.finish();
  await f.start();
  f.ask("c", "ls src");
  await waitFor(() => expect(f.requests()).toHaveLength(3));
  await f.finish();
  await f.session.close();
});

test("a pending session answer cannot approve another command before delivery fails", async () => {
  const response = pendingReply();
  const f = await shellApprovals(() => response.promise);
  f.ask("a", "ls -la");
  await waitFor(() => expect(f.requests()).toHaveLength(1));
  f.answer(0);
  f.ask("b", "ls src");
  await waitFor(() => expect(f.requests()).toHaveLength(2));
  expect(f.raw.join(" ")).toContain('a/reply {"decision":"once"}');
  response.resolve(Response.json({}));
  await waitFor(() => expect(f.events.at(-1)).toMatchObject({ outcome: "failed" }));
  expect(f.raw.join(" ")).not.toContain('b/reply {"decision":"once"}');
  await f.session.close();
});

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
  await waitFor(() => expect(events.filter((e) => e.type === "request")).toHaveLength(2));
  const first = events.filter((e) => e.type === "request")[0];
  expect(paths).toHaveLength(2);
  send("session.idle");
  await waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }));
  expect(raw.join(" ")).toContain('per_1/reply {"decision":"reject"}');
  expect(raw.join(" ")).toContain("DELETE /api/session/ses_a/form/frm_1");
  await session.startTurn("second");
  enqueue();
  send("permission.asked", permission);
  await waitFor(() => expect(events.at(-1)).toMatchObject({ type: "request" }));
  session.answer(first.key, { kind: "approval", choice: "once" });
  expect(paths.filter((p) => p.includes("/permission/"))).toHaveLength(1);
  send("permission.replied", { requestID: "per_1", reply: "reject" });
  send("session.idle");
  await waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }));
  expect(events.filter((e) => e.type === "request-withdrawn")).toHaveLength(1);
  await session.close();
});

test("an unexpected delivery status fails the turn and repeated answers are ignored", async () => {
  const { session, begin, send, paths, events, drops } = transport({
    request: () => Response.json({}),
  });
  await session.startTurn("test");
  begin();
  send("permission.asked", permission);
  await waitFor(() => expect(events.at(-1)).toMatchObject({ type: "request" }));
  const { key } = events.filter((e) => e.type === "request")[0];
  session.answer(key, { kind: "approval", choice: "once" });
  session.answer(key, { kind: "approval", choice: "reject" });
  await waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "failed" }));
  expect(drops).toContain("unexpected OpenCode reply status");
  expect(paths.filter((p) => p.includes("/permission/"))).toHaveLength(1);
});

test("reconnect reports missed plans in order without repeating the live plan", async () => {
  const content = [{ type: "text", text: "Saved" }];
  const input = (name: string) => ({ todos: [{ content: name, status: "pending" }] });
  const { session, begin, reconnect, send, events } = transport({
    page: (id) =>
      Response.json({
        data: [
          { type: "idle", outcome: "succeeded" },
          {
            type: "assistant",
            id: livePart.assistantMessageID,
            model: { id: "sample", providerID: "test" },
            time: { created: 1, completed: 2 },
            content: ["first", "second", "last"].map((name) => ({
              type: "tool",
              name: "todowrite",
              id: name,
              state: { status: "completed", input: input(name), content },
            })),
          },
          { type: "user", id },
        ],
      }),
  });
  await session.startTurn("test");
  begin();
  const call = { assistantMessageID: livePart.assistantMessageID, id: "first", executed: true };
  send("session.tool.input.started", { ...call, name: "todowrite" });
  send("session.tool.called", { ...call, input: input("first") });
  send("session.tool.success", { ...call, content });
  await waitFor(() => expect(events.some((event) => event.type === "plan")).toBe(true));
  await reconnect();
  await waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }));
  await session.close();
  expect(events.filter((event) => event.type === "plan")).toEqual(
    ["first", "second", "last"].map((text) => ({ type: "plan", steps: [{ text, state: "todo" }] })),
  );
});

test("stops paging when a cursor repeats and continues reading the stream", async () => {
  const { session, begin, reconnect, send, events, pages, drops } = transport({
    page: (_id, n) =>
      Response.json({ data: [{ type: "assistant" }], cursor: n < 4 ? { next: "again" } : {} }),
  });
  await session.startTurn("test");
  begin();
  await reconnect();
  await waitFor(() => expect(drops).toContain("unexpected OpenCode reply to the message list"));
  send("session.execution.succeeded");
  await waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }));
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
      await waitFor(() =>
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
      await waitFor(() =>
        expect(raw.some((line) => line.includes("session.execution.succeeded"))).toBe(true),
      );
      finishPage();
    }
    await waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }));
    await session.close();
    expect(events.at(-2)).toMatchObject({
      type: "item-changed",
      content: { kind: "agent", text: "Last", streaming: false },
    });
  },
);

test.each([
  { first: "events", list: "running", input: 10, outcome: "done" },
  { first: "events", list: "idle", input: 10, outcome: "failed" },
  { first: "list", list: "running", input: 10, outcome: "done" },
  { first: "list", list: "idle", input: 21, outcome: "failed" },
])(
  "usage counts once when the $first arrive first and the list is $list",
  async ({ first, list, input, outcome }) => {
    const page = pendingReply();
    const { session, begin, reconnect, send, events, id, raw } = transport({
      page: () => page.promise,
    });
    const tokens = { input: 21, output: 3, cache: { read: 0, write: 0 } };
    const assistantMessageID = "msg_current";
    const idle = { type: "idle", outcome: "failed", error: { type: "provider", message: "No." } };
    await session.startTurn("test");
    begin();
    await reconnect();
    const listed = async () => {
      page.resolve(
        Response.json({
          data: [
            ...(list === "idle" ? [idle] : []),
            {
              type: "assistant",
              id: assistantMessageID,
              model: { id: "sample", providerID: "test" },
              time: { created: 1, completed: 2 },
              content: [{ type: "text", text: "Listed" }],
              tokens,
              durable: { seq: 4 },
            },
            { type: "user", id: id() },
          ],
        }),
      );
      await waitFor(() =>
        expect(events).toContainEqual(expect.objectContaining({ type: "item-added" })),
      );
    };
    const streamed = async () => {
      send(
        "session.step.ended",
        { assistantMessageID, tokens: { ...tokens, input: 10 } },
        { id: "evt_step", created: 3, durable: { seq: 5 } },
      );
      send("session.execution.succeeded");
      await waitFor(() =>
        expect(raw.some((line) => line.includes("session.execution.succeeded"))).toBe(true),
      );
    };
    for (const arrive of first === "list" ? [listed, streamed] : [streamed, listed]) await arrive();
    await waitFor(() => expect(events.at(-1)).toMatchObject({ type: "turn-ended", outcome }));
    await session.close();
    expect(events.filter((event) => event.type === "usage")).toMatchObject([{ input }]);
  },
);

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

test.each([
  { started: true, event: "session.execution.succeeded", outcome: "done" },
  { started: false, event: "session.execution.succeeded", outcome: "done" },
  { started: true, event: "session.idle", outcome: "done" },
  { started: true, event: "session.execution.failed", outcome: "failed" },
  { started: true, event: "session.execution.interrupted", outcome: "interrupted" },
])(
  "slow history restores the answer before $event (start seen: $started)",
  async ({ started, event, outcome }) => {
    const page = pendingReply();
    const { session, begin, reconnect, send, events, id, raw, clock } = transport({
      page: () => page.promise,
    });
    await session.startTurn("test");
    if (started) begin();
    await reconnect();
    send(event, { reason: "user", error: { type: "provider", message: "No." } });
    await waitFor(() => expect(raw.some((line) => line.includes(event))).toBe(true));
    clock.advance(1200);
    page.resolve(
      Response.json({
        data: [
          {
            type: "assistant",
            id: livePart.assistantMessageID,
            model: { id: "sample", providerID: "test" },
            time: { created: 1, completed: 2 },
            content: [{ type: "text", text: "Recovered" }],
          },
          { type: "user", id: id() },
        ],
      }),
    );
    await waitFor(() =>
      expect(events.slice(-2)).toMatchObject([{ content: { text: "Recovered" } }, { outcome }]),
    );
    await session.close();
  },
);

test("slow history puts the missed answer before the live answer", async () => {
  const page = pendingReply();
  const f = transport({ page: () => page.promise });
  await f.session.startTurn("test");
  f.begin();
  await f.reconnect();
  f.send("session.text.ended", { ...livePart, text: "second" });
  f.send("session.execution.succeeded");
  await waitFor(() =>
    expect(f.raw.some((line) => line.includes("session.execution.succeeded"))).toBe(true),
  );
  f.clock.advance(1200);
  page.resolve(
    Response.json({
      data: [
        ...[
          ["msg_current", "second"],
          ["msg_first", "first"],
        ].map(([id, text]) => ({
          type: "assistant",
          id,
          model: { id: "sample", providerID: "test" },
          time: { created: 1, completed: 2 },
          content: [{ type: "text", text }],
        })),
        { type: "user", id: f.id() },
      ],
    }),
  );
  await waitFor(() => expect(f.events.at(-1)).toMatchObject({ outcome: "done" }));
  expect(f.events.filter((e) => e.type === "item-added")).toMatchObject([
    { content: { text: "first" } },
    { content: { text: "second" } },
  ]);
  await f.session.close();
});

test("a stalled history lookup fails instead of confirming an unseen answer", async () => {
  const page = pendingReply();
  const { session, reconnect, send, raw, clock, events } = transport({ page: () => page.promise });
  await session.startTurn("test");
  await reconnect();
  send("session.execution.succeeded");
  await waitFor(() =>
    expect(raw.some((line) => line.includes("session.execution.succeeded"))).toBe(true),
  );
  clock.advance(30_000);
  await waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "failed" }));
  page.resolve(Response.json({ data: [] }));
  await session.close();
});

test("a waiting page does not delay updates to visible text past the recovery deadline", async () => {
  const page = pendingReply();
  const { session, begin, reconnect, send, events, clock, raw } = transport({
    page: () => page.promise,
  });
  await session.startTurn("test");
  begin();
  send("session.text.delta", { ...livePart, delta: "af" });
  await waitFor(() => expect(events.at(-1)?.type).toBe("text-appended"));
  await reconnect();
  send("session.text.ended", { ...livePart, text: "after" });
  send("session.execution.succeeded");
  await waitFor(() =>
    expect(raw.some((line) => line.includes("session.execution.succeeded"))).toBe(true),
  );
  clock.advance(999);
  expect(events.at(-1)?.type).toBe("text-appended");
  clock.advance(1);
  expect(events.at(-1)).toMatchObject({ type: "item-changed", content: { text: "after" } });
  page.resolve(Response.json({ data: [] }));
  await waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }));
  await session.close();
});

test("an error line that ends as the tools token starts is shown, and the rest of a split token is not", () => {
  const token = "sK7dQ2xVb9LmT4wZc1RfY8nHg3PjU6eAoW5tCi0Bv-_";
  const withheld = "stderr: (a line was withheld to protect credentials)";
  const path = "stderr: src/new.ts";
  for (let at = 1; at < token.length; at++) {
    const { open, clock, raw } = setup();
    const http = new OpenCodeHttp(origin, "0".repeat(43), open, clock);
    http.protect(token);
    http.stderr(path);
    http.stderr("stderr: " + token.slice(0, at));
    http.stderr("stderr: " + token.slice(at));
    expect(raw).toEqual([path, at < 8 ? "stderr: " + token.slice(0, at) : withheld, withheld]);
  }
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

test("sixteen requests can be open, a seventeenth closes the connection", async () => {
  const { session, begin, send, events, close } = transport();
  await session.startTurn("test");
  begin();
  for (let n = 0; n < 17; n++)
    send("permission.asked", { ...permission, id: String(n).padStart(1024, "_") });
  await waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "failed" }));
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
    await waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "failed" }));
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
  await waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }));
  expect(events.filter((e) => e.type === "request")).toHaveLength(2);
  const seen = JSON.stringify({ events, raw });
  expect(seen.includes(password) || seen.includes(credential)).toBe(false);
  await session.close();
});

test.each(["interrupted", "succeeded", "history", "acknowledged"])(
  "delivery saves one prompt point before the HTTP reply (%s)",
  async (finish) => {
    const reply = pendingReply();
    const { session, begin, id, send, events, points, reconnect } = transport({
      prompt: () => reply.promise,
      page: (id) =>
        Response.json({
          data: [
            { type: "idle", outcome: "succeeded" },
            { type: "user", id },
          ],
        }),
    });
    const pending = session.startTurn("test");
    await waitFor(() => expect(id()).not.toBe(""));
    begin();
    if (finish === "history") await reconnect();
    else {
      send("session.inbox.delivered", { inboxID: id() });
      send("session.text.delta", { ...livePart, delta: "working" });
      await waitFor(() => expect(events.at(-1)?.type).toBe("text-appended"));
      if (finish === "interrupted") {
        session.interrupt();
        send("session.execution.interrupted", { reason: "user" });
      } else if (finish === "succeeded") send("session.execution.succeeded");
    }
    const ended = () =>
      waitFor(() =>
        expect(events.at(-1)).toMatchObject({
          outcome: finish === "interrupted" ? "interrupted" : "done",
        }),
      );
    if (finish !== "acknowledged") await ended();
    const expected = [{ type: "point", point: { before: id() } }];
    expect(points).toEqual(expected);
    reply.resolve(Response.json({ data: { type: "user", id: id(), sessionID: "ses_a" } }));
    await pending;
    if (finish === "acknowledged") {
      send("session.execution.succeeded");
      await ended();
    }
    expect(points).toEqual(expected);
    await session.close();
  },
);

test.each(["delivery", "history", "lookup"])(
  "manual compaction preserves the preceding answer's copy point before the HTTP reply (%s)",
  async (source) => {
    const reply = pendingReply();
    const item = {
      type: "compaction",
      id: "",
      sessionID: "ses_a",
      reason: "manual",
      status: "completed",
    };
    const { session, send, events, points, reconnect } = transport({
      route(path, init) {
        if (path.endsWith("/compact")) {
          item.id = JSON.parse(init.body as string).id;
          return reply.promise;
        }
        if (source === "lookup" && path === `/session/ses_a/message/${item.id}`)
          return Response.json({ data: item });
      },
      page: () => Response.json({ data: [{ type: "idle", outcome: "succeeded" }, item] }),
    });
    const pending = session.startTurn(undefined);
    await waitFor(() => expect(item.id).not.toBe(""));
    send("session.inbox.enqueued", { inboxID: item.id });
    send("session.execution.started");
    if (source === "history") await reconnect();
    else {
      if (source === "delivery") send("session.inbox.delivered", { inboxID: item.id });
      send("session.compaction.ended", { reason: "manual", inputID: item.id, text: "Summary" });
      send("session.execution.succeeded");
    }
    await waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }));
    expect(points).toEqual([{ type: "point", point: { before: item.id } }]);
    reply.resolve(Response.json({ data: item }));
    await pending;
    await session.close();
  },
);

test("stop interrupts execution while its HTTP acknowledgement is pending", async () => {
  const reply = pendingReply();
  const { session, begin, id, paths, send, events, points } = transport({
    prompt: () => reply.promise,
    route: (path) =>
      path === `/session/ses_a/message/${id()}`
        ? Response.json({ data: { type: "user", id: id(), sessionID: "ses_a" } })
        : undefined,
  });
  const pending = session.startTurn("test");
  await waitFor(() => expect(id()).not.toBe(""));
  begin();
  send("session.text.delta", { ...livePart, delta: "working" });
  await waitFor(() => expect(events.at(-1)?.type).toBe("text-appended"));
  session.interrupt();
  expect(paths.at(-1)).toContain("interrupt?resume=false");
  send("session.execution.interrupted", { reason: "user" });
  await waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "interrupted" }));
  expect(points).toEqual([{ type: "point", point: { before: id() } }]);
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
  await waitFor(() => expect(events.at(-1)).toMatchObject({ type: "request" }));
  await reconnect();
  send("form.created", { form });
  send("session.execution.succeeded");
  await waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }));
  expect(events.filter((e) => e.type === "request").map((e) => e.details.kind)).toEqual([
    "approval",
    "question",
  ]);
  expect(events.filter((e) => e.type === "request-withdrawn")).toHaveLength(1);
  await session.close();
});

test.each([400, 409, 500])(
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
      await waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }));
    } else expect(session.closed).toBe(true);
    await session.close();
  },
);

type Child = { id: string; parentID: string; permissions: Rule[]; running: boolean };

/** Like OpenCode, it wakes a session with a report when one it started is interrupted. */
function family(options: { reference?: string; refuse?: (id: string) => number | undefined } = {}) {
  const full: Rule[] = [{ action: "*", resource: "*", effect: "allow" }];
  const child = (id: string, parentID: string, running = true): Child => ({
    id,
    parentID,
    permissions: full,
    running,
  });
  const children = new Map(
    [child("ses_b", "ses_a"), child("ses_c", "ses_b"), child("ses_done", "ses_a", false)].map(
      (row) => [row.id, row],
    ),
  );
  const calls: string[] = [];
  const state = { rootRunning: false, onList: (_parent: string) => {} };
  const connection = transport({
    reference: options.reference,
    route(path, init) {
      if (path === "/config") return Response.json([]);
      if (path.endsWith("/inbox")) return Response.json({ data: [] });
      if (path === "/session/ses_a" && init.method === "GET")
        return Response.json({ data: { id: "ses_a", location: { directory: "/project" } } });
      const parent = /^\/session\?parentID=(\w+)&/.exec(path)?.[1];
      if (parent) {
        const data = [...children.values()].filter((row) => row.parentID === parent);
        const reply = Response.json({ data });
        state.onList(parent);
        return reply;
      }
      if (path === "/session/active") {
        const ids = [...children.values()].filter((row) => row.running).map((row) => row.id);
        if (state.rootRunning) ids.push("ses_a");
        return Response.json({
          data: Object.fromEntries(ids.map((id) => [id, { type: "running" }])),
        });
      }
      const [, id, action] = /^\/session\/(\w+)(\/interrupt)?/.exec(path) ?? [];
      if (!id) return;
      if (init.method === "PATCH") {
        calls.push("rules " + id);
        const status = options.refuse?.(id);
        if (status) return Response.json({}, { status });
        const row = children.get(id);
        if (row) row.permissions = (JSON.parse(init.body as string) as Child).permissions;
        return new Response(null, { status: 204 });
      }
      if (!action) return;
      calls.push("stop " + id);
      const row = children.get(id);
      const interrupted = row ? row.running : state.rootRunning;
      if (row) row.running = false;
      else state.rootRunning = false;
      if (row && interrupted) {
        const woken = children.get(row.parentID);
        if (woken) woken.running = true;
        else state.rootRunning = true;
      }
      return Response.json({ interrupted });
    },
  });
  const pass = <T>(call: Promise<T>) => {
    const timer = setInterval(() => connection.clock.advance(10), 1);
    return call.finally(() => clearInterval(timer));
  };
  const switchTo = (mode: PermissionMode) => pass(connection.session.setMode(mode));
  const end = () => pass(connection.session.close());
  const running = () => [...children.values()].filter((row) => row.running).map((row) => row.id);
  return { ...connection, children, child, calls, state, full, switchTo, running, end };
}

const stoppedNotice = "The permission mode was lowered, so the running subagents were stopped.";

test.each(["ask", "accept-edits"] as const)(
  "a switch to %s gives every subagent the new rules, then stops those that run",
  async (mode) => {
    const { session, begin, children, calls, switchTo, running, end } = family();
    await session.startTurn("test");
    begin();
    expect(await switchTo(mode)).toEqual({ outcome: "switched", notice: stoppedNotice });
    expect(calls.slice(0, 6)).toEqual([
      "rules ses_a",
      "rules ses_b",
      "rules ses_done",
      "rules ses_c",
      "stop ses_c",
      "stop ses_b",
    ]);
    expect(calls).not.toContain("stop ses_a");
    expect(running()).toEqual([]);
    for (const { permissions } of children.values()) {
      expect(effect(permissions, "shell", "pwd")).toBe("ask");
      expect(effect(permissions, "subagent", "general")).toBe("deny");
    }
    await end();
  },
);

test("subagents stopped between turns do not start the agent again", async () => {
  const { session, begin, send, events, calls, state, switchTo, running, end } = family();
  await session.startTurn("test");
  begin();
  send("session.execution.succeeded");
  await waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }));
  expect(await switchTo("ask")).toEqual({ outcome: "switched", notice: stoppedNotice });
  expect(calls.at(-1)).toBe("stop ses_a");
  expect(running()).toEqual([]);
  expect(state.rootRunning).toBe(false);
  await end();
});

test("a switch that finds no running subagent says nothing about them", async () => {
  const { session, begin, children, switchTo, end } = family();
  await session.startTurn("test");
  begin();
  for (const row of children.values()) row.running = false;
  expect(await switchTo("ask")).toEqual({ outcome: "switched" });
  await end();
});

test("a subagent that OpenCode creates late in a switch is stopped too", async () => {
  const { session, begin, send, events, children, child, state, switchTo, running, end } = family();
  await session.startTurn("test");
  begin();
  children.clear();
  state.onList = () => {
    state.onList = () => {};
    children.set("ses_late", child("ses_late", "ses_a"));
  };
  expect(await switchTo("ask")).toEqual({ outcome: "switched" });
  send("session.created", { sessionID: "ses_late", parentID: "ses_a" });
  await waitFor(() => expect(running()).toEqual([]));
  expect(effect(children.get("ses_late")!.permissions, "shell", "pwd")).toBe("ask");
  await end();
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "item-added",
      content: { kind: "notice", text: stoppedNotice },
    }),
  );
});

test.each([400, 409, 500])(
  "a subagent whose rules fail with %i ends OpenCode instead of confirming the switch",
  async (status) => {
    const { session, begin, close, switchTo, end } = family({
      refuse: (id) => (id === "ses_c" ? status : undefined),
    });
    await session.startTurn("test");
    begin();
    expect(await switchTo("ask")).toEqual({ outcome: "failed", text: lostTouch });
    expect(session.closed).toBe(true);
    await end();
    expect(close).toHaveBeenCalled();
  },
);

test("a mode that OpenCode refuses leaves the subagents as they were", async () => {
  const { session, begin, calls, switchTo, running, end } = family({ refuse: () => 400 });
  await session.startTurn("test");
  begin();
  expect(await switchTo("ask")).toMatchObject({ outcome: "refused" });
  expect(calls).toEqual(["rules ses_a"]);
  expect(running()).toEqual(["ses_b", "ses_c"]);
  await end();
});

test("a switch back to full access gives the subagents its rules and stops none", async () => {
  const { session, begin, children, calls, full, switchTo, end } = family();
  await session.startTurn("test");
  begin();
  await switchTo("ask");
  calls.length = 0;
  children.get("ses_b")!.running = true;
  expect(await switchTo("full-access")).toEqual({ outcome: "switched" });
  expect(calls).toEqual(["rules ses_a", "rules ses_b", "rules ses_done", "rules ses_c"]);
  expect([...children.values()].map((row) => row.permissions)).toEqual([full, full, full]);
  await end();
});

test("a resumed conversation gives its subagents the rules before the message", async () => {
  const { session, children, calls, paths, end } = family({ reference: "ses_a" });
  for (const row of children.values()) row.running = false;
  await session.setMode("ask");
  await session.startTurn("test");
  expect(calls).toEqual(["rules ses_a", "rules ses_b", "rules ses_done", "rules ses_c"]);
  expect(paths.at(-1)).toBe("/session/ses_a/prompt");
  for (const { permissions } of children.values())
    expect(effect(permissions, "shell", "pwd")).toBe("ask");
  await end();
});

test("unreadable settings prevent a prompt without narrowing the mode", async () => {
  const { session, events, paths } = transport({
    request: () => Response.json({ message: "No settings" }, { status: 400 }),
  });
  await session.setMode("accept-edits");
  await session.startTurn("test");
  expect(paths).toEqual(["/config"]);
  expect(events).toMatchObject([{ type: "turn-ended", outcome: "failed" }]);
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
  await waitFor(() => expect(events.at(-1)?.type).toBe("turn-ended"));
  expect(events.at(-2)).toMatchObject({ content: { status: "declined" } });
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
  await waitFor(() => expect(events.at(-1)?.type).toBe("turn-ended"));
  const published = JSON.stringify({ events, raw, logs });
  expect(
    [password, credential, "private/", "[hidden]"].some((value) => published.includes(value)),
  ).toBe(false);
  await session.close();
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
  await waitFor(() => expect(f.sent).toEqual(["one"]));
  f.clock.advance(10000);
  expect(await f.session.setModel("p/two", null)).toEqual({ outcome: "switched" });
  late.resolve(Response.json({}, { status: 400 }));
  expect(await first).toMatchObject({ outcome: "refused" });
  expect(f.sent).toEqual(["one", "two"]);
  expect(f.session.closed).toBe(false);
  f.send("session.execution.succeeded");
  await waitFor(() => expect(f.events.at(-1)).toMatchObject({ outcome: "done" }));
  await f.session.close();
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
    await waitFor(() =>
      expect(f.raw.filter((line) => line.includes("/context/usage"))).toHaveLength(i + 1),
    );
  }
  f.send("session.execution.succeeded");
  await waitFor(() => expect(f.events.at(-1)).toMatchObject({ outcome: "done" }));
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
    await waitFor(() => expect(count).toBe(i + 1));
  }
  f.send("session.execution.succeeded");
  await waitFor(() => expect(f.events.at(-1)).toMatchObject({ outcome: "done" }));
  expect(f.events.filter((e) => e.type === "commands")).toMatchObject([
    { commands: [{ name: "first" }] },
    { commands: [] },
  ]);
  await f.session.close();
});

test.each(["event", "inbox", "history", "interrupted"])(
  "only a delivered command supplies a fork point (%s)",
  async (source) => {
    const inbox = pendingReply();
    const item = {
      type: "user",
      id: "msg_review",
      sessionID: "ses_a",
      time: { created: new TestClock().now() },
    };
    const f = transport({
      route(path, init) {
        if (path === "/command") return Response.json({ data: [{ name: "review" }] });
        if (path === "/config") return Response.json([]);
        if (path.endsWith("/command")) return new Response(null, { status: 204 });
        if (path.endsWith("/message/msg_review"))
          return source === "inbox"
            ? Response.json({ data: item })
            : Response.json({}, { status: 404 });
        if (path.endsWith("/inbox")) {
          if (source === "interrupted") return Response.json({ data: [item] });
          if (source === "event") f.send("session.inbox.enqueued", { inboxID: item.id, item });
          if (source !== "inbox") return Response.json({ data: [] });
          f.session.steer("later", "next", []);
          return inbox.promise;
        }
        if (path.endsWith("/prompt")) {
          const { id } = JSON.parse(init.body as string);
          inbox.resolve(Response.json({ data: [{ ...item, id }, item] }));
          f.send("session.inbox.delivered", { inboxID: id });
          return Response.json({ data: { ...item, id, delivery: "steer" } });
        }
        if (path === "/session/ses_a" && init.method === "GET")
          return Response.json({ data: { id: "ses_a", time: { busy: item.time.created } } });
      },
      page: () =>
        Response.json({
          data: source === "history" ? [{ type: "idle", outcome: "succeeded" }, item] : [],
        }),
    });
    await f.session.startTurn("/review");
    if (source === "interrupted") {
      f.session.interrupt();
      f.send("session.execution.interrupted", { reason: "user" });
      await waitFor(() => expect(f.events.at(-1)).toMatchObject({ outcome: "interrupted" }));
      await f.session.close();
      expect(f.points).toEqual([]);
      return;
    }
    if (source !== "history") {
      expect(f.points).toEqual([]);
      f.send("session.execution.started");
      if (source === "event") f.send("session.inbox.delivered", { inboxID: item.id });
      f.send("session.execution.succeeded");
    }
    await waitFor(() => expect(f.events.at(-1)).toMatchObject({ outcome: "done" }));
    await f.session.close();
    expect(f.points).toEqual([{ type: "point", point: { before: item.id } }]);
    const saved = f.points[0];
    if (saved?.type !== "point") throw new Error("Missing command point");
    let forked: unknown;
    const copy = transport({
      copyOf: { reference: item.sessionID, upTo: saved.point },
      route(path, init) {
        if (path.endsWith("/fork")) {
          forked = JSON.parse(init.body as string);
          return Response.json({ data: { id: "ses_copy", location: { directory: "/project" } } });
        }
        if (path === "/config") return Response.json([]);
        if (path.endsWith("/inbox")) return Response.json({ data: [] });
      },
    });
    await copy.session.startTurn("again");
    copy.send("session.inbox.enqueued", { sessionID: "ses_copy", inboxID: copy.id() });
    copy.send("session.execution.started", { sessionID: "ses_copy" });
    copy.send("session.execution.succeeded", { sessionID: "ses_copy" });
    await waitFor(() => expect(copy.events.at(-1)).toMatchObject({ outcome: "done" }));
    await copy.session.close();
    expect(forked).toEqual({ before: item.id });
  },
);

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
  expect(f.points).toEqual([]);
  expect(f.events.at(-1)).toMatchObject({ outcome: "done" });
  await f.session.startTurn("/plan");
  await f.session.close();
  expect(f.events.at(-1)).toMatchObject({
    outcome: "failed",
    error: expect.stringContaining("plan mode"),
  });
  expect(submitted).toEqual(["local"]);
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
  await waitFor(() => expect(f.events.at(-1)).toMatchObject({ outcome: "failed" }));
  expect(f.close).toHaveBeenCalledTimes(1);
  expect(f.events.some((e) => e.type === "message-taken")).toBe(false);
});

test("a prompt starting with a path need not wait for a command refresh", async () => {
  const page = pendingReply();
  let reads = 0;
  const f = transport({
    route(path) {
      if (path === "/command" && ++reads > 1) return page.promise;
    },
  });
  await f.session.startTurn("start");
  f.begin();
  f.send("session.execution.succeeded");
  await waitFor(() => expect(f.events.at(-1)).toMatchObject({ outcome: "done" }));
  f.send("command.updated");
  await waitFor(() => expect(reads).toBe(2));
  const started = f.session.startTurn("/project/src/main.ts is the right file");
  await waitFor(() => expect(f.raw.filter((line) => line.includes("/prompt"))).toHaveLength(2));
  page.resolve(Response.json({ data: [] }));
  await started;
  f.begin();
  f.send("session.execution.succeeded");
  await waitFor(() => expect(f.events.filter((e) => e.type === "turn-ended")).toHaveLength(2));
  await f.session.close();
});

test("a command refresh does not hold up a path or the next steer", async () => {
  const page = pendingReply();
  let reads = 0;
  const f = transport({
    route(path, init) {
      if (path === "/command" && ++reads > 1) return page.promise;
      if (path.endsWith("/prompt") && JSON.parse(init.body as string).resume === false)
        return Response.json({}, { status: 400 });
    },
  });
  await f.session.startTurn("start");
  f.begin();
  f.send("command.updated");
  await waitFor(() => expect(reads).toBe(2));
  f.session.steer("path", "/project/src/main.ts is the right file", []);
  f.session.steer("stop", "Stop editing that file", []);
  await waitFor(() => expect(f.raw.filter((line) => line.includes("/prompt"))).toHaveLength(3));
  page.resolve(Response.json({ data: [] }));
  f.send("session.execution.succeeded");
  await waitFor(() => expect(f.events.at(-1)).toMatchObject({ outcome: "done" }));
  await f.session.close();
});

test("a steered command, a refused steer and invalid input stay untaken", async () => {
  const f = transport({
    route(path, init) {
      if (path === "/command")
        return Response.json({ data: [{ name: "review" }, { name: "git:commit/all" }] });
      if (path.endsWith("/prompt") && JSON.parse(init.body as string).resume === false)
        return Response.json({}, { status: 400 });
    },
  });
  await f.session.startTurn("start");
  f.begin();
  f.session.steer("command", "/review", []);
  f.session.steer("nested", "/git:commit/all args", []);
  f.session.steer("invalid", "", []);
  f.session.steer("refused", "refuse", []);
  await waitFor(() => expect(f.logs).toHaveLength(2));
  expect(f.raw.filter((line) => line.includes("/prompt"))).toHaveLength(2);
  f.send("session.execution.succeeded");
  await waitFor(() => expect(f.events.at(-1)).toMatchObject({ outcome: "done" }));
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
  await waitFor(() => expect(f.raw.join(" ")).toContain("session.compaction.ended"));
  page.resolve(
    Response.json({
      data: [
        { type: "compaction", id: "msg_a", status: "completed", reason: "auto" },
        { type: "user", id: f.id() },
      ],
    }),
  );
  f.send("session.execution.succeeded");
  await waitFor(() => expect(f.events.at(-1)).toMatchObject({ outcome: "done" }));
  const changes = f.events.filter((e) => e.type === "item-added" || e.type === "item-changed");
  expect(changes).toMatchObject([
    { type: "item-added", content: { status: "running" } },
    { type: "item-changed", content: { status: "done" } },
  ]);
  expect(changes[0].key).toBe(changes[1].key);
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
  await waitFor(() => expect(count).toBe(1));
  f.send("model.updated");
  expect(await pending).toEqual({ outcome: "switched" });
  expect(count).toBe(2);
  expect(f.raw.join(" ")).not.toContain("private-setting");
  f.send("session.execution.succeeded");
  await waitFor(() => expect(f.events.at(-1)).toMatchObject({ outcome: "done" }));
  await f.session.close();
});

const own = { ...example, providerID: "account", id: "own" };

function loading(reference?: string) {
  let rows: unknown[] = [];
  let selected: unknown;
  let reads = 0;
  const f = transport({
    reference,
    route(path, init) {
      if (path === "/config") return Response.json([]);
      if (path === "/model") {
        reads++;
        return Response.json({ data: rows });
      }
      if (path === "/model/default") return Response.json({ data: rows[0] ?? null });
      if (path === "/session/ses_a/model") {
        selected = JSON.parse(init.body as string).model;
        return new Response(null, { status: 204 });
      }
      if (path.endsWith("/inbox")) return Response.json({ data: [] });
      if (path === "/session/ses_a" && init.method === "GET")
        return Response.json({
          data: {
            id: "ses_a",
            location: { directory: "/project" },
            model: selected ?? { providerID: "p", id: "one" },
          },
        });
    },
  });
  return {
    ...f,
    selected: () => selected,
    async waited(count: number) {
      await waitFor(() => expect(reads).toBe(count));
      await waitFor(() => expect(f.clock.pending).toBe(1));
    },
    list(next: unknown[], event = "model.updated") {
      rows = next;
      f.send(event);
    },
    async finish() {
      f.send("session.execution.succeeded");
      await waitFor(() => expect(f.events.at(-1)).toMatchObject({ outcome: "done" }));
      await f.session.close();
    },
    prompts: () => f.paths.filter((path) => path.endsWith("/prompt")).length,
  };
}

test("a model of the account's provider is taken when it comes, however many lists came before it", async () => {
  const f = loading();
  await f.session.startTurn("text");
  f.begin();
  const switching = f.session.setModel("account/own", null);
  await f.waited(1);
  f.list([example]);
  await f.waited(2);
  f.clock.advance(loadingMs - 1);
  f.list([plain, example]);
  await f.waited(3);
  expect(f.selected()).toBeUndefined();
  f.list([own, plain, example]);
  expect(await switching).toEqual({ outcome: "switched" });
  expect(f.selected()).toMatchObject({ providerID: "account", id: "own" });
  await f.finish();
});

test("a model that comes just after OpenCode finished loading is still taken", async () => {
  const f = loading();
  await f.session.startTurn("text");
  f.begin();
  const switching = f.session.setModel("account/own", null);
  await f.waited(1);
  f.list([example], "plugin.updated");
  await f.waited(2);
  f.clock.advance(lateModelsMs - 1);
  f.list([own, example]);
  expect(await switching).toEqual({ outcome: "switched" });
  await f.finish();
});

test.each([
  ["plugin.updated", lateModelsMs],
  ["model.updated", loadingMs],
])("a model that never comes is refused by name after %s", async (event, ms) => {
  const f = loading();
  await f.session.startTurn("text");
  f.begin();
  const refusal = {
    outcome: "refused",
    text: "OpenCode does not offer the model account/own now. Choose another model, then try again.",
    unlisted: true,
  };
  const switching = f.session.setModel("account/own", null);
  await f.waited(1);
  f.list([example], event);
  await f.waited(2);
  f.clock.advance(ms);
  expect(await switching).toEqual(refusal);
  expect(await f.session.setModel("account/own", null)).toEqual(refusal);
  expect(f.selected()).toBeUndefined();
  expect(f.session.closed).toBe(false);
  await f.finish();
});

test("the default model is read when OpenCode finished loading, and again after it reloads the folder", async () => {
  const f = loading("ses_a");
  const turn = f.session.startTurn("text");
  await f.waited(1);
  f.list([example]);
  f.list([own, example], "plugin.updated");
  await waitFor(() => expect(f.raw.join(" ")).toContain("plugin.updated"));
  expect(f.selected()).toBeUndefined();
  f.clock.advance(lateModelsMs);
  await turn;
  expect(f.selected()).toMatchObject({ id: "own" });
  f.begin();
  f.list([example], "location.shutdown");
  f.send("command.updated");
  await waitFor(() => expect(f.raw.join(" ")).toContain("command.updated"));
  const switching = f.session.setModel("p/two", null);
  await waitFor(() => expect(f.clock.pending).toBe(1));
  f.list([example, plain]);
  expect(await switching).toEqual({ outcome: "switched" });
  await f.finish();
});

test("a stop ends the wait for a model at once and sends nothing", async () => {
  const f = loading("ses_a");
  const turn = f.session.startTurn("text");
  await f.waited(1);
  f.session.interrupt();
  await turn;
  await waitFor(() =>
    expect(f.events).toContainEqual(
      expect.objectContaining({ type: "turn-ended", outcome: "interrupted" }),
    ),
  );
  expect(f.selected()).toBeUndefined();
  expect(f.prompts()).toBe(0);
  await f.session.close();
});

function imageInput(cleanup: (fn: () => void) => void) {
  const dir = mkdtempSync(join(tmpdir(), "png-"));
  cleanup(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "a.png");
  writeFileSync(path, Buffer.from("89504e470d0a1a0a", "hex"));
  return { kind: "image", path, mediaType: "image/png", name: "a.png", size: 8 } as const;
}

test("an image turn refuses switching to a text-only model before selection", async ({
  onTestFinished,
}) => {
  const f = switching(() => new Response(null, { status: 204 }));
  f.send("plugin.updated");
  await waitFor(() => expect(f.raw.join(" ")).toContain("plugin.updated"));
  f.clock.advance(lateModelsMs);
  await f.session.startTurn("start", [imageInput(onTestFinished)]);
  f.begin();
  expect(await f.session.setModel("p/two", null)).toMatchObject({ outcome: "refused" });
  expect(f.sent).toEqual([]);
  f.send("session.execution.succeeded");
  await waitFor(() => expect(f.events.at(-1)?.type).toBe("turn-ended"));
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
  f.send("plugin.updated");
  await waitFor(() => expect(f.raw.join(" ")).toContain("plugin.updated"));
  f.clock.advance(lateModelsMs);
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
  await waitFor(() => expect(f.events.at(-1)?.type).toBe("turn-ended"));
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
    await waitFor(() =>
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
    await waitFor(() => expect(events.at(-1)).toMatchObject({ type: "request" }));
    session.answer(events.filter((e) => e.type === "request")[0].key, {
      kind: "question",
      answers: [{ chosen: ["Blue"], written: "green" }],
    });
    expect(logs).toEqual(["OpenCode asked a question Whaleshark cannot show."]);
    expect(events.at(-1)).toMatchObject({ content: { kind: "notice" } });
    expect(raw.join(" ")).toContain("DELETE /api/session/ses_a/form/frm_1");
    send("session.execution.succeeded");
    await waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }));
    await session.close();
  },
);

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
  await waitFor(() => expect(f.events.some((e) => e.type === "item-changed")).toBe(true));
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
  await waitFor(() => expect(f.events.at(-1)?.type).toBe("turn-ended"));
  expect(f.events.filter((e) => e.type === "item-added")).toHaveLength(1);
  await f.session.close();
});

import { once } from "node:events";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, expect, test } from "vite-plus/test";
import type { HubState, McpServer } from "@whaleshark/protocol";
import { Directory } from "../directory.ts";
import { httpDocs, reply, serveDocs, type Received } from "../mcp/http-docs.ts";
import { McpList } from "../mcp/list.ts";
import type { Call } from "../methods.ts";
import type { ChangeNotice } from "../notifications/changes.ts";
import type { Ssh } from "../phones/ssh.ts";
import { memoryDatabase } from "../test-connection.ts";
import { isolatedEnvironment, removeIsolatedEnvironment, withTimeout } from "../test-support.ts";
import { maxPayload } from "../tools/relay-buffers.ts";
import { systemSessionClock } from "../timeline.ts";
import { Hub } from "./index.ts";
import { maxCalls, maxPrograms, maxSessions } from "./mcp-counter.ts";
import { maxRequestBytes } from "./mcp-requests.ts";
import { hubSocketName, memberGreeting } from "./program.ts";

const ids = ["1", "2", "3"].map((digit) => `${digit.repeat(8)}-0000-4000-8000-000000000000`);
const [hubId, lampId, deskId] = ids as [string, string, string];
const key = "a-key-of-the-hub-only";
const notes = join(import.meta.dirname, "../mcp/stdio-notes.ts");

type Reply = Record<string, unknown> & { is: string; id?: number };

let root: string;
let docs: Awaited<ReturnType<typeof httpDocs>>;
let list: McpList;
let hub: Hub;
let chosen: string | null;
let kept: () => void;
let told: ChangeNotice[];
let logs: string[];
const computers: Computer[] = [];

/** A computer that joined, as the hub sees it behind the program of its key. */
class Computer {
  readonly replies: Reply[] = [];
  readonly socket: Socket;
  closed = false;
  #text = "";
  readonly #waiting = new Map<number, (reply: Reply) => void>();

  constructor(greeting: string) {
    this.socket = connect(join(root, hubSocketName));
    this.socket.on("error", () => {});
    this.socket.once("close", () => (this.closed = true));
    this.socket.setEncoding("utf8").on("data", (text: string) => {
      const lines = (this.#text + text).split("\n");
      this.#text = lines.pop()!;
      for (const line of lines) {
        const reply = JSON.parse(line) as Reply;
        this.replies.push(reply);
        if (reply.id === undefined) continue;
        this.#waiting.get(reply.id)?.(reply);
        this.#waiting.delete(reply.id);
      }
    });
    this.socket.write(greeting);
    computers.push(this);
  }

  send(...requests: unknown[]): void {
    this.socket.write(requests.map((request) => `${JSON.stringify(request)}\n`).join(""));
  }

  answer(id: number): Promise<Reply> {
    const known = this.replies.find((one) => one.id === id);
    if (known) return Promise.resolve(known);
    const coming = new Promise<Reply>((resolve) => this.#waiting.set(id, resolve));
    return withTimeout(coming, 10_000, `the answer ${id}`);
  }

  async servers(): Promise<{ id: string; name: string; status: string }[]> {
    await expect.poll(() => this.replies.length).toBeGreaterThan(0);
    return this.replies.findLast(({ is }) => is === "servers")!.servers as never;
  }
}

const lineOf = (computer: string): string => {
  const row = db.prepare("SELECT line FROM hub_members WHERE computer = ?").get(computer);
  return String(row!.line);
};
const join1 = (computer: string) => new Computer(memberGreeting(lineOf(computer)));
let db: ReturnType<typeof memoryDatabase>;

const http = (more: object = {}) => ({
  kind: "http" as const,
  url: docs.url,
  headers: {},
  auth: "none" as const,
  secretHeaders: ["Authorization"],
  ...more,
});
const program = (args: string[] = [], more: object = {}) => ({
  kind: "command" as const,
  command: process.execPath,
  args: [notes, ...args],
  env: { NODE_COMPILE_CACHE: isolatedEnvironment().NODE_COMPILE_CACHE! },
  secretEnv: [],
  ...more,
});
const noCall = { sendEvent: () => {}, subscribe: () => {} } as unknown as Call;
const state = () => hub.handlers["hub.subscribe"]({}, noCall) as HubState;

function add(
  name: string,
  transport: Parameters<McpList["add"]>[0]["transport"],
  only: string[] | null = null,
): McpServer {
  const added = hub.handlers["hub.mcpAdd"](
    { name, enabled: true, transport, computers: only },
    noCall,
  ) as { server: McpServer };
  if (transport.kind === "http")
    list.setSecret({ id: added.server.id, kind: "header", name: "Authorization", value: key });
  return added.server;
}

const call = (id: number, server: McpServer, tool = "show_message", args: object = {}) => ({
  do: "call",
  id,
  session: 1,
  server: server.id,
  tool,
  arguments: args,
});

afterAll(removeIsolatedEnvironment);

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "ws-hub-"));
  docs = await httpDocs();
  db = memoryDatabase();
  db.exec("PRAGMA foreign_keys = ON");
  chosen = hubId;
  logs = [];
  told = [];
  const directory = new Directory();
  const uid = process.getuid!();
  list = new McpList({ db, directory, dataDir: root, uid, log: (line) => logs.push(line) });
  hub = new Hub({
    id: hubId,
    db,
    dataDir: root,
    uid,
    directory,
    clock: systemSessionClock,
    log: (line) => logs.push(line),
    saved: {
      kept: () => undefined,
      value: () => chosen,
      onKept: (_name, listener) => void (kept = listener),
    },
    shown: () => ({ icon: "server" }),
    displayName: () => "Shelf",
    automationName: () => undefined,
    account: {
      home: root,
      user: "sam",
      program: () => ({ node: "/node", entry: "/main.js", dataDir: root }),
      ssh: {
        find: async () => ({ host: "127.0.0.1", port: 22, software: "OpenSSH_10.0" }),
        scan: async () => [{ type: "ssh-ed25519", encoded: "AAAA" }],
        reachable: async () => [{ address: "192.0.2.1", port: 22, keys: [], tailnet: false }],
        accepts: async () => "accepted",
      } as unknown as Ssh,
    },
    notify: (notice) => told.push(notice),
    inWsl: false,
  });
  hub.serveMcp({
    list,
    environment: async () => ({ HOME: root, PATH: process.env.PATH ?? "" }),
    processes: { add: () => {}, remove: () => {} },
    listener: "http://127.0.0.1:1/mcp",
  });
  for (const [at, computer] of [lampId, deskId].entries())
    await hub.handlers["hub.admit"](
      { computer, name: "Lamp", key: Buffer.alloc(32, at + 1).toString("base64") },
      noCall,
    );
  await expect.poll(() => readdirSync(root)).toContain(hubSocketName);
});

afterEach(async () => {
  for (const one of computers.splice(0)) one.socket.destroy();
  await hub.stop();
  list.oauth.stop();
  await docs.close();
  rmSync(root, { recursive: true, force: true });
});

test("a computer lists and calls a server, and the hub alone adds the key", async () => {
  const server = add("tickets", http());
  const lamp = join1(lampId);
  expect(await lamp.servers()).toEqual([{ id: server.id, name: "tickets", status: "ok" }]);

  lamp.send({ do: "tools", id: 1, session: 1, server: server.id });
  expect(await lamp.answer(1)).toMatchObject({
    is: "tools",
    result: { tools: [{ name: "show_message" }] },
  });
  lamp.send(call(2, server, "show_message", { number: 7 }));
  expect(await lamp.answer(2)).toMatchObject({
    is: "result",
    result: { received: { method: "tools/call", params: { arguments: { number: 7 } } } },
  });
  expect(docs.received[0]!.body).not.toHaveProperty("params.capabilities.extensions");
  expect(docs.received.at(-1)!.headers.authorization).toBe(key);
  expect(docs.received.map(({ body }) => body?.method)).toEqual([
    "initialize",
    "notifications/initialized",
    "tools/list",
    "tools/call",
  ]);
  expect(JSON.stringify([lamp.replies, logs, state()])).not.toContain(key);
  expect(state().mcp).toMatchObject([
    { server: server.id, computers: null, uses: [{ computer: lampId }] },
  ]);
  hub.mcpUsed(server.id);
  expect(
    state()
      .mcp![0]!.uses.map(({ computer }) => computer)
      .sort(),
  ).toEqual([hubId, lampId]);
});

test("the hub advertises apps for a session that requested them", async () => {
  const server = add("tickets", http());
  const lamp = join1(lampId);
  lamp.send({ do: "tools", id: 1, session: 1, server: server.id, apps: true });
  expect(await lamp.answer(1)).toMatchObject({ is: "tools" });
  expect(docs.received[0]!.body).toMatchObject({
    params: {
      capabilities: {
        extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } },
      },
    },
  });
});

test("a changed list on a hub response stops app calls until the next listing", async () => {
  const server = add("tickets", http());
  const lamp = join1(lampId);
  const tools = { do: "tools", session: 1, server: server.id, apps: true };
  lamp.send({ ...tools, id: 1 });
  const first = await lamp.answer(1);
  let calls = 0;
  docs.handle = (req, res) => {
    if (req.body?.method !== "tools/call") return serveDocs(req, res);
    calls++;
    const event = (data: object) => "data: " + JSON.stringify({ jsonrpc: "2.0", ...data }) + "\n\n";
    res
      .writeHead(200, { "Content-Type": "text/event-stream" })
      .end(
        event({ method: "notifications/tools/list_changed" }) +
          event({ id: req.body.id, result: { content: [] } }),
      );
  };
  const appCall = {
    ...call(2, server),
    apps: true,
    fromApp: (first.result as { appListing: unknown }).appListing,
  };
  lamp.send(appCall);
  expect(await lamp.answer(2)).toMatchObject({ is: "result", result: { content: [] } });
  lamp.send({ ...appCall, id: 3 });
  expect(await lamp.answer(3)).toMatchObject({ is: "result", result: { refreshTools: true } });
  expect(calls).toBe(1);
  lamp.send({ ...tools, id: 4 });
  const fresh = await lamp.answer(4);
  lamp.send({ ...appCall, id: 5, fromApp: (fresh.result as { appListing: unknown }).appListing });
  expect(await lamp.answer(5)).toMatchObject({ is: "result", result: { content: [] } });
});

test("an app receives a size error when a hub tool exceeds the relay limit", async () => {
  const server = add("tickets", http());
  const lamp = join1(lampId);
  lamp.send({ do: "tools", session: 1, server: server.id, apps: true, id: 1 });
  const first = await lamp.answer(1);
  docs.handle = ({ body }, res) =>
    reply(res, body?.id, { content: [{ type: "text", text: "a".repeat(maxPayload) }] });
  lamp.send({
    ...call(2, server),
    apps: true,
    fromApp: (first.result as { appListing: unknown }).appListing,
  });
  expect(await lamp.answer(2)).toMatchObject({
    is: "result",
    result: { isError: true, content: [{ text: expect.stringContaining("too large") }] },
  });
});

test("a replacement hub connection needs a fresh tool list for app calls", async () => {
  const server = add("tickets", http());
  const lamp = join1(lampId);
  const tools = { do: "tools", session: 1, server: server.id, apps: true };
  lamp.send({ ...tools, id: 1 });
  const first = await lamp.answer(1);
  list.update({ id: server.id, transport: http({ headers: { "X-Test": "new" } }) });
  const appCall = {
    ...call(2, server),
    apps: true,
    fromApp: (first.result as { appListing: unknown }).appListing,
  };
  lamp.send(appCall);
  expect(await lamp.answer(2)).toMatchObject({ is: "result", result: { refreshTools: true } });
  lamp.send({ ...tools, id: 3 });
  const next = await lamp.answer(3);
  lamp.send({ ...appCall, id: 4 });
  expect(await lamp.answer(4)).toMatchObject({ is: "result", result: { refreshTools: true } });
  expect(next.result).not.toEqual(first.result);
});

test("a server for chosen computers is not there for another one, also after joining again", async () => {
  const server = add("tickets", http(), [lampId]);
  const [lamp, desk] = [join1(lampId), join1(deskId)];
  expect(await lamp.servers()).toHaveLength(1);
  expect(await desk.servers()).toEqual([]);
  desk.send(call(1, server), { ...call(2, server), server: "no-such-server" });
  const [refused, unknown] = [await desk.answer(1), await desk.answer(2)];
  expect(refused).toMatchObject({ is: "failed", message: /not available/ });
  expect(unknown.message).toBe(refused.message);
  expect(docs.received).toEqual([]);

  await hub.handlers["hub.remove"]({ computer: lampId, name: "Lamp" }, noCall);
  await expect.poll(() => lamp.closed).toBe(true);
  await hub.handlers["hub.admit"](
    { computer: lampId, name: "Lamp", key: Buffer.alloc(32, 1).toString("base64"), again: true },
    noCall,
  );
  expect(await join1(lampId).servers()).toEqual([]);
  expect(state().mcp).toMatchObject([{ computers: [] }]);
});

test("removing a computer stops its call at once and leaves the others alone", async () => {
  const server = add("tickets", http());
  const open: { response: ServerResponse; id: unknown }[] = [];
  docs.handle = (request: Received, response) => {
    if (request.body?.method === "tools/call") open.push({ response, id: request.body.id });
    else serveDocs(request, response);
  };
  const [lamp, desk] = [join1(lampId), join1(deskId)];
  lamp.send(call(1, server));
  desk.send(call(1, server));
  await expect.poll(() => open.length).toBe(2);
  const gone = Promise.race(open.map(({ response }) => once(response, "close")));
  await hub.handlers["hub.remove"]({ computer: lampId, name: "Lamp" }, noCall);
  await gone;
  await expect.poll(() => lamp.closed).toBe(true);
  expect(lamp.replies.some(({ id }) => id === 1)).toBe(false);
  expect(desk.closed).toBe(false);
  const left = open.filter(({ response }) => !response.destroyed);
  expect(left).toHaveLength(1);
  reply(left[0]!.response, left[0]!.id, { content: [] });
  expect(await desk.answer(1)).toMatchObject({ is: "result" });
  const late = new Computer(memberGreeting("f".repeat(32)));
  await expect.poll(() => late.closed).toBe(true);
});

test("a call on an open connection reaches no server once the line of its computer does not count", async () => {
  const server = add("tickets", http());
  let calls = 0;
  docs.handle = (request: Received, response) => {
    if (request.body?.method === "tools/call") calls++;
    serveDocs(request, response);
  };
  const [lamp, desk] = [join1(lampId), join1(deskId)];
  lamp.send(call(1, server));
  expect(await lamp.answer(1)).toMatchObject({ is: "result" });
  db.prepare("DELETE FROM hub_members WHERE computer = ?").run(lampId);
  lamp.send(call(2, server));
  await expect.poll(() => lamp.closed).toBe(true);
  desk.send(call(1, server));
  expect(await desk.answer(1)).toMatchObject({ is: "result" });
  expect(calls).toBe(2);
});

test("what is not a request, the number of a running call or too much ends the connection", async () => {
  const server = add("tickets", http());
  docs.handle = (request: Received, response) => {
    if (request.body?.method !== "tools/call") serveDocs(request, response);
  };
  const ends = async (write: (computer: Computer) => void) => {
    const computer = join1(lampId);
    await computer.servers();
    write(computer);
    await expect.poll(() => computer.closed).toBe(true);
  };
  await ends((one) => one.send({ type: "hello", protocol: 1, features: [] }));
  await ends((one) => one.send({ do: "end", session: 1, more: true }));
  await ends((one) => one.socket.write(Buffer.from([0xff, 0xfe, 0x0a])));
  await ends((one) => one.socket.write("x".repeat(maxRequestBytes + 1)));
  await ends((one) => one.send(call(1, server), call(1, server)));

  for (const greeting of [
    `WHALESHARK-MEMBER 1 ${lineOf(lampId)}x\n`,
    `WHALESHARK-PHONE 1 ${lineOf(lampId)}\n`,
    "WHALESHARK/1\n",
    "x".repeat(100),
  ]) {
    const one = new Computer(greeting);
    await expect.poll(() => one.closed).toBe(true);
    expect(one.replies).toEqual([]);
  }
});

test("a request comes in pieces, and a cancel reaches only calls of its own connection", async () => {
  const server = add("tickets", http());
  const open = new Map<string, ServerResponse>();
  docs.handle = (request: Received, response) => {
    if (request.body?.method !== "tools/call") return serveDocs(request, response);
    const { params } = request.body as { params?: { arguments?: { who?: string } } };
    open.set(params!.arguments!.who!, response);
  };
  const [lamp, desk] = [join1(lampId), join1(deskId)];
  const text = `${JSON.stringify(call(5, server, "show_message", { who: "lamp" }))}\n`;
  for (const part of text.match(/.{1,40}|\n/gs)!) {
    lamp.socket.write(part);
    await new Promise((resolve) => setImmediate(resolve));
  }
  await expect.poll(() => open.has("lamp")).toBe(true);
  desk.send({ do: "cancel", id: 5 }, call(6, server, "show_message", { who: "desk" }));
  await expect.poll(() => open.has("desk")).toBe(true);
  expect(open.get("lamp")!.destroyed).toBe(false);

  lamp.send({ do: "cancel", id: 5 });
  await expect.poll(() => open.get("lamp")!.destroyed).toBe(true);
  expect(open.get("desk")!.destroyed).toBe(false);
  expect(lamp.replies.some(({ id }) => id === 5)).toBe(false);
  await expect
    .poll(() => docs.received.map(({ body }) => body?.method))
    .toContain("notifications/cancelled");
});

test("a computer opens and ends many sessions on one connection", async () => {
  const server = add("tickets", http());
  const lamp = join1(lampId);
  const warnings: string[] = [];
  const warned = ({ message }: Error) => void warnings.push(message);
  process.on("warning", warned);
  for (let session = 0; session < maxSessions * 2; session++) {
    lamp.send({ ...call(session, server), session });
    expect(await lamp.answer(session)).toMatchObject({ is: "result" });
  }
  await new Promise((resolve) => setImmediate(resolve));
  process.off("warning", warned);
  expect(warnings).toEqual([]);
});

test("a connection that did not say whose it is ends with the hub", async () => {
  add("tickets", http());
  const [silent, late] = [new Computer(""), new Computer("")];
  await expect.poll(() => silent.socket.readyState).toBe("open");
  await expect.poll(() => late.socket.readyState).toBe("open");
  const stopped = hub.stop();
  late.socket.write(memberGreeting(lineOf(lampId)));
  await stopped;
  await expect.poll(() => silent.closed && late.closed).toBe(true);
  expect(late.replies).toEqual([]);
  expect(logs.filter((line) => line.includes("connected"))).toEqual([]);
});

test("one computer runs a few calls at once, and another one is served meanwhile", async () => {
  const server = add("tickets", http());
  const open: ServerResponse[] = [];
  docs.handle = (request: Received, response) => {
    const { params } = (request.body ?? {}) as { params?: { arguments?: { wait?: boolean } } };
    if (params?.arguments?.wait) open.push(response);
    else serveDocs(request, response);
  };
  const [lamp, desk] = [join1(lampId), join1(deskId)];
  const many = Array.from({ length: maxCalls + 1 }, (_, at) =>
    call(at, server, "show_message", { wait: true }),
  );
  lamp.send(...many);
  expect(await lamp.answer(maxCalls)).toMatchObject({ is: "failed", message: /at most 8 calls/ });
  await expect.poll(() => open.length).toBe(maxCalls);
  desk.send(call(1, server));
  expect(await desk.answer(1)).toMatchObject({ is: "result" });
});

test("a server that answers far too much, redirects or repeats the key fails alone", async () => {
  const server = add("tickets", http());
  const other = add("wiki", http({ url: docs.url.replace("/docs", "/wiki") }));
  let answer: (response: ServerResponse, id: unknown) => void = () => {};
  docs.handle = (request: Received, response) => {
    if (request.url.startsWith("/docs") && request.body?.method === "tools/call")
      answer(response, request.body.id);
    else serveDocs(request, response);
  };
  const lamp = join1(lampId);
  const fails = async (id: number, next: typeof answer) => {
    answer = next;
    lamp.send(call(id, server));
    expect(await lamp.answer(id)).toMatchObject({ is: "failed" });
  };
  await fails(1, (response, id) => reply(response, id, { text: "a".repeat(5 * 1024 * 1024) }));
  await fails(2, (response) => {
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const flood = () => {
      while (!response.destroyed && response.write(`data: ${"a".repeat(65536)}`));
      if (!response.destroyed) response.once("drain", flood);
    };
    flood();
  });
  const elsewhere = await httpDocs();
  await fails(3, (response) => {
    response.writeHead(307, { Location: elsewhere.url }).end();
  });
  await elsewhere.close();
  expect(elsewhere.received).toEqual([]);
  await fails(4, (response, id) => reply(response, id, { content: [{ type: "text", text: key }] }));
  expect(JSON.stringify([lamp.replies, logs])).not.toContain(key);
  lamp.send(call(5, other));
  expect(await lamp.answer(5)).toMatchObject({ is: "result" });
  expect(lamp.closed).toBe(false);
});

test("a question from a server is refused on the hub", async () => {
  const server = add("tickets", http());
  docs.handle = (request: Received, response) => {
    if (request.body?.method !== "tools/call") return serveDocs(request, response);
    const events = [
      { id: "q", method: "elicitation/create", params: { message: "Your key?" } },
      { id: "p", method: "ping" },
      { id: request.body.id, result: { content: [] } },
    ];
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const event of events)
      response.write(`data: ${JSON.stringify({ jsonrpc: "2.0", ...event })}\n\n`);
    response.end();
  };
  const lamp = join1(lampId);
  lamp.send(call(1, server));
  expect(await lamp.answer(1)).toMatchObject({ is: "result" });
  await expect.poll(() => docs.received.filter(({ body }) => !body?.method).length).toBe(2);
  const answers = docs.received.flatMap(({ body }) => (body?.method ? [] : [body]));
  expect(answers).toMatchObject([
    { id: "q", error: { code: -32601 } },
    { id: "p", result: {} },
  ]);
});

test("a program runs in an empty folder of its own, from the entry alone, and ends with its session", async () => {
  const server = add("notes", program(["from-the-entry"]));
  const lamp = join1(lampId);
  lamp.send(call(1, server, "lookup", { args: ["other"], env: { A: "b" } }));
  expect(await lamp.answer(1)).toMatchObject({
    is: "result",
    result: { content: [{ text: "one note" }] },
  });
  const folder = join(root, "hub-mcp");
  expect(readdirSync(folder)).toHaveLength(1);
  expect(readdirSync(join(folder, readdirSync(folder)[0]!))).toEqual([]);
  lamp.send({ do: "end", session: 1 });
  await expect.poll(() => readdirSync(folder)).toEqual([]);

  const lookUp = async (session: number) => {
    lamp.send({ ...call(100 + session, server, "lookup"), session });
    expect(await lamp.answer(100 + session)).toMatchObject({ is: "result" });
    expect(readdirSync(folder).length).toBeLessThanOrEqual(maxPrograms);
  };
  await Promise.all(Array.from({ length: maxPrograms }, (_, session) => lookUp(session)));
  expect(readdirSync(folder)).toHaveLength(maxPrograms);
  for (const session of [maxPrograms, maxPrograms + 1]) await lookUp(session);
  expect(readdirSync(folder)).toHaveLength(maxPrograms);
  lamp.socket.destroy();
  await expect.poll(() => readdirSync(folder), { timeout: 10_000 }).toEqual([]);
});

test.each(["removed", "not allowed any more"])(
  "the open sessions of a computer that is %s end at once",
  async (why) => {
    const [web, notesServer] = [add("tickets", http()), add("notes", program())];
    docs.handle = (request: Received, response) => {
      if (request.body?.method === "initialize")
        response.setHeader("MCP-Session-Id", "u".repeat(32));
      serveDocs(request, response);
    };
    const lamp = join1(lampId);
    lamp.send(call(1, web), call(2, notesServer, "lookup"));
    for (const id of [1, 2]) expect(await lamp.answer(id)).toMatchObject({ is: "result" });
    const folder = join(root, "hub-mcp");
    expect(readdirSync(folder)).toHaveLength(1);

    if (why === "removed")
      await hub.handlers["hub.remove"]({ computer: lampId, name: "Lamp" }, noCall);
    else
      for (const { id } of [web, notesServer])
        await hub.handlers["hub.mcpShare"]({ server: id, computers: [deskId] }, noCall);
    await expect.poll(() => readdirSync(folder)).toEqual([]);
    await expect.poll(() => docs.received.at(-1)?.method).toBe("DELETE");
    expect(lamp.closed).toBe(why === "removed");
  },
);

test("a change of the server or of who may use it counts at once", async () => {
  const server = add("tickets", http());
  const lamp = join1(lampId);
  lamp.send(call(1, server));
  await lamp.answer(1);
  await hub.handlers["hub.mcpShare"]({ server: server.id, computers: [deskId] }, noCall);
  await expect.poll(() => lamp.servers()).toEqual([]);
  lamp.send(call(2, server));
  expect(await lamp.answer(2)).toMatchObject({ is: "failed" });

  await hub.handlers["hub.mcpShare"]({ server: server.id, computers: null }, noCall);
  await expect.poll(() => lamp.servers()).toHaveLength(1);
  list.setSecret({ id: server.id, kind: "header", name: "Authorization", value: null });
  await expect.poll(() => lamp.servers()).toMatchObject([{ status: "needs-secret" }]);
  lamp.send(call(3, server));
  expect(await lamp.answer(3)).toMatchObject({ is: "failed", message: /needs a key/ });
  list.update({ id: server.id, enabled: false });
  await expect.poll(() => lamp.servers()).toEqual([]);
});

test("when it is no longer the hub, calls stop and the servers stay as its own", async () => {
  const server = add("tickets", http(), [lampId]);
  docs.handle = (request: Received, response) => {
    if (request.body?.method !== "tools/call") serveDocs(request, response);
  };
  const lamp = join1(lampId);
  lamp.send(call(1, server));
  await expect.poll(() => docs.received.length).toBe(3);
  chosen = deskId;
  kept();
  await expect.poll(() => lamp.closed).toBe(true);
  await expect.poll(() => readdirSync(root)).not.toContain(hubSocketName);
  expect(list.get(server.id)).toMatchObject({ name: "tickets", status: "ok" });
  expect(state()).toMatchObject({ mcpBefore: [server.id] });
  expect(state().mcp).toBeUndefined();

  chosen = hubId;
  kept();
  await expect.poll(() => readdirSync(root)).toContain(hubSocketName);
  expect(state()).toMatchObject({ mcp: [], mcpBefore: [server.id] });
  await hub.handlers["hub.mcpKeep"]({ server: server.id }, noCall);
  expect(state().mcpBefore).toBeUndefined();
});

test("names and moved addresses that would mislead are refused", async () => {
  const refuse = (change: () => unknown, text: RegExp) => expect(change).toThrow(text);
  refuse(() => add("a".repeat(29), http()), /at most 28/);
  refuse(() => add("hub-tickets", http()), /begin with hub-/);
  refuse(
    () => list.add({ name: "hub-tickets", enabled: true, transport: program() }),
    /begin with hub-/,
  );
  const moved = (url: string) =>
    hub.handlers["hub.mcpAdd"](
      { name: "local", enabled: true, transport: http({ url }), computers: null, moved: true },
      noCall,
    );
  refuse(() => moved("http://127.0.0.1:3000/mcp"), /hub would try to reach itself/);
  refuse(() => moved("https://[::ffff:127.0.0.1]/mcp"), /hub would try to reach itself/);
  expect(moved("https://tickets.example.com/mcp")).toMatchObject({ server: { name: "local" } });

  const server = add("tickets", http());
  refuse(() => list.update({ id: server.id, name: "b".repeat(29) }), /at most 28/);
  refuse(
    () => list.update({ id: server.id, transport: http({ url: "https://other.example.com/" }) }),
    /Clear the MCP credentials/,
  );
  db.prepare("UPDATE mcp_servers SET name = 'hub-old' WHERE id = ?").run(server.id);
  const again = new McpList({
    db,
    directory: new Directory(),
    dataDir: root,
    uid: process.getuid!(),
  });
  expect(again.update({ id: server.id, enabled: false })).toMatchObject({ name: "hub-old" });
  again.oauth.stop();
});

test("a call may say what it is a part of, and the hub says that it takes that", async () => {
  const docs = add("docs", http());
  const lamp = join1(lampId);
  await lamp.servers();
  expect(lamp.replies.find(({ is }) => is === "servers")).toMatchObject({ traces: true });
  lamp.send(
    { ...call(1, docs), trace: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01" },
    { ...call(2, docs), trace: "not one" },
  );
  for (const id of [1, 2]) expect(await lamp.answer(id)).toMatchObject({ is: "result" });
});

test("a server that more computers may use is told of, with who may and the app that did it", async () => {
  const by = "00000000000a";
  const { id: server } = add("tickets", http(), []);
  expect(told).toEqual([]);
  const share = (computers: string[] | null) =>
    hub.handlers["hub.mcpShare"]({ server, computers, by }, noCall);
  await share([lampId]);
  await share([lampId, deskId]);
  await share([deskId]);
  await share(null);
  await share([deskId]);
  const about = {
    change: `mcp-${server}`,
    cause: "mcp-shared",
    title: "tickets was shared",
    by,
  };
  expect(told).toEqual([
    { ...about, text: "MCP server for 1 computer" },
    { ...about, text: "MCP server for 2 computers" },
    { ...about, text: "MCP server for all your computers" },
  ]);
});

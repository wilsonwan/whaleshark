import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { Directory } from "../directory.ts";
import { GivenSecrets } from "../given-secrets.ts";
import { McpApps } from "../mcp/apps.ts";
import * as commands from "../mcp/command.ts";
import type { Command } from "../mcp/command.ts";
import { Programs } from "../program.ts";
import { McpList } from "../mcp/list.ts";
import { memoryDatabase } from "../test-connection.ts";
import { TestClock } from "../test-sessions.ts";
import { CommandRelay, perMachine, type RelaySession } from "./command-relay.ts";
import { maxPayload, maxPending } from "./relay-buffers.ts";
import type { RelayAnswer } from "./relay-link.ts";
import { decodeMessage } from "./relay-message.ts";
import { TokenStore } from "./tokens.ts";

class Answer extends Writable implements RelayAnswer {
  headersSent = false;
  status?: number;
  session?: string;
  bytes = 0;
  messages: Record<string, unknown>[] = [];

  writeHead(status: number, headers?: Record<string, string>) {
    this.headersSent = true;
    this.session = headers?.["Mcp-Session-Id"];
    this.status = status;
    return this;
  }
  flushHeaders() {}
  override _write(bytes: Buffer, _: BufferEncoding, done: () => void) {
    this.bytes += bytes.length;
    const text = bytes.toString();
    this.messages.push(JSON.parse(text.slice(text.indexOf("{"))));
    done();
  }
}

const initialize = {
  protocolVersion: "2025-11-25",
  capabilities: {},
  clientInfo: { name: "tester", version: "1" },
};
const script = fileURLToPath(new URL("../mcp/stdio-watch.ts", import.meta.url));
const tool = { name: "read", arguments: { file: "notes.txt" } };
let clock: TestClock, list: McpList, relay: CommandRelay, apps: McpApps, command: Command;
let folder: string, history: string, id: string, trusted: boolean;
let working: (session: string) => Promise<{ path: string }>;
let started: number[], stopped: number[], logs: string[];
const mode = (value: string) => writeFileSync(history + ".mode", value);
const recorded = () =>
  readFileSync(history, "utf8")
    .trim()
    .split("\n")
    .map((line) => line.split(" ")[0]);
const waitFor = (event: string, times = 1) =>
  vi.waitFor(() => expect(recorded().filter((one) => one === event)).toHaveLength(times));
const exited = (n: number) => vi.waitFor(() => expect(stopped).toHaveLength(n));

function client(session: string, context: Partial<RelaySession> = {}, server = id) {
  const { grant } = new TokenStore().issue(session, clock.now());
  const offered = relay.offer(
    grant,
    {
      agent: "fake",
      project: "project",
      env: {},
      secrets: new GivenSecrets(),
      ...context,
    },
    "http://localhost/mcp",
  );
  offered.confirmServers(offered.servers.map((row) => row.name));
  let next = 0;
  let identity: string | undefined;
  const post = async (body: object, answer = new Answer()) => {
    const route = relay.find(grant, server);
    if (!route) throw Error("Server withdrawn");
    const link = identity ? [...route.links].find((one) => one.id === identity) : undefined;
    if (identity && !link) throw Error("Link closed");
    const headers = {
      accept: "application/json, text/event-stream",
      ...(identity && { "mcp-session-id": identity }),
    };
    const complete = once(answer, "finish");
    relay.handle(
      route,
      { method: "POST", headers },
      answer,
      decodeMessage(Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...body }))),
      clock.now(),
      link,
    );
    await complete;
    if (answer.session) identity = answer.session;
    return answer;
  };
  const send = (method: string, params?: object, requestId?: string | number) =>
    post({
      id: method.startsWith("notifications/") ? undefined : (requestId ?? next++),
      method,
      params,
    });
  const open = async (params = initialize, initId: string | number = 0) => {
    next = 1;
    const reply = await send("initialize", params, initId);
    expect(reply.session).toBeTruthy();
    expect(reply.messages.at(-1)).toMatchObject({
      id: initId,
      result: { protocolVersion: params.protocolVersion, instructions: "Choose a file." },
    });
    expect((await send("notifications/initialized")).status).toBe(202);
    return reply;
  };
  const request = async (method: string, params?: object) =>
    (await send(method, params)).messages.at(-1)!;
  const tools = async () => {
    const first = await request("tools/list");
    const result = first.result as { tools: unknown[]; nextCursor: string };
    expect(result.nextCursor).toBeTruthy();
    expect(result.nextCursor).not.toContain("child-");
    const second = await request("tools/list", { cursor: result.nextCursor });
    expect(second.result).not.toHaveProperty("nextCursor");
    return {
      cursor: result.nextCursor,
      list: [...result.tools, ...(second.result as { tools: unknown[] }).tools],
    };
  };
  return {
    post,
    send,
    open,
    request,
    tools,
    offered,
    route: () => relay.find(grant, server),
    revoke: () => relay.revoke(grant),
  };
}

beforeEach(({ onTestFinished }) => {
  folder = mkdtempSync(join(tmpdir(), "local-command-"));
  const db = memoryDatabase();
  onTestFinished(() => {
    db.close();
    rmSync(folder, { recursive: true, force: true });
  });
  history = join(folder, "events");
  writeFileSync(history, "");
  mode("normal");
  clock = new TestClock();
  apps = new McpApps();
  trusted = true;
  started = [];
  stopped = [];
  logs = [];
  working = async () => ({ path: folder });
  list = new McpList(
    {
      db,
      directory: new Directory(),
      dataDir: folder,
      uid: process.getuid!(),
    },
    clock,
  );
  command = {
    kind: "command",
    command: process.execPath,
    args: [script],
    env: { HISTORY: history, MODE: "saved" },
    secretEnv: [],
  };
  id = list.add({ name: "files", enabled: true, transport: command }).id;
  relay = new CommandRelay({
    apps,
    list,
    clock,
    folder: (session) => working(session),
    trusted: () => trusted,
    notice: (_, text) => logs.push(text),
    log: (line) => logs.push(line),
    processesFor: () => ({ add: (pid) => started.push(pid), remove: (pid) => stopped.push(pid) }),
  });
});

afterEach(async () => {
  await relay.stop();
  expect(stopped.toSorted((a, b) => a - b)).toEqual(started.toSorted((a, b) => a - b));
  expect(clock.pending).toBe(0);
  expect(relay.budget.take(maxPending)).toBe(true);
  for (const value of [folder, script, tool.arguments.file, "Found"])
    expect(logs.join("\n")).not.toContain(value);
});

test.each(["refused", "ordinary"] as const)(
  "a %s batch start reports a safe error at initialization and on demand",
  async (kind) => {
    const system = new Programs(true, {
      isFile: (file) => file.endsWith(".cmd"),
      checkExecute: vi.fn(),
      readLauncher: () => {
        if (kind === "ordinary") throw new Error("private-value");
        return undefined;
      },
    });
    const message =
      kind === "refused"
        ? "Cannot pass a line break, NUL, double quote, % or ! to a Windows batch file."
        : "The MCP server files could not be started.";
    const start = commands.startCommand;
    const starts = vi.spyOn(commands, "startCommand").mockImplementation((options) =>
      start(
        {
          ...options,
          command: {
            ...options.command,
            command: "C:\\Tools\\server.cmd",
            args: ["private-value%"],
          },
        },
        system,
      ),
    );
    try {
      const initial = await client("first").request("initialize", initialize);
      expect(initial.error).toEqual({ code: -32000, message });
      starts.mockImplementationOnce(({ output }) => {
        const input = new Writable({
          write(chunk: Buffer, _, done) {
            const request = JSON.parse(chunk.toString());
            if (request.method === "initialize") {
              const result = {
                protocolVersion: initialize.protocolVersion,
                capabilities: {},
                serverInfo: { name: "test", version: "1" },
                instructions: "Choose a file.",
              };
              queueMicrotask(() =>
                output(
                  Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n"),
                ),
              );
            }
            done();
          },
        });
        return {
          input,
          async stop() {
            input.destroy();
          },
        };
      });
      const second = client("second");
      await second.open();
      const replies = await Promise.all([
        second.request("tools/call", tool),
        second.request("tools/call", tool),
      ]);
      expect(replies).toMatchObject([1, 2].map((id) => ({ id, error: { code: -32000, message } })));
      expect(starts).toHaveBeenCalledTimes(3);
      expect(started).toEqual([]);
      expect(logs.join("\n")).not.toContain("private-value");
    } finally {
      starts.mockRestore();
    }
  },
);

async function discover() {
  const first = client("first");
  const original = await first.open();
  const listing = await first.tools();
  await exited(1);
  return { first, original, listing };
}

async function discoverRoots(session: string) {
  mode("roots");
  const current = client(session);
  await current.open({ ...initialize, capabilities: { roots: {} } });
  const stream = new Answer();
  const pending = current.post({ method: "tools/list", id: "list" }, stream);
  await vi.waitFor(() => expect(stream.messages[0]).toBeDefined());
  expect(stream.messages[0]).toMatchObject({ id: "roots", method: "roots/list" });
  const uri = "file:///" + session;
  expect((await current.post({ id: "roots", result: { roots: [{ uri }] } })).status).toBe(202);
  expect((await pending).messages.at(-1)).toMatchObject({
    id: "list",
    result: { tools: [{ description: uri }] },
  });
  return current;
}

test("answering a server request during discovery does not keep the command running", async () => {
  const first = await discoverRoots("first");
  await exited(1);
  expect((await first.tools()).list).toMatchObject([
    { description: "file:///first" },
    { name: "search" },
  ]);
  expect(started).toHaveLength(1);
});

test("identical clients with different roots each discover their own tool descriptions", async () => {
  const first = await discoverRoots("first");
  await discoverRoots("second");
  await exited(2);
  expect((await first.tools()).list[0]).toMatchObject({ description: "file:///first" });
  expect(started).toHaveLength(2);
});

test("a restarted on-demand command can send a full 4 MiB event but no more", async () => {
  const { first } = await discover();
  expect(relay.budget.take(maxPending)).toBe(false);
  const empty = await first.send("size", { length: 0 });
  const length = maxPayload - empty.bytes;
  expect((await first.send("size", { length })).bytes).toBe(maxPayload);
  const over = await first.send("size", { length: length + 1 });
  expect(over.bytes).toBeLessThan(200);
  expect(over.messages).toMatchObject([{ error: { message: "The MCP server connection ended." } }]);
});

test("sessions share complete tool descriptions and no child, cursor, session or request ids", async () => {
  const { listing, original } = await discover();
  expect(listing.list).toMatchObject([
    {
      name: "read",
      inputSchema: { properties: { file: { type: "string" } } },
      annotations: { readOnlyHint: true },
    },
    { name: "search", _meta: { ui: { resourceUri: "ui://files/view" } } },
  ]);
  const second = client("second");
  const reply = await second.open(initialize, "different");
  expect(reply.session).not.toBe(original.session);
  expect(reply.messages[0]!.result).not.toHaveProperty("_meta");
  const next = await second.tools();
  expect(next.list).toEqual(listing.list);
  expect(next.cursor).not.toBe(listing.cursor);
  expect(recorded()).toEqual(["start", "initialize", "ready", "first", "second", "exit"]);
  const calls = await Promise.all([
    second.request("tools/call", tool),
    second.request("tools/call", tool),
  ]);
  expect(calls).toMatchObject([
    { id: 3, result: { pid: started[1], content: [{ text: "Found" }] } },
    { id: 4, result: { pid: started[1], content: [{ text: "Found" }] } },
  ]);
  expect(recorded().slice(6)).toEqual(["start", "initialize", "ready", "call", "call"]);
  expect(started).toHaveLength(2);
  expect(await second.request("inspect")).toMatchObject({
    result: { folder, mode: "saved", pid: started[1] },
  });
  clock.advance(599_999);
  expect(stopped).toHaveLength(1);
  clock.advance(1);
  await exited(2);
  expect(await second.request("tools/call", tool)).toMatchObject({
    id: 6,
    result: { pid: started[2] },
  });
  expect(recorded().filter((event) => event === "call")).toHaveLength(3);
});

test("work arriving during discovery keeps the process, and the next connection honors an edit", async () => {
  mode("pause-list");
  const first = client("one");
  await first.open();
  const listing = first.request("tools/list");
  await waitFor("first");
  expect(await first.request("tools/call", tool)).toMatchObject({ result: { pid: started[0] } });
  expect(await listing).toMatchObject({ result: { tools: [{ name: "read" }] } });
  list.update({ id, transport: { ...command, startWithSession: true } });
  const second = client("two");
  await second.open();
  await waitFor("ready", 2);
  expect(started).toHaveLength(2);
  clock.advance(600_000);
  await exited(1);
  expect(stopped).toEqual([started[0]]);
  expect(await second.request("inspect")).toMatchObject({ result: { pid: started[1] } });
  second.revoke();
  await exited(2);
});

test("a warm tool list registers app metadata and a resource read can wake the command", async () => {
  const first = client("one", { agent: "codex" });
  await first.open();
  await first.tools();
  await exited(1);
  const next = client("two", { agent: "codex" });
  await next.open();
  await next.tools();
  expect(started).toHaveLength(1);
  const { result } = await next.request("tools/call", tool);
  const app = next.offered.mcpApp(
    "files",
    tool.name,
    tool.arguments,
    result as Record<string, unknown>,
  );
  expect(app).toBeTruthy();
  clock.advance(600_000);
  await exited(2);
  expect(await apps.request({ session: "two", app: app! })).toMatchObject({ html: "View" });
  expect(started).toHaveLength(3);
});

test.each(["fail", "exit", "stall"])(
  "a %s during a shared start fails callers and permits another attempt",
  async (failure) => {
    const { first } = await discover();
    mode(failure);
    const calls = [first.request("tools/call", tool), first.request("tools/call", tool)];
    if (failure === "stall") {
      await waitFor("initialize", 2);
      clock.advance(30_000);
    }
    for (const reply of await Promise.all(calls)) expect(reply.error).toBeDefined();
    await exited(2);
    expect(recorded()).not.toContain("call");
    mode("normal");
    expect(await first.request("tools/call", tool)).toHaveProperty("result.pid", started[2]);
    expect(recorded().filter((event) => event === "call")).toHaveLength(1);
  },
);

test.each(["cycle", "broken"])(
  "a %s on the second page never publishes a partial list",
  async (failure) => {
    mode(failure);
    const first = client("first");
    await first.open();
    expect(await first.request("tools/list")).toHaveProperty("error");
    await exited(1);
    mode("normal");
    const next = client("next");
    await next.open();
    expect((await next.tools()).list).toHaveLength(2);
    await exited(2);
  },
);

test("a call that loses its reply is never replayed", async () => {
  const { first } = await discover();
  mode("drop");
  expect(await first.request("tools/call", tool)).toHaveProperty("error");
  await exited(2);
  expect(recorded().filter((event) => event === "call")).toHaveLength(1);
});

test("a tool change notifies the agent and invalidates discovery for the next connection", async () => {
  const { first } = await discover();
  mode("changed");
  const call = await first.send("tools/call", tool);
  expect(call.messages).toMatchObject([
    { method: "notifications/tools/list_changed" },
    { result: { pid: started[1] } },
  ]);
  expect(await first.request("tools/list")).toMatchObject({
    result: { tools: [{ name: "recent" }] },
  });
  const second = client("second");
  await second.open();
  expect((await second.tools()).list).toMatchObject([{ name: "recent" }, { name: "search" }]);
  await exited(2);
  expect(started).toHaveLength(3);
});

test("a catalogue lasts fifteen minutes from discovery, regardless of later connections", async () => {
  const { first, listing } = await discover();
  clock.advance(899_999);
  const warm = client("warm");
  await warm.open();
  await warm.tools();
  expect(started).toHaveLength(1);
  clock.advance(1);
  mode("changed");
  const next = client("new");
  await next.open();
  expect((await next.tools()).list[0]).toMatchObject({ name: "recent" });
  await exited(2);
  expect(await first.request("tools/list", { cursor: listing.cursor })).toHaveProperty("error");
  expect((await first.tools()).list[0]).toMatchObject({ name: "recent" });
  expect(started).toHaveLength(2);
});

test("a command announcing its tools on initialization can finish discovery", async () => {
  mode("announce");
  const first = client("first");
  await first.open();
  const reply = await first.send("tools/list");
  expect(reply.messages).toMatchObject([
    { method: "notifications/tools/list_changed" },
    { result: { tools: [{ name: "read" }] } },
  ]);
  await exited(1);
  expect(recorded().filter((event) => event === "first")).toHaveLength(2);
  const next = client("second");
  await next.open();
  expect((await next.tools()).list).toMatchObject([{ name: "read" }, { name: "search" }]);
  expect(started).toHaveLength(1);
});

test("a change on page two restarts discovery for waiting clients and refreshes tool metadata", async () => {
  mode("pause-second");
  const first = client("first", { agent: "codex" });
  await first.open();
  const listing = first.tools();
  await waitFor("second");
  mode("changed");
  expect(await first.request("tools/call", tool)).toHaveProperty("result");
  expect((await listing).list).toMatchObject([{ name: "recent" }, { name: "search" }]);
  mode("normal");
  const { result } = await first.request("tools/call", { ...tool, name: "recent" });
  expect(
    first.offered.mcpApp("files", "recent", tool.arguments, result as Record<string, unknown>),
  ).toBeTruthy();
  clock.advance(600_000);
  await exited(1);
  expect((await first.tools()).list[0]).toMatchObject({ name: "recent" });
  const next = client("second", { agent: "codex" });
  await next.open();
  expect((await next.tools()).list[0]).toMatchObject({ name: "recent" });
  expect(started).toHaveLength(1);
});

test("a late discovery reply cannot close a command that has begun doing work", async () => {
  mode("pause-list");
  const first = client("first");
  await first.open();
  const listing = first.request("tools/list");
  await waitFor("first");
  expect(await first.request("inspect")).toHaveProperty("result.pid", started[0]);
  clock.advance(30_000);
  expect(await listing).toHaveProperty("error");
  mode("normal");
  expect(await first.request("tools/call", tool)).toHaveProperty("result.pid", started[0]);
  const next = client("next");
  await next.open();
  await next.tools();
  expect(started).toHaveLength(2);
});

test("a dormant session can list even when all slots are reserved, but starting a tool must wait for capacity", async () => {
  const { first } = await discover();
  const other = list.add({ name: "other", enabled: true, transport: command });
  let resume!: () => void;
  const held = new Promise<void>((resolve) => {
    resume = resolve;
  });
  let waiting = 0;
  working = async (session) => {
    if (session.startsWith("busy")) {
      waiting++;
      await held;
    }
    return { path: folder };
  };
  const grants = Array.from({ length: perMachine }, (_, n) => client("busy" + n, {}, other.id));
  const pending = grants.map((busy) => busy.request("initialize", initialize));
  await vi.waitFor(() => expect(waiting).toBe(perMachine));
  const warm = client("warm");
  await warm.open();
  await warm.tools();
  expect(started).toHaveLength(1);
  expect(await first.request("tools/call", tool)).toMatchObject({
    error: { message: "Too many MCP servers are running" },
  });
  for (const busy of grants) busy.revoke();
  resume();
  await Promise.all(pending);
  expect(await first.request("tools/call", tool)).toHaveProperty("result.pid", started[1]);
  expect(recorded().filter((event) => event === "call")).toHaveLength(1);
});

test("a preference edit leaves pending work alone and each connection keeps the mode it opened with", async () => {
  const { first } = await discover();
  await first.request("tools/call", tool);
  clock.advance(599_999);
  mode("hold");
  const pending = first.request("tools/call", tool);
  await waitFor("call", 2);
  clock.advance(1);
  list.update({ id, transport: { ...command, startWithSession: true } });
  await first.send("notifications/release");
  expect(await pending).toMatchObject({ result: { content: [{ text: "Released" }] } });
  const every = client("every");
  await every.open();
  await waitFor("ready", 3);
  list.update({ id, transport: { ...command, startWithSession: false } });
  const dormant = client("dormant");
  await dormant.open();
  await dormant.tools();
  expect(started).toHaveLength(3);
  clock.advance(600_000);
  await exited(2);
  expect(stopped).toEqual(started.slice(0, 2));
  clock.advance(900_000);
  expect(await every.request("inspect")).toHaveProperty("result.pid", started[2]);
});

test("a private value reflected in a list neither reaches an agent nor warms the catalogue", async () => {
  const value = randomUUID();
  list.update({ id, transport: { ...command, secretEnv: ["KEY"] } });
  list.setSecret({ id, kind: "env", name: "KEY", value });
  mode("reflect");
  const first = client("first");
  await first.open();
  const reply = await first.request("tools/list");
  expect(reply).toHaveProperty("error");
  expect(JSON.stringify(reply)).not.toContain(value);
  await exited(1);
  mode("normal");
  const next = client("second");
  await next.open();
  await next.tools();
  await exited(2);
  expect(logs.join(" ")).not.toContain(value);
});

test("only matching folders, effective environments, agents and initialization contexts share discovery", async () => {
  await discover();
  const changedFolder = join(folder, "another");
  mkdirSync(changedFolder);
  working = async (session) => ({ path: session === "other-place" ? changedFolder : folder });
  const different = [
    client("other-place"),
    client("language", { env: { LANG: "C" } }),
    client("agent", { agent: "other" }),
    client("protocol"),
    client("capabilities"),
  ];
  for (const [index, current] of different.entries()) {
    const params = {
      ...initialize,
      ...(index === 3 && { protocolVersion: "2025-06-18" }),
      ...(index === 4 && { capabilities: { roots: { listChanged: true } } }),
    };
    await current.open(params);
    await current.tools();
    await exited(index + 2);
  }
  const same = client("same", { env: { MODE: "overridden", UNRELATED: randomUUID() } });
  await same.open(initialize, "fresh-id");
  await same.tools();
  expect(started).toHaveLength(6);
  expect(await different[0]!.request("inspect")).toMatchObject({
    result: { folder: changedFolder },
  });
});

test("a command edit and key rotation invalidate old catalogues, even if the previous key returns", async () => {
  const { first } = await discover();
  const transport = { ...command, env: { ...command.env, MODE: "updated" }, secretEnv: ["KEY"] };
  list.update({ id, transport });
  expect(first.route()).toBeUndefined();
  const missing = client("missing");
  expect((await missing.send("initialize", initialize)).messages[0]).toMatchObject({
    error: { message: expect.stringContaining("needs a secret") },
  });
  const rotate = (value: string) => list.setSecret({ id, kind: "env", name: "KEY", value });
  const key = randomUUID();
  rotate(key);
  const configured = client("configured");
  await configured.open();
  await configured.tools();
  await exited(2);
  expect(await configured.request("inspect")).toMatchObject({ result: { mode: "updated" } });
  rotate(randomUUID());
  await exited(3);
  expect(configured.route()?.links.size).toBe(0);
  rotate(key);
  const fresh = client("fresh");
  await fresh.open();
  await fresh.tools();
  await exited(4);
  expect(logs.join(" ")).not.toContain(key);
});

test("cancelling every waiter before startup never sends a call and leaves a reusable connection", async () => {
  const { first } = await discover();
  mode("stall");
  const a = first.send("tools/call", tool, "a");
  const b = first.send("tools/call", tool, "b");
  await waitFor("initialize", 2);
  await first.send("notifications/cancelled", { requestId: "a" });
  await first.send("notifications/cancelled", { requestId: "b" });
  expect((await a).messages).toEqual([]);
  expect((await b).messages).toEqual([]);
  await exited(2);
  mode("normal");
  expect(await first.request("tools/call", tool)).toHaveProperty("result");
  expect(recorded().filter((line) => line === "call")).toHaveLength(1);
});

test.each(["remove", "disable", "agent", "project", "revoke", "trust", "stop"])(
  "a pending folder cannot revive a command after %s",
  async (reason) => {
    const { first } = await discover();
    let resume!: () => void;
    let entered = false;
    const waiting = new Promise<void>((resolve) => {
      resume = resolve;
    });
    working = async () => {
      entered = true;
      await waiting;
      return { path: folder };
    };
    const pending = first.request("tools/call", tool);
    await vi.waitFor(() => expect(entered).toBe(true));
    if (reason === "remove") list.remove(id);
    if (reason === "disable") list.update({ id, enabled: false });
    if (reason === "agent" || reason === "project")
      list.setSwitch({
        server: id,
        scope: reason,
        id: reason === "agent" ? "fake" : "project",
        on: false,
      });
    if (reason === "revoke") first.revoke();
    if (reason === "trust") {
      trusted = false;
      relay.trustChanged("project");
      trusted = true;
    }
    if (reason === "stop") await relay.stop();
    expect(await pending).toHaveProperty("error");
    resume();
    await new Promise((resolve) => setImmediate(resolve));
    expect(started).toHaveLength(1);
    if (reason === "trust") expect(first.route()?.links.size).toBe(0);
    else expect(first.route()).toBeUndefined();
  },
);

test.each(["remove", "disable"])(
  "%s ends all active, waiting, discovering and every-session groups",
  async (action) => {
    const { first } = await discover();
    const waiting = client("waiting");
    await waiting.open();
    mode("hold");
    const active = first.request("tools/call", tool);
    await waitFor("call");
    mode("stall");
    const starting = waiting.request("tools/call", tool);
    await waitFor("initialize", 3);
    mode("pause-list");
    const discovering = client("discovering", { env: { LANG: "C" } });
    await discovering.open();
    const listing = discovering.request("tools/list");
    await waitFor("first", 2);
    list.update({ id, transport: { ...command, startWithSession: true } });
    const every = client("every");
    await every.open();
    await waitFor("ready", 4);
    expect(stopped).toHaveLength(1);
    if (action === "remove") list.remove(id);
    else list.update({ id, enabled: false });
    for (const answer of await Promise.all([active, starting, listing]))
      expect(answer).toHaveProperty("error");
    for (const connected of [first, waiting, discovering, every])
      expect(connected.route()).toBeUndefined();
    await exited(5);
    for (const pid of started)
      expect(() => process.kill(-pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
    expect(recorded().filter((event) => event === "call")).toHaveLength(1);
  },
);

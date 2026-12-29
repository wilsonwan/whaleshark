import { request } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { GivenSecrets } from "../given-secrets.ts";
import { Directory } from "../directory.ts";
import { httpDocs } from "../mcp/http-docs.ts";
import { McpApps } from "../mcp/apps.ts";
import { McpList } from "../mcp/list.ts";
import { memoryDatabase } from "../test-connection.ts";
import { TestClock } from "../test-sessions.ts";
import { RelayBudget, maxPending } from "./relay-buffers.ts";
import { ToolsEndpoint, type SessionTools } from "./endpoint.ts";
import { catalogueOf } from "./find-tools.ts";
import { firstTools } from "./first-tools.ts";
import type { AdapterTools } from "../adapter.ts";

vi.setConfig({ testTimeout: 20000 });
const script = fileURLToPath(new URL("../mcp/stdio-notes.ts", import.meta.url));
const command = {
  kind: "command" as const,
  command: "node",
  args: [script, "$KEY; echo literal"],
  env: { MODE: "configured-mode" },
  secretEnv: ["KEY"],
  startWithSession: true,
};
const init = {
  jsonrpc: "2.0",
  id: 0,
  method: "initialize",
  params: {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "client", version: "1" },
  },
};
const ready = { jsonrpc: "2.0", method: "notifications/initialized" };
const call = (id: string | number, method: string) => ({ jsonrpc: "2.0", id, method });
let apps: McpApps;
let root: string,
  folder: string,
  list: McpList,
  endpoint: ToolsEndpoint,
  service: SessionTools,
  clock: TestClock;
let id: string, secret: string, trusted: boolean, tools: AdapterTools;
let logs: string[], notices: string[], started: number[], removed: number[], record: boolean;
let working: () => Promise<{ path: string }>;
const given = new GivenSecrets();
given.add(1, "session-private");
const session = (agent = "fake") => ({
  agent,
  project: "project",
  env: {
    PATH: dirname(process.execPath),
    HOME: root,
    LC_ALL: "C",
    TOKEN: randomUUID(),
    OTHER: randomUUID(),
  },
  secrets: given,
});
const rotate = (value: string | null) => list.setSecret({ id, kind: "env", name: "KEY", value });
const grant = (name = "one", agent = "fake") => {
  const { tools } = service.grant(name, session(agent));
  tools.confirmServers!(tools.servers.map((server) => server.name));
  return tools;
};
function send(
  body: unknown,
  link?: string,
  access = tools,
  url = access.servers[0]!.url,
  method = "POST",
  extra: Record<string, string> = {},
) {
  return fetch(url, {
    method,
    headers: {
      accept: "application/json, text/event-stream",
      authorization: "Bearer " + access.token,
      "content-type": "application/json",
      ...(link && { "mcp-session-id": link }),
      ...extra,
    },
    body: method === "POST" ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
    signal: AbortSignal.timeout(12000),
  });
}
async function* liveEvents(res: Response) {
  let pending = "";
  for await (const chunk of res.body!.pipeThrough(new TextDecoderStream())) {
    const lines = (pending + chunk).split("\n");
    pending = lines.pop()!;
    for (const line of lines)
      if (line.startsWith("data: ")) yield JSON.parse(line.slice(6)) as Record<string, unknown>;
  }
  expect(pending).toBe("");
}
async function events(res: Response) {
  const messages = [];
  for await (const message of liveEvents(res)) messages.push(message);
  return messages;
}
async function ask(link: string, id: string | number) {
  const stream = liveEvents(await send(call(id, "ask"), link));
  expect((await stream.next()).value).toEqual({
    jsonrpc: "2.0",
    method: "notifications/info",
    params: { n: 2 },
  });
  expect((await send({ jsonrpc: "2.0", method: "notifications/continue" }, link)).status).toBe(202);
  expect((await stream.next()).value).toEqual({
    jsonrpc: "2.0",
    id,
    method: "roots/list",
    params: { extra: true },
  });
  return stream;
}
async function open(access = tools) {
  const response = await send(init, undefined, access);
  expect(response.status).toBe(200);
  const link = response.headers.get("mcp-session-id");
  expect(link).toMatch(/^[a-f0-9-]{36}$/);
  expect(await events(response)).toEqual([
    {
      jsonrpc: "2.0",
      id: 0,
      result: {
        protocolVersion: init.params.protocolVersion,
        serverInfo: { name: "notes", version: "1" },
        capabilities: { tools: {} },
        extra: "unchanged",
      },
    },
  ]);
  expect((await send(ready, link!, access)).status).toBe(202);
  return link!;
}
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "relay-"));
  folder = join(root, "worktree");
  mkdirSync(folder);
  clock = new TestClock();
  logs = [];
  notices = [];
  started = [];
  removed = [];
  trusted = true;
  record = true;
  working = async () => ({ path: folder });
  list = new McpList({
    db: memoryDatabase(),
    directory: new Directory(),
    dataDir: root,
    uid: process.getuid!(),
  });
  id = list.add({ name: "notes", enabled: true, transport: command }).id;
  secret = randomUUID();
  rotate(secret);
  const log = (line: string) => logs.push(line);
  endpoint = await ToolsEndpoint.open({ version: "1", clock, log });
  service = endpoint.serve({
    catalogue: catalogueOf(firstTools()),
    clock,
    sessions: () => {
      throw new Error("Unexpected catalogue call");
    },
  });
  apps = new McpApps();
  service.relay!({
    apps,
    clock,
    log,
    list,
    folder: () => working(),
    notice: (_, text) => notices.push(text),
    trusted: () => trusted,
    processesFor: () => ({
      add: (pid) => {
        started.push(pid);
        if (!record) throw new Error(secret);
      },
      remove: (pid) => removed.push(pid),
    }),
  });
  tools = grant();
});
afterEach(async () => {
  await endpoint.stop();
  rmSync(root, { recursive: true, force: true });
  expect(removed.toSorted((a, b) => a - b)).toEqual(started.toSorted((a, b) => a - b));
  expect(clock.pending).toBe(0);
  const output = JSON.stringify([logs, notices]);
  for (const privateText of [
    secret,
    script,
    tools.token,
    command.args[1]!,
    "Bearer ",
    "session-private",
  ])
    expect(output.includes(privateText)).toBe(false);
});

test("one process per connection in the resolved folder, a private environment and unchanged requests in both directions", async () => {
  expect(started).toEqual([]);
  const link = await open();
  const info = await events(await send(call(1, "inspect"), link));
  expect(info).toMatchObject([
    {
      result: {
        folder,
        pid: started[0],
        literal: true,
        overlay: true,
        digest: createHash("sha256").update(secret).digest("hex"),
      },
    },
  ]);
  expect((info[0]!.result as { keys: string[] }).keys.sort()).toEqual([
    "HOME",
    "KEY",
    "LC_ALL",
    "MODE",
    "PATH",
  ]);
  expect(readFileSync("/proc/" + started[0] + "/cmdline").includes(tools.token)).toBe(false);
  const listing = await events(await send(call("1", "tools/list"), link));
  expect(listing).toEqual([
    {
      jsonrpc: "2.0",
      id: "1",
      result: {
        tools: [
          {
            name: "Notes.lookup-1",
            description: "<b>untrusted</b>",
            inputSchema: { type: "object" },
            extension: { display: true },
          },
        ],
      },
    },
  ]);
  const request = {
    ...call(2, "tools/call"),
    params: { name: "Notes.lookup-1", arguments: { a: "🐋\n" } },
    extension: 1,
  };
  expect(await events(await send(request, link))).toEqual([
    {
      jsonrpc: "2.0",
      id: 2,
      result: { content: [{ type: "text", text: "one note" }], received: request },
    },
  ]);
  const asking = await ask(link, 3);
  const answer = { jsonrpc: "2.0", id: 3, result: { roots: [], extra: 2 } };
  const ack = await send(answer, link);
  expect(ack.status).toBe(202);
  expect(await ack.text()).toBe("");
  expect((await asking.next()).value).toEqual({
    jsonrpc: "2.0",
    id: 3,
    result: { received: answer },
  });
  expect((await asking.next()).done).toBe(true);
  expect(await events(await send(call(4, "error"), link))).toEqual([
    { jsonrpc: "2.0", id: 4, error: { code: -32001, message: "fixed", data: { extra: true } } },
  ]);
  expect(started).toHaveLength(1);
  expect((await send(null, link, tools, undefined, "DELETE")).status).toBe(200);
  expect((await send(null, link, tools, undefined, "GET")).status).toBe(404);
});

test("Codex can retry after abandoning the handshake before notifications/initialized", async () => {
  tools = grant("one", "codex");
  const response = await send(init);
  const abandoned = response.headers.get("mcp-session-id");
  expect(abandoned).toBeTruthy();
  await response.text();
  clock.advance(30_000);
  expect((await send(ready, abandoned!)).status).toBe(404);
  const link = await open();
  expect(link).not.toBe(abandoned);
  clock.advance(30_000);
  expect((await send(call(1, "ping"), link)).status).toBe(200);
});

test("a second Codex initialization leaves the original command and its apps working", async () => {
  list.update({ id, transport: { ...command, env: { APP: "yes" } } });
  tools = grant("one", "codex");
  const link = await open();
  await events(await send(call(1, "tools/list"), link));
  const params = { name: "Notes.lookup-1", arguments: {} };
  const show = async (id: number) => {
    const request = { ...call(id, "tools/call"), params };
    const [reply] = await events(await send(request, link));
    return tools.mcpApp!("notes", params.name, {}, reply!.result as Record<string, unknown>)!;
  };
  const view = { session: "one", app: await show(2) };
  expect((await apps.request(view)).html).toBe("<p>Note</p>");
  const extra = await send(init);
  await extra.text();
  const other = extra.headers.get("mcp-session-id");
  if (other) await send(null, other, tools, undefined, "DELETE");
  const { confirm } = await apps.request({ ...view, call: params });
  expect(confirm).toBeTruthy();
  expect(await apps.request({ ...view, call: { ...params, approval: confirm } })).toMatchObject({
    result: { content: [{ text: "one note" }] },
  });
  expect((await apps.request({ session: "one", app: await show(3) })).html).toBe("<p>Note</p>");
  expect(started).toHaveLength(1);
  expect(removed).toEqual([]);
});

test("only confirmed configured server ids belong to their grant and link", async () => {
  const http = list.add({
    name: "web",
    enabled: true,
    transport: {
      kind: "http",
      url: "https://example.org/",
      headers: {},
      auth: "none",
      secretHeaders: [],
    },
  });
  const other = list.add({ name: "next", enabled: true, transport: command });
  const pending = service.grant("two", session()).tools;
  const url = tools.servers[0]!.url;
  expect(pending.servers.map((s) => s.name)).toEqual(["notes", "web", "next"]);
  expect((await send(init, undefined, pending)).status).toBe(404);
  expect((await send(init, undefined, service.grant("incapable").tools, url)).status).toBe(404);
  for (const target of [http.id, other.id, randomUUID(), id + "?x", id + "/"])
    expect((await send(init, undefined, tools, tools.url + "/s/" + target)).status).toBe(404);
  pending.confirmServers!(["notes", "next"]);
  expect((await send(init, undefined, pending, pending.servers[1]!.url)).status).toBe(404);
  const link = await open();
  for (const method of ["GET", "POST", "DELETE"]) {
    for (const [access, address] of [
      [pending, url],
      [tools, tools.url],
      [pending, pending.servers[1]!.url],
      [pending, pending.servers[2]!.url],
    ] as const)
      expect((await send(ready, link, access, address, method)).status).toBe(404);
  }
  const newer = await open();
  expect(newer).not.toBe(link);
  expect(removed).toEqual([started[0]]);
  expect((await send(ready, link)).status).toBe(404);
  tools.confirmServers!([]);
  tools.confirmServers!(["notes"]);
  expect((await send(init)).status).toBe(404);
  tools.release!();
  expect((await send(init)).status).toBe(401);
});

test("trust, command availability and declared credentials are independent gates", async () => {
  trusted = false;
  service.trustChanged!("project");
  for (let i = 0; i < 2; i++)
    expect(await (await send(init)).text()).toContain(
      "The MCP server notes runs only in trusted projects.",
    );
  expect(notices).toHaveLength(1);
  trusted = true;
  rotate(null);
  expect(await (await send(init)).text()).toContain("needs a secret");
  rotate(secret);
  working = async () => {
    throw new Error(folder);
  };
  expect((await (await send(init)).text()).includes(folder)).toBe(false);
  working = async () => ({ path: folder });
  list.update({ id, transport: { ...command, command: "absent" } });
  expect((await send(init)).status).toBe(404);
  tools = grant();
  expect(await (await send(init)).text()).toContain("its command was not found");
  expect(started).toEqual([]);
  list.update({ id, transport: command });
  tools = grant();
  const link = await open();
  trusted = false;
  service.trustChanged!("project");
  expect((await send(call(1, "inspect"), link)).status).toBe(404);
});

test("rename keeps a live name, failed edits leave it working, rotation needs a fresh link and off lasts until reopen", async () => {
  const link = await open();
  list.update({ id, name: "renamed" });
  expect(tools.servers[0]!.name).toBe("notes");
  expect(() => list.setSecret({ id, kind: "env", name: "UNDECLARED", value: null })).toThrow();
  expect((await send(call(1, "ping"), link)).status).toBe(200);
  const waiting = await send(call(2, "wait"), link);
  rotate(randomUUID());
  expect(await waiting.text()).toContain("connection ended");
  expect((await send(call(3, "ping"), link)).status).toBe(404);
  await open();
  for (const on of [false, true]) list.setSwitch({ server: id, scope: "agent", id: "fake", on });
  expect((await send(init)).status).toBe(404);
  tools = grant();
  expect(tools.servers[0]!.name).toBe("renamed");
  await open();
  list.remove(id);
  expect((await send(init)).status).toBe(404);
});

test.each(["reflect", "session"])("a %s failure ends only its link", async (method) => {
  const link = await open();
  const result = await (await send(call(1, method), link)).text();
  expect(result.includes(secret) || result.includes("session-private")).toBe(false);
  expect(result).toContain("connection ended");
  expect((await send(call(2, "ping"), link)).status).toBe(404);
  await open();
});

test("a failed record kills the group and hides the failure details", async () => {
  record = false;
  const error = await (await send(init)).text();
  expect(error.includes(secret)).toBe(false);
  expect(error).toContain("connection ended");
  expect(started).toHaveLength(1);
});

function holdFolder() {
  let resume!: () => void;
  let starts = 0;
  const held = new Promise<void>((resolve) => {
    resume = resolve;
  });
  working = async () => {
    starts++;
    await held;
    return { path: folder };
  };
  return {
    resume,
    wait: (count = 1) => vi.waitFor(() => expect(starts).toBe(count), { timeout: 5000 }),
  };
}

function watch() {
  const history = join(root, "events");
  const mode = (value: string) => writeFileSync(history + ".mode", value);
  const recorded = () =>
    readFileSync(history, "utf8")
      .trim()
      .split("\n")
      .map((line) => line.split(" ")[0]);
  writeFileSync(history, "");
  mode("normal");
  const transport = {
    ...command,
    args: [fileURLToPath(new URL("../mcp/stdio-watch.ts", import.meta.url))],
    env: { HISTORY: history },
    startWithSession: false,
  };
  list.update({ id, transport });
  return { mode, recorded, transport };
}

async function connectWatcher(name: string) {
  const access = grant(name);
  const response = await send({ ...init, id: name }, undefined, access);
  const link = response.headers.get("mcp-session-id")!;
  expect(link).toBeTruthy();
  expect(await events(response)).toMatchObject([
    {
      id: name,
      result: { instructions: "Choose a file.", capabilities: { tools: { listChanged: true } } },
    },
  ]);
  expect((await send(ready, link, access)).status).toBe(202);
  const request = async (body: object) => events(await send(body, link, access));
  const use = (id: number) => request({ ...call(id, "tools/call"), params: { name: "read" } });
  const discover = async () => {
    const [first] = await request(call("list", "tools/list"));
    const result = first!.result as { nextCursor: string; tools: unknown[] };
    const [last] = await request({
      ...call("more", "tools/list"),
      params: { cursor: result.nextCursor },
    });
    expect(last!.result).not.toHaveProperty("nextCursor");
    return [...result.tools, ...(last!.result as { tools: unknown[] }).tools];
  };
  return { link, access, use, discover };
}

test("a second session can list every page without a process, then make concurrent first calls and restart after idle", async () => {
  const { recorded } = watch();
  const first = await connectWatcher("first");
  const listing = await first.discover();
  expect(listing).toMatchObject([
    { name: "read", inputSchema: { required: ["file"] } },
    { name: "search" },
  ]);
  await vi.waitFor(() => expect(removed).toHaveLength(1));
  const next = await connectWatcher("next");
  expect(next.link).not.toBe(first.link);
  expect(await next.discover()).toEqual(listing);
  expect(recorded()).toEqual(["start", "initialize", "ready", "first", "second", "exit"]);
  const replies = await Promise.all([next.use(1), next.use(2)]);
  expect(replies).toMatchObject([
    [{ id: 1, result: { pid: started[1], content: [{ text: "Found" }] } }],
    [{ id: 2, result: { pid: started[1], content: [{ text: "Found" }] } }],
  ]);
  expect(recorded().slice(6)).toEqual(["start", "initialize", "ready", "call", "call"]);
  clock.advance(599_999);
  expect(removed).toHaveLength(1);
  clock.advance(1);
  await vi.waitFor(() => expect(removed).toHaveLength(2));
  expect(await next.use(3)).toMatchObject([{ id: 3, result: { pid: started[2] } }]);
  expect(recorded().filter((event) => event === "call")).toHaveLength(3);
});

test("a failed first startup can be retried and a tool change refreshes the next connection", async () => {
  const { mode, recorded } = watch();
  const first = await connectWatcher("first");
  await first.discover();
  mode("fail");
  expect((await first.use(1))[0]).toHaveProperty("error");
  expect(recorded()).not.toContain("call");
  mode("changed");
  expect(await first.use(2)).toMatchObject([
    { method: "notifications/tools/list_changed" },
    { id: 2, result: { content: [{ text: "Found" }] } },
  ]);
  const refreshed = await connectWatcher("new");
  expect(await refreshed.discover()).toMatchObject([{ name: "recent" }, { name: "search" }]);
  expect(recorded().filter((event) => event === "call")).toHaveLength(1);
});

test("every-session startup ignores a warm catalogue and removal stops the watcher and a live call", async () => {
  const { mode, recorded, transport } = watch();
  const first = await connectWatcher("first");
  await first.discover();
  mode("hold");
  const pending = first.use(1);
  await vi.waitFor(() => expect(recorded()).toContain("call"));
  list.update({ id, transport: { ...transport, startWithSession: true } });
  const watcher = await connectWatcher("watcher");
  expect(started).toHaveLength(3);
  expect(removed).toEqual([started[0]]);
  list.remove(id);
  expect((await pending).at(-1)).toHaveProperty("error");
  for (const { access, link } of [first, watcher]) {
    expect((await send(call(2, "ping"), link, access)).status).toBe(404);
    expect((await send(init, undefined, access)).status).toBe(404);
  }
  await vi.waitFor(() => expect(removed).toHaveLength(3));
  for (const pid of started)
    expect(() => process.kill(-pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
});

test("removal while a command is initializing or resolving a folder cannot bring back a process", async () => {
  const { mode, recorded } = watch();
  const first = await connectWatcher("first");
  await first.discover();
  const second = await connectWatcher("second");
  mode("stall");
  const starting = first.use(1);
  await vi.waitFor(() =>
    expect(recorded().filter((event) => event === "initialize")).toHaveLength(2),
  );
  const { wait, resume } = holdFolder();
  const waiting = second.use(1);
  await wait();
  list.remove(id);
  resume();
  for (const result of await Promise.all([starting, waiting]))
    expect(result[0]).toHaveProperty("error");
  await vi.waitFor(() => expect(removed).toHaveLength(2));
  expect(started).toHaveLength(2);
  expect(recorded()).not.toContain("call");
  for (const pid of started)
    expect(() => process.kill(-pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
});

test.each(["timeout", "trust", "revoke"])("no late start after %s", async (reason) => {
  const { resume, wait } = holdFolder();
  const starting = send(init);
  await wait();
  expect(await (await send(init)).text()).toContain("already starting");
  clock.advance(29999);
  if (reason === "timeout") clock.advance(1);
  if (reason === "trust") {
    trusted = false;
    service.trustChanged!("project");
    trusted = true;
  }
  if (reason === "revoke") tools.release!();
  const response = await (await starting).text();
  expect(response).toContain(
    reason === "timeout"
      ? "did not start within 30 seconds"
      : reason === "trust"
        ? "runs only in trusted projects"
        : "connection ended",
  );
  resume();
  await new Promise((resolve) => setImmediate(resolve));
  expect(started).toHaveLength(0);
});

test("starting groups reserve sixteen slots per session and sixty-four across sessions without queuing", async () => {
  const { resume, wait } = holdFolder();
  for (let n = 0; n < 16; n++) list.add({ name: "server" + n, enabled: true, transport: command });
  const grants = Array.from({ length: 5 }, (_, n) => grant("owner" + n));
  const pending: Promise<Response>[] = [];
  for (const [n, access] of grants.slice(0, 4).entries()) {
    for (const { url } of access.servers.slice(0, 16))
      pending.push(send(init, undefined, access, url));
    await wait((n + 1) * 16);
    expect(await (await send(init, undefined, access, access.servers[16]!.url)).text()).toContain(
      "Too many MCP servers are running",
    );
  }
  expect(await (await send(init, undefined, grants[4]!)).text()).toContain(
    "Too many MCP servers are running",
  );
  for (const access of grants) access.release!();
  resume();
  expect((await Promise.all(pending)).length).toBe(64);
  expect(started).toHaveLength(0);
});

test("progress never extends the five minute deadline and cancellation releases a slot", async () => {
  const link = await open();
  const replies = await Promise.all(
    Array.from({ length: 16 }, (_, n) =>
      send({ ...call(n + 1, "wait"), params: { _meta: { progressToken: n + 1 } } }, link),
    ),
  );
  expect((await send(call(1, "ping"), link)).status).toBe(400);
  expect(await (await send(call(17, "wait"), link)).text()).toContain("Too many unanswered");
  expect(
    (
      await send(
        { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } },
        link,
      )
    ).status,
  ).toBe(202);
  expect(await replies[0]!.text()).toContain("notifications/progress");
  expect(await events(await send(call(18, "ping"), link))).toHaveLength(1);
  clock.advance(299999);
  expect((await send(call(19, "ping"), link)).status).toBe(200);
  clock.advance(1);
  for (const reply of replies.slice(1)) expect(await reply.text()).toContain("connection ended");
  expect((await send(call(20, "ping"), link)).status).toBe(404);
});

test("the seventeenth child request is refused independently of the client side", async () => {
  const link = await open();
  const reply = await send(call(16, "many"), link);
  const messages = await events(reply);
  expect(messages.slice(0, 16)).toEqual(Array.from({ length: 16 }, (_, id) => call(id, "ping")));
  expect(messages[16]).toMatchObject({
    id: 16,
    result: { received: { id: 16, error: { message: "Too many unanswered MCP requests." } } },
  });
  expect((await send({ jsonrpc: "2.0", id: 16, result: {} }, link)).status).toBe(400);
  clock.advance(300000);
  expect((await send(call(21, "ping"), link)).status).toBe(404);
});

test("one notification per event stream and a GET reconnect keeps the child", async () => {
  const link = await open();
  const stream = () => send(null, link, tools, undefined, "GET");
  const first = await stream();
  expect((await stream()).status).toBe(409);
  const notification = {
    jsonrpc: "2.0",
    method: "notifications/custom",
    params: { example: "abc" },
  };
  expect((await send(notification, link)).status).toBe(202);
  const messages = liveEvents(first);
  expect((await messages.next()).value).toEqual({
    jsonrpc: "2.0",
    method: "notifications/echo",
    params: { received: notification },
  });
  await send(null, link, tools, undefined, "DELETE");
  await messages.return();
  const next = await open();
  const get = await send(null, next, tools, undefined, "GET");
  await get.body!.cancel();
  let reconnected: Response;
  await vi.waitFor(async () => {
    reconnected = await send(null, next, tools, undefined, "GET");
    expect(reconnected.status).toBe(200);
  });
  await reconnected!.body!.cancel();
  expect(started).toHaveLength(2);
});

test("refuses wrong methods, headers, oversized JSON, invalid negotiation, duplicate ids and early calls", async () => {
  const url = tools.servers[0]!.url;
  expect((await send(init, undefined, tools, url, "PUT")).status).toBe(405);
  for (const [headers, status] of [
    [{ origin: "null" }, 403],
    [{ authorization: "bad" }, 401],
    [{ "content-type": "text/plain" }, 415],
    [{ accept: "application/json" }, 406],
  ] as const)
    expect((await send(init, undefined, tools, url, "POST", headers)).status).toBe(status);
  for (const message of [
    [],
    null,
    "{",
    ready,
    call(1, "initialize"),
    { ...init, id: null },
    '{"id":4,' + JSON.stringify(init).slice(1),
  ])
    expect((await send(message)).status).toBe(400);
  expect((await send(JSON.stringify(init).padEnd(262145))).status).toBe(413);
  expect(started).toHaveLength(0);
  const res = await send(JSON.stringify(init).padEnd(262144));
  const link = res.headers.get("mcp-session-id")!;
  expect(link).toBeTruthy();
  expect((await send(call(1, "tools/list"), link)).status).toBe(400);
  expect(
    (await send(ready, link, tools, url, "POST", { "mcp-protocol-version": "unknown" })).status,
  ).toBe(400);
  expect((await send(ready, link)).status).toBe(202);
  for (const message of [init, ready, call(0, "ping"), { jsonrpc: "2.0", id: 1, result: {} }])
    expect((await send(message, link)).status).toBe(400);
  expect((await send(call(1, "ping"), link)).status).toBe(200);
});

test("shutdown waits for an uncooperative group and answers a pending call", async () => {
  list.update({ id, transport: { ...command, args: [script, "stuck"] } });
  tools = grant();
  const link = await open();
  const pending = await send(call(1, "wait"), link);
  const response = pending.clone().text();
  const reader = pending.body!.getReader();
  expect((await reader.read()).done).toBe(false);
  void reader.cancel();
  await endpoint.stop();
  expect(await response).toContain("connection ended");
  expect(logs.some((line) => line.includes("SIGKILL"))).toBe(true);
});

test("a plain setting passes through the protocol and stays out of logs", async () => {
  const value = randomUUID();
  list.update({ id, transport: { ...command, env: { PRIVATE: value } } });
  tools = grant();
  const result = await (await send(call(1, "setting"), await open())).text();
  expect(JSON.stringify([logs, notices]).includes(value)).toBe(false);
  expect(result.includes(value)).toBe(true);
});

test.each([false, true])(
  "the 4 MiB limit includes SSE framing and never sends a partial event with startWithSession=%s",
  async (startWithSession) => {
    list.update({ id, transport: { ...command, startWithSession } });
    tools = grant();
    const link = await open();
    const sized = (size: number) => send({ ...call(size, "size"), params: { size } }, link);
    const exact = await (await sized(4194304)).text();
    expect(Buffer.byteLength(exact)).toBe(4194304);
    const over = await (await sized(4194305)).text();
    expect(over.length).toBeLessThan(200);
    expect(over).toContain("connection ended");
  },
);

test("a fragmented initialize rechecks its token after reading", async () => {
  const data = JSON.stringify(init);
  const req = request(tools.servers[0]!.url, {
    method: "POST",
    headers: {
      authorization: "Bearer " + tools.token,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
  });
  const result = new Promise<number | undefined>((resolve, reject) => {
    req.on("response", (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on("error", reject);
  });
  req.write(data.slice(0, -1));
  await vi.waitFor(() => expect(clock.pending).toBe(1));
  tools.release!();
  expect(await result).toBe(401);
  req.destroy();
  expect(started).toHaveLength(0);
});

test("a lost response neither repeats nor cancels work and the link survives a late result", async () => {
  const link = await open();
  const waiting = await ask(link, "lost");
  await waiting.return();
  expect((await send(call("lost", "ask"), link)).status).toBe(400);
  expect((await send({ jsonrpc: "2.0", id: "lost", result: {} }, link)).status).toBe(202);
  expect(await events(await send(call(1, "ping"), link))).toEqual([
    { jsonrpc: "2.0", id: 1, result: {} },
  ]);
  expect(started).toHaveLength(1);
});

test("a split reflection ends the link before completion", async () => {
  const link = await open();
  const result = await (await send(call(1, "split"), link)).text();
  expect(result.includes(secret.slice(Math.floor(secret.length / 2)))).toBe(false);
  expect(result.includes("connection ended")).toBe(true);
});

test("two consecutive client messages cannot pass a session secret to a command", async () => {
  const link = await open();
  const part = (text: string) =>
    send({ jsonrpc: "2.0", method: "notifications/custom", params: { text } }, link);
  expect((await part("session-")).status).toBe(202);
  expect((await part("private")).status).not.toBe(202);
  expect((await send(call(2, "ping"), link)).status).toBe(404);
});

test("short credentials exclude the server at offer time and on rotation", async () => {
  tools.release!();
  const small = randomUUID().slice(0, 3);
  rotate(small);
  tools = grant();
  expect(tools.servers).toEqual([]);
  expect(notices).toHaveLength(1);
  expect(notices[0]?.includes("notes")).toBe(true);
  rotate("🐋abc");
  tools = grant();
  await open();
  rotate(small);
  expect((await send(init)).status).toBe(404);
  expect(notices).toHaveLength(2);
});

test("the last trust check explains the refusal even before the change event arrives", async () => {
  const { resume, wait } = holdFolder();
  const reply = send(init);
  await wait();
  trusted = false;
  resume();
  const answer = await (await reply).text();
  expect(started).toHaveLength(0);
  expect(answer).toContain("runs only in trusted projects");
  expect(notices).toEqual(["The MCP server notes runs only in trusted projects."]);
});

test("the child may not repeat a request id", async () => {
  const link = await open();
  const answer = await events(await send(call(1, "repeat"), link));
  expect(answer.filter((m) => m.id === "again")).toHaveLength(1);
  expect(answer.at(-1)).toHaveProperty("error");
});

test("a child refusal must fit the command's line limit", async () => {
  const size = Buffer.byteLength(
    JSON.stringify({
      jsonrpc: "2.0",
      id: "",
      error: { code: -32000, message: "Too many unanswered MCP requests." },
    }),
  );
  for (const excess of [0, 1]) {
    const link = await open();
    const answer = await events(
      await send({ ...call(16, "many"), params: { length: 262144 - size + excess } }, link),
    );
    if (!excess) expect(answer.at(-1)).toHaveProperty("result.bytes", 262144);
    else expect(answer.at(-1)).toHaveProperty("error");
  }
});

test("stopping during a partial relay POST leaves no timer or deferred log", async () => {
  const req = request(tools.servers[0]!.url, {
    method: "POST",
    headers: {
      authorization: "Bearer " + tools.token,
      "content-type": "application/json",
      "content-length": 12000,
    },
  });
  req.on("error", () => {}).on("response", (res) => res.resume());
  req.write("{");
  await vi.waitFor(() => expect(clock.pending).toBe(1));
  await endpoint.stop();
  req.destroy();
  const before = logs.length;
  const timers = clock.pending;
  clock.advance(60000);
  expect(timers).toBe(0);
  expect(logs.length).toBe(before);
});

test("a command can wait for a ping reply before completing initialization", async () => {
  list.update({ id, transport: { ...command, env: { PING: "yes" } } });
  tools = grant();
  await open();
  expect(clock.pending).toBe(0);
});

test("rechecking the saved value at launch can withdraw an earlier offer", async () => {
  const file = join(root, "mcp", "secrets", id, "env-KEY");
  writeFileSync(file, randomUUID().slice(0, 3));
  const answer = await send(init);
  expect((await answer.text()).includes("connection ended")).toBe(true);
  tools.confirmServers!(["notes"]);
  expect((await send(init)).status).toBe(404);
  expect(started).toHaveLength(0);
  expect(notices).toHaveLength(1);
});

test("a mixed grant charges both transports to one budget and trust loss ends only the command", async () => {
  const docs = await httpDocs();
  const take = vi.spyOn(RelayBudget.prototype, "take");
  try {
    list.add({
      name: "http-docs",
      enabled: true,
      transport: { kind: "http", auth: "none", headers: {}, secretHeaders: [], url: docs.url },
    });
    tools = grant();
    const commandLink = await open();
    const address = tools.servers[1]!.url;
    const response = await send(init, undefined, tools, address);
    const httpLink = response.headers.get("mcp-session-id")!;
    await response.text();
    expect((await send(ready, httpLink, tools, address)).status).toBe(202);
    docs.handle = (_, res) =>
      res.writeHead(200, { "Content-Type": "text/event-stream" }).write(":" + "x".repeat(1233));
    const stream = await send(null, httpLink, tools, address, "GET");
    await vi.waitFor(() => expect(take).toHaveBeenCalledWith(1234));
    const budget = take.mock.contexts[0];
    if (!(budget instanceof RelayBudget)) throw new Error();
    expect(budget.take(maxPending - 1234)).toBe(true);
    expect((await send(call(1, "ping"), commandLink)).status).toBe(503);
    budget.release(maxPending - 1234);
    const next = await open();
    trusted = false;
    service.trustChanged!("project");
    expect((await send(call(2, "ping"), next)).status).toBe(404);
    expect((await send(null, httpLink, tools, address, "GET")).status).toBe(409);
    tools.release!();
    expect(await stream.text()).toBe("");
    expect(budget.take(maxPending)).toBe(true);
  } finally {
    take.mockRestore();
    await docs.close();
  }
});

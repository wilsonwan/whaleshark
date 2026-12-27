import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import type { AdapterTools } from "../adapter.ts";
import { Directory } from "../directory.ts";
import { GivenSecrets } from "../given-secrets.ts";
import { McpApps } from "../mcp/apps.ts";
import { McpList } from "../mcp/list.ts";
import { record } from "../record/index.ts";
import { memoryDatabase } from "../test-connection.ts";
import { TestClock } from "../test-sessions.ts";
import { catalogueOf } from "../tools/find-tools.ts";
import { ToolsEndpoint, type SessionTools } from "../tools/endpoint.ts";
import { firstTools } from "../tools/first-tools.ts";
import type { startSsh } from "./courier.ts";
import { maxCalls } from "./mcp-counter.ts";
import { McpHere, prepareMs } from "./mcp-here.ts";
import { HubLine, restMs, type HubQuestion } from "./mcp-line.ts";
import { maxReplyBytes } from "./mcp-replies.ts";
import { hubTakeLine } from "./program.ts";

type Asked = Record<string, unknown> & { do: string; id: number; server: string };

const hubId = "11111111-0000-4000-8000-000000000000";
const tickets = { id: "t1", name: "tickets", status: "ok" };
const wiki = { id: "w1", name: "wiki", status: "ok" };
const listing = { tools: [{ name: "look_up", inputSchema: { type: "object" } }] };

/** Stands in for `ssh` to a hub that says what the test wants. */
class Ssh extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly asked: Asked[] = [];
  heard = 0;
  answer: (request: Asked, ssh: Ssh) => void = (request, ssh) => {
    if (request.do === "tools") ssh.say({ is: "tools", id: request.id, result: listing });
    if (request.do === "call")
      ssh.say({ is: "result", id: request.id, result: { content: [], asked: request.arguments } });
  };
  #isOver = false;

  constructor() {
    super();
    this.stdin.setEncoding("utf8").on("data", (text: string) => {
      for (const line of text.trimEnd().split("\n")) {
        const request = JSON.parse(line) as Asked;
        if (!this.heard++) {
          expect(request).toEqual({ do: "end", session: 0 });
          continue;
        }
        this.asked.push(request);
        this.answer(request, this);
      }
    });
  }

  say(reply: unknown): void {
    this.stdout.write(`${JSON.stringify(reply)}\n`);
  }

  open(...servers: object[]): void {
    this.stdout.write(`Welcome to the hub\n${hubTakeLine("open")}`);
    this.say({ is: "servers", servers });
  }

  kill(): boolean {
    if (this.#isOver) return false;
    this.#isOver = true;
    setImmediate(() => this.emit("close", null));
    return true;
  }
}

let root: string;
let db: ReturnType<typeof memoryDatabase>;
let apps: McpApps;
let list: McpList;
let here: McpHere;
let clock: TestClock;
let endpoint: ToolsEndpoint;
let service: SessionTools;
let notices: string[];
let started: Ssh[];
let changes: number;
let logs: string[];
let startFailure: Error | undefined;
let greet: (ssh: Ssh) => void;
let addresses: { address: string; port: number }[];
const clients: Client[] = [];

const makeHere = () =>
  new McpHere({
    db,
    clock,
    log: (line) => logs.push(line),
    list,
    way: () => ({ folder: root, user: "sam", addresses }),
    changed: () => {
      changes++;
    },
    start: (() => {
      if (startFailure) throw startFailure;
      const ssh = new Ssh();
      started.push(ssh);
      setImmediate(() => greet(ssh));
      return ssh;
    }) as unknown as typeof startSsh,
  });

const own = (name: string) =>
  list.add({
    name,
    enabled: true,
    transport: { kind: "command", command: "/bin/true", args: [], env: {}, secretEnv: [] },
  }).id;

async function session(project = "shop", agent = "fake", name = "one"): Promise<AdapterTools> {
  await here.prepare();
  const { tools } = service.grant(name, {
    agent,
    project,
    env: {},
    secrets: new GivenSecrets(),
  });
  tools.confirmServers!(tools.servers.map((server) => server.name));
  return tools;
}

const names = ({ servers }: AdapterTools) => servers.map(({ name }) => name);

async function connect(tools: AdapterTools, name: string): Promise<Client> {
  const client = new Client({ name: "agent", version: "1" });
  clients.push(client);
  const { url } = tools.servers.find((server) => server.name === name)!;
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: `Bearer ${tools.token}` } },
    }),
  );
  return client;
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "ws-here-"));
  db = memoryDatabase();
  clock = new TestClock();
  list = new McpList({ db, directory: new Directory(), dataDir: root, uid: process.getuid!() });
  notices = [];
  started = [];
  changes = 0;
  logs = [];
  startFailure = undefined;
  greet = (ssh) => ssh.open(tickets, wiki);
  addresses = [{ address: "192.0.2.1", port: 22 }];
  here = makeHere();
  here.use(hubId, false);
  endpoint = await ToolsEndpoint.open({ version: "1", clock, log: () => {} });
  service = endpoint.serve({
    catalogue: catalogueOf(firstTools()),
    clock,
    sessions: () => {
      throw new Error("Unexpected call");
    },
  });
  apps = new McpApps();
  service.relay!({
    apps,
    clock,
    log: () => {},
    list,
    hub: here,
    folder: async () => ({ path: root }),
    notice: (_, text) => notices.push(text),
    trusted: () => true,
    processesFor: () => ({ add: () => {}, remove: () => {} }),
  });
});

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
  here.stop();
  await endpoint.stop();
  list.oauth.stop();
  rmSync(root, { recursive: true, force: true });
  expect(clock.pending).toBe(0);
});

test("an agent finds the servers of the hub, lists and calls their tools, and says goodbye", async () => {
  own("notes");
  const tools = await session();
  expect(names(tools)).toEqual(["notes", "hub-tickets", "hub-wiki"]);
  const client = await connect(tools, "hub-tickets");
  expect(client.getServerVersion()?.name).toBe("hub-tickets");
  expect(client.getServerCapabilities()).toEqual({ tools: {} });
  expect((await client.listTools()).tools.map(({ name }) => name)).toEqual(["look_up"]);
  expect(await client.callTool({ name: "look_up", arguments: { number: 7 } })).toMatchObject({
    asked: { number: 7 },
  });
  await expect(client.listPrompts()).rejects.toThrow();
  const [ssh] = started;
  expect(ssh!.asked).toEqual([
    { do: "tools", id: 1, session: 1, server: "t1" },
    { do: "call", id: 2, session: 1, server: "t1", tool: "look_up", arguments: { number: 7 } },
  ]);
  await (client.transport as StreamableHTTPClientTransport).terminateSession();
  await expect.poll(() => ssh!.asked.at(-1)).toEqual({ do: "end", session: 1 });
  expect(started).toHaveLength(1);
  expect(notices).toEqual([]);
});

test("only the Codex connection filters app tools and reads apps from the same hub", async () => {
  greet = (ssh) => {
    ssh.stdout.write(hubTakeLine("open"));
    ssh.say({ is: "servers", servers: [tickets], apps: true });
    ssh.answer = ({ id, do: action }, peer) => {
      if (action === "tools")
        peer.say({
          is: "tools",
          id,
          result: {
            appListing: { connection: "first", revision: 0 },
            tools: [{ ...listing.tools[0], _meta: { ui: { visibility: ["app"] } } }],
          },
        });
      else peer.say({ is: "result", id, result: { contents: [] } });
    };
  };
  const fake = await connect(await session(), "hub-tickets");
  const codex = await connect(await session("shop", "codex", "two"), "hub-tickets");
  expect((await fake.listTools()).tools).toHaveLength(1);
  expect((await codex.listTools()).tools).toHaveLength(0);
  const uri = "ui://tickets/show";
  const asked = started[0]!.asked;
  await expect(fake.readResource({ uri })).rejects.toThrow();
  expect(asked.map((request) => request.do)).toEqual(["tools", "tools"]);
  await expect(codex.readResource({ uri })).resolves.toEqual({ contents: [] });
  expect(asked.at(-1)).toMatchObject({ do: "app", uri });
});

test.each([true, false])(
  "only a hub that offers app resources receives a read (%s)",
  async (supported) => {
    const uri = "ui://tickets/show";
    let connection = "first";
    let revision = 0;
    let readOnly = true;
    const names = ["look_up"];
    greet = (ssh) => {
      ssh.stdout.write(hubTakeLine("open"));
      ssh.say({ is: "servers", servers: [tickets], apps: supported });
      ssh.answer = ({ id, do: action, fromApp }, peer) => {
        if (action === "tools")
          peer.say({
            is: "tools",
            id,
            result: {
              ...(supported && { appListing: { connection, revision } }),
              tools: [
                ...names.map((name) => ({
                  ...listing.tools[0],
                  name,
                  annotations: { readOnlyHint: readOnly },
                  _meta: { ui: { resourceUri: uri } },
                })),
                { ...listing.tools[0], name: "panel", _meta: { ui: { visibility: ["app"] } } },
              ],
            },
          });
        if (action === "call") {
          const stale =
            fromApp && JSON.stringify(fromApp) !== JSON.stringify({ connection, revision });
          peer.say({ is: "result", id, result: stale ? { refreshTools: true } : { content: [] } });
        }
        if (action === "app")
          peer.say({
            is: "result",
            id,
            result: {
              contents: [{ uri, mimeType: "text/html;profile=mcp-app", text: "<p>Ticket</p>" }],
            },
          });
      };
    };
    const tools = await session("shop", "codex");
    const client = await connect(tools, "hub-tickets");
    expect((await client.listTools()).tools.map((tool) => tool.name)).toEqual(
      supported ? ["look_up"] : ["look_up", "panel"],
    );
    expect(started[0]!.asked[0]?.apps).toBe(supported ? true : undefined);
    const result = await client.callTool({ name: "look_up", arguments: {} });
    expect(tools.mcpApp!("hub-wiki", "look_up", {}, result)).toBeUndefined();
    const app = tools.mcpApp!("hub-tickets", "look_up", {}, result)!;
    if (!supported) {
      expect(app).toBeUndefined();
      expect(started[0]!.asked.map((request) => request.do)).toEqual(["tools", "call"]);
      return;
    }
    expect(app).toBeTruthy();
    const page = await apps.request({ session: "one", app });
    expect(page.html).toBe("<p>Ticket</p>");
    expect(started[0]!.asked.map((request) => request.do)).toEqual(["tools", "call", "app"]);
    const call = (name = "look_up", approval?: string) =>
      apps.request({ session: "one", app, call: { name, arguments: {}, approval } });
    const ask = async (name = "look_up", approval?: string) => {
      const { confirm } = await call(name, approval);
      expect(confirm).toBeTruthy();
      return confirm!;
    };
    const ok = { result: { content: [] } };
    connection = "second";
    await client.listTools();
    const secondResult = await client.callTool({ name: "look_up", arguments: {} });
    const second = tools.mcpApp!("hub-tickets", "look_up", {}, secondResult)!;
    expect((await apps.request({ session: "one", app: second })).html).toBe(page.html);
    const secondCall = () =>
      apps.request({ session: "one", app: second, call: { name: "look_up", arguments: {} } });
    expect.soft(await secondCall()).toEqual(ok);
    await ask();
    expect(await call("look_up", await ask("look_up"))).toEqual(ok);
    expect(await call()).toEqual(ok);
    revision++;
    expect(await call()).toEqual(ok);
    names.push("recent");
    expect(await call("recent")).toEqual(ok);
    connection = "removed";
    await client.listTools();
    names.pop();
    revision++;
    expect.soft(await call("recent")).toEqual({});
    connection = "third";
    names.push("added");
    expect(await call("added", await ask("added"))).toEqual(ok);
    expect.soft((await secondCall()).confirm).toBeTruthy();
    connection = "fourth";
    expect(await call("look_up", await ask("look_up"))).toEqual(ok);
    readOnly = false;
    revision++;
    const original = await ask();
    connection = "fifth";
    const replacement = await ask("look_up", original);
    expect(replacement).not.toBe(original);
    expect(await call("look_up", replacement)).toEqual(ok);
    readOnly = true;
    revision++;
    expect(await call()).toEqual(ok);
  },
);

test("a failure on the hub and a cancel reach the right side", async () => {
  const client = await connect(await session(), "hub-tickets");
  const [ssh] = started;
  ssh!.answer = (request) => {
    if (request.tool === "fails")
      ssh!.say({ is: "failed", id: request.id, message: "It needs a key." });
  };
  await expect(client.callTool({ name: "fails" })).rejects.toThrow("It needs a key.");
  const cancel = new AbortController();
  const call = client.callTool({ name: "waits" }, undefined, { signal: cancel.signal });
  call.catch(() => {});
  await expect.poll(() => ssh!.asked.at(-1)?.tool).toBe("waits");
  const { id } = ssh!.asked.at(-1)!;
  cancel.abort();
  await expect(call).rejects.toThrow();
  await expect.poll(() => ssh!.asked.at(-1)).toEqual({ do: "cancel", id });
});

test("when the hub is off, a session starts without its servers and says so in one line", async () => {
  await session();
  started[0]!.emit("close", null);
  greet = (ssh) => {
    ssh.stderr.write("ssh: connect to host 192.0.2.1 port 22: No route to host\n");
    setImmediate(() => ssh.emit("close", 255));
  };
  expect(names(await session())).toEqual([]);
  expect(notices).toEqual([
    "The hub cannot be reached now. This session works without its MCP servers: hub-tickets, hub-wiki.",
  ]);
  expect(here.state).toMatchObject({ state: "unreachable", servers: [tickets, wiki] });

  greet = (ssh) => ssh.open(tickets);
  expect(names(await session())).toEqual(["hub-tickets"]);
  expect(notices).toHaveLength(1);
});

test("a hub that does not answer holds a session up for a moment only", async () => {
  await session();
  started[0]!.emit("close", 255);
  await expect.poll(() => here.state?.state).toBe("unreachable");
  here.joined();
  greet = () => {};
  const late = session();
  await expect.poll(() => started.length).toBe(2);
  clock.advance(prepareMs);
  expect(names(await late)).toEqual([]);
  expect(notices).toHaveLength(1);
  started[1]!.open(tickets, wiki);
  await expect.poll(() => here.state?.state).toBe("open");
  expect(names(await session())).toEqual(["hub-tickets", "hub-wiki"]);
});

test("a computer without servers of the hub waits for a hub that is off only once", async () => {
  greet = () => {};
  const first = session();
  await expect.poll(() => started.length).toBe(1);
  clock.advance(prepareMs);
  expect(names(await first)).toEqual([]);
  expect(names(await session())).toEqual([]);

  started[0]!.emit("close", 255);
  await expect.poll(() => here.state?.state).toBe("unreachable");
  expect(names(await session())).toEqual([]);
  expect(started).toHaveLength(2);
  expect(notices).toEqual([]);

  started[1]!.open(tickets);
  await expect.poll(() => here.state?.state).toBe("open");
  expect(names(await session())).toEqual(["hub-tickets"]);
});

test("a computer that joined again waits for the hub again", async () => {
  greet = (ssh) => void setImmediate(() => ssh.emit("close", 255));
  await session();
  expect(here.state?.state).toBe("unreachable");
  here.joined();
  greet = (ssh) => ssh.open(tickets);
  expect(names(await session())).toEqual(["hub-tickets"]);
});

test("a session starts also when ssh cannot be started", async () => {
  greet = () => {};
  startFailure = new Error("spawn EAGAIN");
  own("notes");
  expect(names(await session())).toEqual(["notes"]);
  expect(here.state?.state).toBe("failed");
  expect(logs).toContain("Could not start ssh for the MCP servers of the hub: spawn EAGAIN");
  startFailure = undefined;
  greet = (ssh) => ssh.open(tickets);
  await session();
  await expect.poll(() => here.state?.state).toBe("open");
});

test("a call after the connection was lost opens it again, or says that the hub cannot be reached", async () => {
  const client = await connect(await session(), "hub-tickets");
  started[0]!.emit("close", null);
  expect(await client.callTool({ name: "look_up" })).toMatchObject({ content: [] });
  expect(started).toHaveLength(2);
  greet = (ssh) => setImmediate(() => ssh.emit("close", 255));
  started[1]!.emit("close", null);
  await expect(client.callTool({ name: "look_up" })).rejects.toThrow(/hub cannot be reached now/);
});

test("an earlier hub gets a plain sentence, and a session no line", async () => {
  greet = (ssh) => {
    if (!ssh.heard) return;
    ssh.stdout.write(hubTakeLine("invalid"));
    setImmediate(() => ssh.emit("close", 0));
  };
  expect(names(await session())).toEqual([]);
  expect(here.state).toEqual({
    state: "old",
    message: "Update Whaleshark on the hub to use its MCP servers on this computer.",
    servers: [],
    out: [],
    moved: [],
  });
  expect(notices).toEqual([]);
});

test("a computer that was removed from the hub forgets its servers", async () => {
  const client = await connect(await session(), "hub-tickets");
  greet = (ssh) => {
    ssh.stderr.write("sam@192.0.2.1: Permission denied (publickey).\n");
    setImmediate(() => ssh.emit("close", 255));
  };
  started[0]!.emit("close", null);
  await expect(client.callTool({ name: "look_up" })).rejects.toThrow();
  expect(here.state).toMatchObject({ state: "refused", servers: [] });
  const tries = started.length;
  expect(names(await session())).toEqual([]);
  expect(started).toHaveLength(tries);
  clock.advance(restMs);
  expect(names(await session())).toEqual([]);
  expect(started).toHaveLength(tries + 1);
  await expect.poll(() => clock.pending).toBe(0);
  expect(notices).toEqual([]);
});

test("another computer at one address of the hub is no refusal while the other address is silent", async () => {
  addresses = ["10.98.7.1", "100.99.98.97"].map((address) => ({ address, port: 22 }));
  const strangers = new Set([1]);
  greet = (ssh) => {
    if (strangers.has(started.indexOf(ssh) + 1))
      ssh.stderr.write("Host key verification failed.\n");
    setImmediate(() => ssh.emit("close", 255));
  };
  const triesAfterSession = async () => {
    await session();
    await expect.poll(() => clock.pending).toBe(0);
    return started.length;
  };
  expect(await triesAfterSession()).toBe(3);
  expect(here.state).toMatchObject({ state: "other-key" });
  for (let at = 4; at <= 7; at++) strangers.add(at);
  expect(await triesAfterSession()).toBe(5);
  expect(await triesAfterSession()).toBe(5);
  clock.advance(restMs);
  expect(await triesAfterSession()).toBe(7);
});

test("a computer, a project or an agent leaves a server out, also in a session that runs", async () => {
  const running = await session();
  const client = await connect(running, "hub-tickets");
  const offered = async (project: string, agent: string) =>
    names(await session(project, agent, `${project} ${agent}`));
  here.leaveOut({ server: "w1", scope: "project", id: "shop", out: true });
  here.leaveOut({ server: "w1", scope: "agent", id: "codex", out: true });
  expect(await offered("shop", "fake")).toEqual(["hub-tickets"]);
  expect(await offered("site", "codex")).toEqual(["hub-tickets"]);
  expect(await offered("site", "fake")).toEqual(["hub-tickets", "hub-wiki"]);

  here.leaveOut({ server: "t1", scope: "computer", out: true });
  await expect(client.callTool({ name: "look_up" })).rejects.toThrow();
  expect(await offered("site", "fake")).toEqual(["hub-wiki"]);
  here.leaveOut({ server: "t1", scope: "computer", out: false });
  here.leaveOut({ server: "w1", scope: "project", id: "shop", out: false });
  expect(await offered("shop", "fake")).toEqual(["hub-tickets", "hub-wiki"]);
  expect(here.state?.out).toEqual([{ server: "w1", scope: "agent", id: "codex" }]);
});

test("a server can be left out before this computer heard of it, and only with a hub", async () => {
  here.leaveOut({ server: "t1", scope: "computer", out: true });
  expect(names(await session())).toEqual(["hub-wiki"]);
  here.use(null, false);
  expect(() => here.leaveOut({ server: "t1", scope: "computer", out: true })).toThrow();
});

test("a server that the hub takes away ends in a session that runs, and one without its key is not offered", async () => {
  const client = await connect(await session(), "hub-tickets");
  started[0]!.say({ is: "servers", servers: [{ ...wiki, status: "needs-secret" }] });
  await expect.poll(() => here.state?.servers.length).toBe(1);
  await expect(client.callTool({ name: "look_up" })).rejects.toThrow();
  expect(names(await session())).toEqual([]);
});

test("only a list of servers that changed is passed on", async () => {
  await session();
  const before = changes;
  started[0]!.say({ is: "servers", servers: [tickets, wiki] });
  started[0]!.say({ is: "servers", servers: [tickets] });
  await expect.poll(() => here.state?.servers.map(({ id }) => id)).toEqual(["t1"]);
  expect(changes).toBe(before + 1);
});

test("a name that an own server has or had is never given to one of the hub", async () => {
  const id = own("notes");
  db.prepare("UPDATE mcp_servers SET name = 'hub_tickets' WHERE id = ?").run(id);
  const restart = () => {
    here.stop();
    list = new McpList({ db, directory: new Directory(), dataDir: root, uid: process.getuid!() });
    here = makeHere();
    here.use(hubId, false);
  };
  const usable = async () => {
    await here.prepare();
    return here.offer("shop", "fake").servers.map(({ name }) => name);
  };
  restart();
  expect(await usable()).toEqual(["hub-wiki"]);
  expect(here.state?.servers).toEqual([{ ...tickets, taken: true }, wiki]);
  list.remove(id);
  restart();
  expect(await usable()).toEqual(["hub-wiki"]);
});

test("many calls wait for a free place at the hub", async () => {
  const client = await connect(await session(), "hub-tickets");
  const [ssh] = started;
  ssh!.answer = () => {};
  const calls = Array.from({ length: maxCalls + 4 }, () => client.callTool({ name: "look_up" }));
  await expect.poll(() => ssh!.asked.length).toBe(maxCalls);
  const done = new Set<number>();
  ssh!.answer = ({ id }) => {
    done.add(id);
    ssh!.say({ is: "result", id, result: { content: [] } });
  };
  for (const { id } of ssh!.asked.slice()) ssh!.say({ is: "result", id, result: { content: [] } });
  await Promise.all(calls);
  expect(ssh!.asked).toHaveLength(maxCalls + 4);
  expect(done.size).toBe(4);
});

test.each([
  ["a line that is no answer", "hello\n"],
  ["an answer over the limit", "x".repeat(maxReplyBytes + 1)],
  [
    "two servers with one name",
    { is: "servers", servers: [tickets, { ...wiki, name: "tickets" }] },
  ],
  ["a name that is none", { is: "servers", servers: [{ ...tickets, name: "tickets\nallow" }] }],
  ["a name that is too long", { is: "servers", servers: [{ ...tickets, name: "a".repeat(29) }] }],
  ["an id with a path", { is: "servers", servers: [{ ...tickets, id: "../s/1" }] }],
])("the connection ends after %s", async (_what, sent) => {
  await session();
  const [ssh] = started;
  if (typeof sent === "string") ssh!.stdout.write(sent);
  else ssh!.say(sent);
  await expect.poll(() => here.state?.state).toBe("unreachable");
  expect(here.state?.servers).toEqual([tickets, wiki]);
});

test("an answer nobody waits for and tools that are none do no harm", async () => {
  const tools = await session();
  const client = await connect(tools, "hub-tickets");
  const [ssh] = started;
  ssh!.say({ is: "result", id: 99, result: {} });
  ssh!.answer = ({ id }) => ssh!.say({ is: "tools", id, result: { tools: [{ name: "a b" }] } });
  await expect(client.listTools()).rejects.toThrow();
  ssh!.answer = ({ id }) => ssh!.say({ is: "result", id, result: { content: [] } });
  const other = await connect(tools, "hub-wiki");
  expect(await other.callTool({ name: "look_up" })).toMatchObject({ content: [] });
});

test("a server that moved to the hub is switched off here once the one there works", async () => {
  const id = own("tickets");
  list.setSwitch({ server: id, scope: "project", id: "shop", on: true });
  list.setSwitch({ server: id, scope: "agent", id: "fake", on: true });
  greet = (ssh) => {
    ssh.answer = (request) => {
      if (request.do === "tools")
        ssh.say({ is: "failed", id: request.id, message: "It needs a key." });
    };
    ssh.open({ ...tickets, status: "needs-secret" });
  };
  here.move({ server: id, to: "t1" });
  await expect.poll(() => here.state?.state).toBe("open");
  expect(here.state?.moved).toEqual([{ server: id, to: "t1", done: false }]);
  const [ssh] = started;
  ssh!.say({ is: "servers", servers: [tickets] });
  await expect.poll(() => ssh!.asked.at(-1)?.do).toBe("end");
  expect(list.get(id)?.enabled).toBe(true);

  ssh!.answer = (request) => {
    if (request.do === "tools") ssh!.say({ is: "tools", id: request.id, result: listing });
  };
  await session();
  await expect.poll(() => here.state?.moved).toEqual([{ server: id, to: "t1", done: true }]);
  expect(started).toHaveLength(1);
  expect(list.get(id)?.enabled).toBe(false);
  expect(names(await session("shop", "other", "folder"))).toEqual(["hub-tickets"]);
  expect(names(await session("other", "fake", "agent"))).toEqual(["hub-tickets"]);
  list.update({ id, enabled: true });
  expect(here.state?.moved).toEqual([]);
  list.update({ id, enabled: false });
  expect(list.enabled("shop", "other")).toHaveLength(1);
  expect(list.enabled("other", "fake")).toHaveLength(1);
});

test.each(["arguments", "name"])(
  "editing the %s while the hub copy needs a key cancels the move",
  async (field) => {
    const id = own("tickets");
    list.setSwitch({ server: id, scope: "project", id: "shop", on: true });
    greet = (ssh) => ssh.open({ ...tickets, status: "needs-secret" });
    here.move({ server: id, to: "t1" });
    await expect.poll(() => here.state?.servers[0]?.status).toBe("needs-secret");
    list.follow(() => changes++);
    const before = changes;
    if (field === "name") list.update({ id, name: "hubspot" });
    else
      list.update({
        id,
        transport: { kind: "command", command: "/bin/true", args: ["new"], env: {}, secretEnv: [] },
      });
    expect(changes).toBe(before + 1);
    started[0]!.say({ is: "servers", servers: [tickets] });
    await expect.poll(() => here.state?.servers).toEqual([tickets]);
    expect(list.get(id)?.enabled).toBe(true);
    expect(here.state?.review).toEqual([id]);
    expect(list.enabled("shop", "fake")).toHaveLength(1);
    expect(here.state?.moved).toEqual([]);
  },
);

test("an edit before move registration tells every device to review the hub copy", () => {
  const id = own("tickets");
  const original = { name: "tickets", enabled: true, transport: list.transport(id)! };
  list.update({ id, name: "issues" });
  expect(here.state?.review).toBeUndefined();
  const before = changes;
  expect(() => here.move({ server: id, to: "t1", ifUnchanged: original })).toThrow(
    "This server changed",
  );
  expect(here.state?.review).toEqual([id]);
  expect(changes).toBe(before + 1);
  expect(here.state?.moved).toEqual([]);
  expect(list.get(id)?.enabled).toBe(true);
});

test("turning the hub copy off and on keeps the original off", async () => {
  const id = own("tickets");
  list.setSwitch({ server: id, scope: "project", id: "shop", on: true });
  greet = (ssh) => ssh.open(tickets);
  here.move({ server: id, to: "t1" });
  await expect.poll(() => here.state?.moved).toEqual([{ server: id, to: "t1", done: true }]);

  const ssh = started[0]!;
  ssh.say({ is: "servers", servers: [] });
  await expect.poll(() => here.state?.servers).toEqual([]);
  expect(here.state?.moved).toEqual([]);
  expect(here.state?.suppressed).toEqual([id]);
  const off = names(await session("shop", "fake", "off"));
  ssh.say({ is: "servers", servers: [tickets] });
  await expect.poll(() => here.state?.servers).toEqual([tickets]);
  expect(here.state?.moved).toEqual([{ server: id, to: "t1", done: true }]);
  const on = names(await session("shop", "fake", "on"));
  expect({ off, on }).toEqual({ off: [], on: ["hub-tickets"] });

  here.use(null, false);
  expect(names(await session())).toEqual(["tickets"]);
});

test("another hub starts with nothing of the one before", async () => {
  const id = own("tickets");
  await session();
  here.leaveOut({ server: "w1", scope: "computer", out: true });
  here.move({ server: id, to: "none-yet" });
  here.use("22222222-0000-4000-8000-000000000000", false);
  expect(here.state).toEqual({ state: "new", servers: [], out: [], moved: [] });
  expect(list.get(id)?.enabled).toBe(true);
  here.use(null, false);
  expect(here.state).toBeUndefined();
  expect(names(await session())).toEqual(["tickets"]);
  expect(notices).toEqual([]);
});

test("only a hub that takes it hears what a call is a part of", async () => {
  const trace = "4bf92f3577b34da6a3ce929d0e0e4736";
  const asked = async (more: object) => {
    const line = new HubLine({
      clock,
      log: () => {},
      way: () => ({ folder: root, user: "sam", addresses: [{ address: "192.0.2.1", port: 22 }] }),
      servers: () => {},
      changed: () => {},
      start: (() => {
        const ssh = new Ssh();
        started.push(ssh);
        setImmediate(() => greet(ssh));
        return ssh;
      }) as unknown as typeof startSsh,
    });
    greet = (ssh) => {
      ssh.stdout.write(hubTakeLine("open"));
      ssh.say({ is: "servers", servers: [], ...more });
    };
    await line.connect();
    await new Promise(setImmediate);
    const question = { do: "call", session: 1, server: "t1", tool: "look_up", arguments: {} };
    await record.run(record.start("mcp", {}, { parent: { trace, span: "00f067aa0ba902b7" } }), () =>
      line.ask(question as HubQuestion, new AbortController().signal),
    );
    line.reset();
    return started.at(-1)!.asked.at(-1)!;
  };
  record.gather({});
  expect(await asked({ traces: true })).toMatchObject({
    trace: expect.stringMatching(`^00-${trace}-[0-9a-f]{16}-01$`) as unknown,
  });
  expect(await asked({})).not.toHaveProperty("trace");
  await record.close();
});

test("joining the same hub keeps a tool call in progress", async () => {
  const client = await connect(await session(), "hub-tickets");
  const ssh = started[0]!;
  ssh.answer = () => {};
  const call = client.callTool({ name: "look_up" });
  await expect.poll(() => ssh.asked.length).toBe(1);
  here.joined();
  ssh.say({ is: "result", id: ssh.asked[0]!.id, result: { content: [] } });
  expect(await call).toMatchObject({ content: [] });
});

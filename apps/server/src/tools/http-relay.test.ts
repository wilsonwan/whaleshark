import { request as https } from "node:https";
import { randomUUID } from "node:crypto";
import { IncomingMessage, request, type ServerResponse } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { GivenSecrets } from "../given-secrets.ts";
import { Directory } from "../directory.ts";
import { McpApps } from "../mcp/apps.ts";
import { McpList } from "../mcp/list.ts";
import { record } from "../record/index.ts";
import { readSpans } from "../record/test-reading.ts";
import { TurnRecord } from "../record/turns.ts";
import { memoryDatabase } from "../test-connection.ts";
import { TestClock } from "../test-sessions.ts";
import { httpDocs, initialized, listing, reply, serveDocs, version } from "../mcp/http-docs.ts";
import type { Http, Resolve } from "../mcp/http.ts";
import { ToolsEndpoint, type SessionTools } from "./endpoint.ts";
import { catalogueOf } from "./find-tools.ts";
import { firstTools } from "./first-tools.ts";
import type { AdapterTools } from "../adapter.ts";
import { HttpSlots } from "./http-transport.ts";
import { maxPayload, maxPending, RelayBudget } from "./relay-buffers.ts";

vi.mock("node:https", async (original) => {
  const module = await original<typeof import("node:https")>();
  return {
    ...module,
    request: vi.fn(() => {
      throw new Error("private-error");
    }),
  };
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

const call = (id: number | string, method: string) => ({ jsonrpc: "2.0", id, method });
const init = {
  ...call("0", "initialize"),
  params: {
    protocolVersion: version,
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  },
};
const ready = { jsonrpc: "2.0", method: "notifications/initialized" };
const info = { jsonrpc: "2.0", method: "notifications/info", params: { data: "🐋" } };
const event = (data: unknown) => "data: " + JSON.stringify(data) + "\n\n";
const stream = { "Content-Type": "text/event-stream" };
let root: string, list: McpList, endpoint: ToolsEndpoint, service: SessionTools, clock: TestClock;
let id: string,
  secret: string,
  given: string,
  tools: AdapterTools,
  logs: string[],
  notices: string[],
  used: string[],
  transport: Http;
let docs: Awaited<ReturnType<typeof httpDocs>>, resolve: Resolve;
const rotate = (value: string | null) =>
  list.setSecret({ id, kind: "header", name: "Authorization", value });
let apps: McpApps;
const grant = (session = "one", agent = "fake") => {
  const secrets = new GivenSecrets();
  secrets.add(0, given);
  const { tools } = service.grant(session, {
    agent,
    project: "project",
    env: { HOME: root },
    secrets,
  });
  tools.confirmServers!(tools.servers.map((s) => s.name));
  return tools;
};

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "http-"));
  docs = await httpDocs();
  clock = new TestClock();
  logs = [];
  notices = [];
  used = [];
  given = randomUUID();
  secret = randomUUID();
  resolve = async () => [{ address: "127.0.0.1", family: 4 }];
  list = new McpList({
    db: memoryDatabase(),
    directory: new Directory(),
    dataDir: root,
    uid: process.getuid!(),
  });
  transport = {
    kind: "http",
    url: docs.url,
    auth: "none",
    headers: { Accept: "ignored", "X-Plain": "plain" },
    secretHeaders: ["Authorization"],
  };
  id = list.add({ name: "http-docs", enabled: true, transport }).id;
  rotate(secret);
  const log = (line: string) => logs.push(line);
  endpoint = await ToolsEndpoint.open({ version: "1", clock, log });
  service = endpoint.serve({
    catalogue: catalogueOf(firstTools()),
    clock,
    sessions: () => {
      throw new Error();
    },
  });
  apps = new McpApps();
  service.relay!({
    apps,
    clock,
    log,
    list,
    folder: async () => {
      throw new Error();
    },
    resolve: (host) => resolve(host),
    notice: (_, text) => notices.push(text),
    trusted: () => false,
    used: (server) => used.push(server),
    processesFor: () => ({ add: vi.fn(), remove: vi.fn() }),
  });
  tools = grant();
});
afterEach(async () => {
  await endpoint.stop();
  await docs.close();
  rmSync(root, { recursive: true, force: true });
  expect(clock.pending).toBe(0);
  const output = JSON.stringify([logs, notices, tools.servers]);
  for (const value of [
    secret,
    given,
    tools.token,
    docs.url,
    "private-error",
    "challenge",
    "Authorization",
  ])
    expect(output.includes(value)).toBe(false);
  expect(JSON.stringify(docs.received).includes(tools.token)).toBe(false);
});

function send(
  body: unknown,
  link?: string,
  method = "POST",
  access = tools,
  url = access.servers[0]!.url,
) {
  return fetch(url, {
    method,
    headers: {
      accept: "application/json, text/event-stream",
      authorization: "Bearer " + access.token,
      "content-type": "application/json",
      cookie: "client-only",
      "x-private": "client-only",
      ...(link && { "mcp-session-id": link }),
    },
    body: method === "POST" ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
    signal: AbortSignal.timeout(10000),
  });
}
async function events(response: Response) {
  return (await response.text())
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .map((line) => JSON.parse(line.slice(6)) as unknown);
}
async function open() {
  const response = await send(init);
  expect(response.status).toBe(200);
  const link = response.headers.get("mcp-session-id");
  expect(link).toMatch(/^[0-9a-f-]{36}$/);
  expect(await events(response)).toEqual([{ jsonrpc: "2.0", id: "0", result: initialized }]);
  const accepted = await send(ready, link!);
  expect(accepted.status).toBe(202);
  expect(await accepted.text()).toBe("");
  return link!;
}
const reconnect = (changes: Partial<Http>) => {
  transport = { ...transport, ...changes };
  list.update({ id, transport });
  tools = grant();
};

test("an app records each actual call against the original server", async () => {
  tools = grant("two", "codex");
  const link = await open();
  expect(await (await send(init)).json()).toHaveProperty("error");
  expect(docs.received).toHaveLength(2);
  const uri = "ui://docs/message";
  const result = { content: [] };
  docs.handle = ({ body }, res) => {
    if (body?.method === "tools/list")
      reply(res, body.id, {
        tools: [{ ...listing.tools[0], _meta: { ui: { resourceUri: uri } } }],
      });
    else if (body?.method === "resources/read")
      reply(res, body.id, {
        contents: [{ uri, text: "<p>Hello</p>", mimeType: "text/html;profile=mcp-app" }],
      });
    else if (typeof body?.id === "string")
      res
        .writeHead(200, stream)
        .end(
          event({ jsonrpc: "2.0", method: "notifications/tools/list_changed" }) +
            event({ jsonrpc: "2.0", id: body.id, result }),
        );
    else reply(res, body?.id, result);
  };
  await events(await send(call(0, "tools/list"), link));
  const params = { name: "show_message", arguments: {} };
  await events(await send({ ...call(1, "tools/call"), params }, link));
  const app = tools.mcpApp!("http-docs", params.name, {}, result)!;
  const view = { app, session: "two" };
  expect((await apps.request(view)).html).toBeTruthy();
  clock.advance(61000);
  const { confirm } = await apps.request({ ...view, call: params });
  expect(confirm).toBeTruthy();
  expect(used).toEqual([id]);
  expect(await apps.request({ ...view, call: { ...params, approval: confirm } })).toEqual({
    result,
  });
  expect(used).toEqual([id, id]);
  expect((await apps.request({ ...view, call: params })).confirm).toBeTruthy();
  expect(docs.received.at(-1)?.body?.method).toBe("tools/list");
});

test("a failed tool call from a deleted turn still replies without recording it", async () => {
  const session = randomUUID();
  tools = grant(session);
  const link = await open();
  docs.handle = ({ body }, res) => reply(res, body?.id, { isError: true });
  record.gather({});
  record.useFolder({ dataDir: root, uid: process.getuid!(), log: () => {} });
  record.keep(true);
  const turn = new TurnRecord({
    session,
    project: "project",
    parentSession: null,
    agent: "fake",
    model: null,
    cause: "message",
  });
  try {
    record.keep(false);
    await record.flushed();
    record.keep(true);
    const tool = { ...call(1, "tools/call"), params: { name: "show_message" } };
    expect(await events(await send(tool, link))).toEqual([
      { jsonrpc: "2.0", id: 1, result: { isError: true } },
    ]);
    await record.flushed();
    expect(readSpans(join(root, "record"))).toEqual([]);
  } finally {
    turn.end("done");
    await record.close();
  }
});

test.each([false, true])(
  "each hop has its own headers, protocol and session, stateful %s",
  async (stateful) => {
    const upstream = "u".repeat(1024);
    docs.handle = (call, res) => {
      if (call.body?.method === "initialize" && stateful) res.setHeader("MCP-Session-Id", upstream);
      res.setHeader("Set-Cookie", "private");
      serveDocs(call, res);
    };
    const link = await open();
    service.trustChanged!("project");
    const response = await send(call(0, "tools/list"), link);
    expect(response.headers.has("set-cookie")).toBe(false);
    expect(await events(response)).toEqual([{ jsonrpc: "2.0", id: 0, result: listing }]);
    const tool = {
      ...call(1, "tools/call"),
      params: { name: "show_message", arguments: { x: "plain" } },
      extra: 1,
    };
    expect(await events(await send(tool, link))).toEqual([
      { jsonrpc: "2.0", id: 1, result: { received: tool } },
    ]);
    expect(used).toEqual([id]);
    expect((await send(info, link)).status).toBe(202);
    expect(docs.received[4]?.body).toEqual(info);
    expect((await send(null, link, "GET")).status).toBe(405);
    expect((await send(null, link, "DELETE")).status).toBe(200);
    expect((await send(info, link)).status).toBe(404);
    expect(docs.received).toHaveLength(stateful ? 7 : 6);
    for (const [index, entry] of docs.received.entries()) {
      expect(entry.url).toBe("/docs?q=1");
      const { authorization, ...headers } = entry.headers;
      expect(authorization === secret).toBe(true);
      expect(headers).toEqual({
        host: new URL(docs.url).host,
        connection: "close",
        "x-plain": "plain",
        "accept-encoding": "identity",
        accept: entry.body ? "application/json, text/event-stream" : "text/event-stream",
        ...(entry.body && {
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(JSON.stringify(entry.body))),
        }),
        ...(index && { "mcp-protocol-version": version }),
        ...(index && stateful && { "mcp-session-id": upstream }),
      });
    }
  },
);

test("SSE sends each event once and routes a reply to the exact POST in either direction", async () => {
  const link = await open();
  const question = call("same", "roots/list");
  const answer = { jsonrpc: "2.0", id: "same", result: { roots: [], extra: true } };
  const result = {
    jsonrpc: "2.0",
    id: "same",
    error: { code: -32001, message: "example", data: { extra: true } },
  };
  let post: ServerResponse;
  docs.handle = (req, res) => {
    if (req.method === "GET") return res.writeHead(200, stream).write(event(info));
    if (req.body?.method) {
      post = res;
      res
        .writeHead(200, stream)
        .write(": ignore\r\n\r\nid: 8\r\ndata:\r\n\r\n" + event(info) + event(question));
    } else {
      res.writeHead(202).end();
      post.end(event(result));
    }
  };
  const get = await send(null, link, "GET");
  expect((await send(null, link, "GET")).status).toBe(409);
  const response = await send(call("same", "example"), link);
  expect((await send(answer, link)).status).toBe(202);
  expect(docs.received.at(-1)?.body).toEqual(answer);
  expect(await events(response)).toEqual([info, question, result]);
  tools.release!();
  expect(await events(get)).toEqual([info]);
});

test("a ping during initialization gets a local reply on the private session", async () => {
  let start: ServerResponse;
  docs.handle = (req, res) => {
    if (req.body?.method === "initialize") {
      start = res;
      res.writeHead(200, { ...stream, "Mcp-Session-Id": "private" }).write(event(call(7, "ping")));
    } else if (req.body?.id === 7) {
      res.writeHead(202).end();
      start.end(event({ jsonrpc: "2.0", id: "0", result: initialized }));
    } else serveDocs(req, res);
  };
  await open();
  expect(docs.received[1]?.body).toEqual({ jsonrpc: "2.0", id: 7, result: {} });
  expect(docs.received[1]?.headers["mcp-session-id"]).toBe("private");
});

test.each(["GET", "POST"])(
  "a response on the wrong %s stream ends only that link",
  async (method) => {
    const link = await open(),
      sibling = await open();
    docs.handle = (req, res) => {
      res.writeHead(200, stream);
      if (req.body?.id === 1) res.write(event(info));
      else res.end(event({ jsonrpc: "2.0", id: 1, result: { wrong: true } }));
    };
    const first = await send(call(1, "wait"), link);
    const second = await send(call(2, "test"), link, method);
    expect(await first.text()).toContain("connection ended");
    expect(await second.text()).not.toContain("wrong");
    docs.handle = serveDocs;
    expect((await send(info, link)).status).toBe(404);
    expect((await send(info, sibling)).status).toBe(202);
  },
);

test("missing, unreadable, short and pending sign-in credentials never dispatch", async () => {
  rotate(null);
  const refused = async (message: string) => {
    const response = await send(init);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      jsonrpc: "2.0",
      id: "0",
      error: { code: -32000, message },
    });
  };
  const missing = "The MCP server http-docs needs a secret.";
  await refused(missing);
  rotate(secret);
  const path = join(root, "mcp", "secrets", id, "header-Authorization");
  writeFileSync(path, Buffer.from([255]));
  await refused(missing);
  expect(list.update({ id, name: "http-docs" }).status).toBe("needs-secret");
  reconnect({ auth: "oauth" });
  await refused(missing);
  rotate(secret);
  await refused("Sign in to http-docs in Whaleshark.");
  rotate("🐋ab");
  expect(grant("other").servers).toEqual([]);
  rotate(secret);
  expect((await send(init)).status).toBe(404);
  reconnect({ auth: "none" });
  writeFileSync(path, "abc");
  expect(await (await send(init)).text()).toContain("connection ended");
  expect((await send(init)).status).toBe(404);
  expect(notices).toHaveLength(3);
  expect(docs.received).toHaveLength(0);
});

test("failed origin edits preserve access, rotation restarts all links and disabling lasts until reopen", async () => {
  const link = await open();
  expect(() =>
    list.update({ id, transport: { ...transport, url: "https://other.example/" } }),
  ).toThrow();
  list.update({ id, name: "changed" });
  expect(tools.servers[0]?.name).toBe("http-docs");
  expect((await send(info, link)).status).toBe(202);
  rotate(randomUUID());
  expect((await send(info, link)).status).toBe(404);
  const next = await open();
  expect(docs.received.at(-1)?.headers.authorization !== secret).toBe(true);
  list.setSwitch({ server: id, scope: "agent", id: "fake", on: false });
  list.setSwitch({ server: id, scope: "agent", id: "fake", on: true });
  expect((await send(info, next)).status).toBe(404);
  expect((await send(init)).status).toBe(404);
  tools = grant();
  await open();
  list.update({
    id,
    transport: { kind: "command", command: "node", args: [], env: {}, secretEnv: [] },
  });
  expect((await send(init)).status).toBe(404);
});

test.each([401, 307])(
  "status %i logs once without forwarding a challenge, body or redirect",
  async (code) => {
    const link = await open();
    docs.handle = (_, res) =>
      res
        .writeHead(code, { Location: docs.url, "WWW-Authenticate": "challenge" })
        .end("private-error");
    const response = await send(call(1, "ping"), link);
    expect(response.headers.has("www-authenticate")).toBe(false);
    const text = await response.text();
    expect(text).toContain(
      code === 401 ? "Check the credentials for http-docs in Whaleshark." : "connection ended",
    );
    expect(text.includes("private-error")).toBe(false);
    expect((await send(info, link)).status).toBe(404);
    expect(logs.slice(1)).toEqual(["MCP server " + id + " in session one: HTTP " + code]);
    expect(docs.received).toHaveLength(3);
  },
);

test.each(["GET", "response"])("failed %s returns 502 before headers", async (kind) => {
  const link = await open();
  docs.handle = (req, res) => {
    if (req.body?.method === "wait") res.writeHead(200, stream).write(event(call(7, "ping")));
    else res.writeHead(500).end("private-error");
  };
  const waiting = kind === "response" ? await send(call(1, "wait"), link) : undefined;
  const response = await send(
    waiting ? { jsonrpc: "2.0", id: 7, result: {} } : info,
    link,
    kind === "GET" ? "GET" : "POST",
  );
  expect(response.status).toBe(502);
  expect(await response.text()).toBe("");
  if (waiting) expect(await waiting.text()).toContain("connection ended");
});

test("an invalid upstream session id ends the link", async () => {
  docs.handle = (req, res) => {
    res.setHeader("mcp-session-id", "a b");
    serveDocs(req, res);
  };
  expect(await (await send(init)).text()).toContain("connection ended");
});

test("bodies cannot carry their presented bearer, including escaped keys", async () => {
  const link = await open();
  const escaped = Array.from(tools.token)
    .map((c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"))
    .join("");
  for (const extra of ['"value":"' + escaped + '"', '"' + escaped + '":true']) {
    expect((await send("{" + extra + "," + JSON.stringify(init).slice(1))).status).toBe(400);
    expect((await send("{" + extra + "," + JSON.stringify(info).slice(1), link)).status).toBe(400);
  }
  expect(docs.received).toHaveLength(2);
});

test("four concurrent starts reserve their places and eviction aborts only the oldest link's reads", async () => {
  const held: ServerResponse[] = [];
  docs.handle = (req, res) => {
    if (held.length === 4) return serveDocs(req, res);
    held.push(res);
  };
  const starts: Promise<Response>[] = [];
  for (let i = 0; i < 4; i++) {
    starts.push(send(init));
    await vi.waitFor(() => expect(held).toHaveLength(i + 1));
  }
  expect((await send(init)).status).toBe(503);
  expect(held).toHaveLength(4);
  docs.handle = serveDocs;
  const links: string[] = [];
  for (const index of [2, 0, 1, 3]) {
    reply(held[index]!, "0", initialized);
    const response = await starts[index]!;
    const link = response.headers.get("mcp-session-id")!;
    await response.text();
    links.push(link);
    expect((await send(ready, link)).status).toBe(202);
  }
  expect(new Set(links).size).toBe(4);
  const partial = (link: string) => {
    const req = request(tools.servers[0]!.url, {
      method: "POST",
      headers: {
        authorization: "Bearer " + tools.token,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "mcp-session-id": link,
        "content-length": Buffer.byteLength(JSON.stringify(info)),
      },
    });
    let status: number | undefined;
    req.once("response", (res) => {
      res.resume();
      status = res.statusCode;
    });
    req.once("error", () => {
      status = 0;
    });
    req.write("{");
    return { req, status: () => status };
  };
  const first = partial(links[0]!),
    second = partial(links[1]!);
  try {
    await vi.waitFor(() => expect(clock.pending).toBe(2));
    await open();
    await vi.waitFor(() => expect(first.status()).toBe(404));
    second.req.end(JSON.stringify(info).slice(1));
    await vi.waitFor(() => expect(second.status()).toBe(202));
    for (const method of ["GET", "POST", "DELETE"])
      expect((await send(info, links[0], method)).status).toBe(404);
  } finally {
    first.req.destroy();
    second.req.destroy();
    clock.advance(10000);
  }
});

test("the catalogue, another address and another grant cannot borrow an HTTP session", async () => {
  list.add({ name: "other", enabled: true, transport: { ...transport, secretHeaders: [] } });
  tools = grant();
  const other = grant("two");
  const link = await open();
  for (const method of ["POST", "GET", "DELETE"]) {
    expect((await send(info, link, method, tools, tools.url)).status).toBe(404);
    expect((await send(info, link, method, tools, tools.servers[1]!.url)).status).toBe(404);
    expect((await send(info, link, method, other)).status).toBe(404);
  }
  expect(docs.received).toHaveLength(2);
  expect((await send(info, link)).status).toBe(202);
});

test.each(["release", "stop", "rotate", "edit", "timeout"])(
  "a late lookup after %s cannot connect",
  async (kind) => {
    useLocalhost();
    const lookup = deferred<Awaited<ReturnType<Resolve>>>();
    const entered = deferred<void>();
    resolve = () => {
      entered.resolve();
      return lookup.promise;
    };
    const answer = send(init)
      .then((res) => res.text())
      .catch(() => "closed");
    await entered.promise;
    if (kind === "release") tools.release!();
    if (kind === "stop") await endpoint.stop();
    if (kind === "rotate") rotate(randomUUID());
    if (kind === "edit")
      list.update({ id, transport: { ...transport, url: transport.url + "changed" } });
    if (kind === "timeout") {
      clock.advance(29999);
      expect(clock.pending).toBeGreaterThan(0);
      clock.advance(1);
    }
    const text = await answer;
    if (kind !== "stop")
      expect(text).toContain(kind === "timeout" ? "within 30 seconds" : "connection ended");
    expect(clock.pending).toBe(0);
    lookup.resolve([{ address: "127.0.0.1", family: 4 }]);
    await new Promise((done) => setImmediate(done));
    expect(docs.received).toHaveLength(0);
  },
);

test.each(["headers", "ack", "delete"])(
  "the 30 second deadline includes completion of %s",
  async (kind) => {
    docs.handle = (req, res) => {
      res.setHeader("mcp-session-id", "private");
      serveDocs(req, res);
    };
    const link = await open();
    const arrived = deferred<ServerResponse>();
    const read = vi.spyOn(IncomingMessage.prototype, Symbol.asyncIterator);
    try {
      docs.handle = (_, res) => arrived.resolve(res);
      const response = send(
        kind === "ack" ? info : call(1, "wait"),
        link,
        kind === "delete" ? "DELETE" : "POST",
      );
      const upstream = await arrived.promise;
      clock.advance(1000);
      if (kind !== "headers") {
        upstream.writeHead(kind === "ack" ? 202 : 200).flushHeaders();
        await vi.waitFor(() =>
          expect(
            read.mock.contexts.some(
              (message) => message instanceof IncomingMessage && message.statusCode !== undefined,
            ),
          ).toBe(true),
        );
      }
      clock.advance(28999);
      expect(clock.pending).toBeGreaterThan(0);
      clock.advance(1);
      expect(clock.pending).toBe(0);
      const result = await response;
      if (kind === "headers") expect(await result.text()).toContain("connection ended");
      else expect(result.status).toBe(502);
      await vi.waitFor(() => expect(upstream.destroyed).toBe(true));
      expect((await send(info, link)).status).toBe(404);
    } finally {
      read.mockRestore();
    }
  },
);

test.each(["GET", "progress"])(
  "a complete message resets only the idle clock on %s",
  async (kind) => {
    const link = await open();
    const get = kind === "GET";
    const progress = {
      jsonrpc: "2.0",
      method: "notifications/progress",
      params: { progressToken: "a", progress: 1 },
    };
    const arrived = deferred<ServerResponse>();
    docs.handle = (_, res) => {
      res.writeHead(200, stream).write(event(info));
      arrived.resolve(res);
    };
    const response = await send(
      { ...call(1, "wait"), params: { _meta: { progressToken: "a" } } },
      link,
      get ? "GET" : "POST",
    );
    const upstream = await arrived.promise;
    const reader = response.body!.getReader();
    const next = async () => new TextDecoder().decode((await reader.read()).value);
    expect(await next()).toContain("notifications/info");
    clock.advance(299999);
    upstream.write(event(progress));
    expect(await next()).toContain("notifications/progress");
    clock.advance(1);
    if (get) {
      expect(clock.pending).toBe(1);
      clock.advance(299998);
      const take = vi.spyOn(RelayBudget.prototype, "take");
      try {
        const priming = "id: 123\ndata:\n\n";
        upstream.write(": keep alive\n\n" + priming);
        await vi.waitFor(() => expect(take).toHaveBeenCalledWith(priming.length));
      } finally {
        take.mockRestore();
      }
      expect(clock.pending).toBe(1);
      clock.advance(1);
    }
    expect(clock.pending).toBe(0);
    if (!get) expect(await next()).toContain("connection ended");
    await vi.waitFor(() => expect(upstream.destroyed).toBe(true));
    expect((await send(info, link)).status).toBe(404);
  },
);

test("the initialization deadline starts before the local body is complete", async () => {
  const text = JSON.stringify(init);
  const req = request(tools.servers[0]!.url, {
    method: "POST",
    headers: {
      authorization: "Bearer " + tools.token,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      "content-length": Buffer.byteLength(text),
    },
  });
  let reply = "";
  req.on("response", (res) =>
    res.on("data", (part) => {
      reply += part;
    }),
  );
  req.on("error", () => {
    reply = "closed";
  });
  docs.handle = () => {};
  try {
    req.write(text.slice(0, -1));
    await vi.waitFor(() => expect(clock.pending).toBe(1));
    clock.advance(9999);
    req.end("}");
    await vi.waitFor(() => expect(docs.received).toHaveLength(1));
    clock.advance(20000);
    expect(clock.pending).toBe(2);
    clock.advance(1);
    expect(clock.pending).toBe(0);
    await vi.waitFor(() => expect(reply).toContain("within 30 seconds"));
  } finally {
    req.destroy();
  }
});

test("sixteen pending POSTs, cancellation and a local disconnect never replay a call", async () => {
  const link = await open();
  const held = new Map<unknown, ServerResponse>();
  docs.handle = (req, res) => {
    if (req.body?.method === "wait" && held.size < 16) {
      held.set(req.body.id, res);
      res.writeHead(200, stream).write(event(info));
    } else serveDocs(req, res);
  };
  const responses = await Promise.all(
    Array.from({ length: 16 }, (_, i) => send(call(i, "wait"), link)),
  );
  expect(await (await send(call(17, "wait"), link)).text()).toContain("Too many unanswered");
  await responses[0]!.body!.cancel();
  expect(held.get(0)?.destroyed).toBe(false);
  held.get(0)!.end(event({ jsonrpc: "2.0", id: 0, result: {} }));
  const cancel = { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } };
  expect((await send(cancel, link)).status).toBe(202);
  expect(docs.received.at(-1)?.body).toEqual(cancel);
  await vi.waitFor(() => expect(held.get(1)?.destroyed).toBe(true));
  expect((await send(call(1, "wait"), link)).status).toBe(400);
  expect(held.size).toBe(16);
  expect((await send(call(18, "ping"), link)).status).toBe(200);
  tools.release!();
  for (const response of responses.slice(2))
    expect(await response.text()).toContain("connection ended");
});

test.each(["invalid", "huge", "truncated"])(
  "bad upstream %s ends the link without a partial delivery",
  async (kind) => {
    const link = await open();
    docs.handle = (req, res) => {
      if (kind === "invalid")
        return res
          .writeHead(200, stream)
          .end(
            Buffer.concat([
              Buffer.from('data: {"jsonrpc":"2.0","id":1,"result":{"tools":[],"value":"'),
              Buffer.from([255]),
              Buffer.from('"}}\n\n'),
            ]),
          );
      if (kind === "huge")
        return res
          .writeHead(200, { "Content-Type": "application/json" })
          .end(" ".repeat(maxPayload + 1));
      if (kind === "truncated") return res.writeHead(200, stream).end(event(info).slice(0, -1));
      serveDocs(req, res);
    };
    expect(await events(await send(call(1, "tools/list"), link))).toEqual([
      {
        jsonrpc: "2.0",
        id: 1,
        error: { code: -32000, message: "The MCP server connection ended." },
      },
    ]);
    expect((await send(info, link)).status).toBe(404);
  },
);

test.each(["client", "server"])(
  "decoded keys, literals and split secrets never pass the %s boundary",
  async (side) => {
    for (const value of [secret, given, "1234567"]) {
      if (value === "1234567") rotate(value);
      const link = await open();
      const numeric = value === "1234567";
      const prefix = value.slice(0, 8);
      const rest = value.slice(8);
      const first = { ...info, params: { data: prefix } };
      const last = { ...info, params: numeric ? { n: Number(value) } : { [rest]: true } };
      if (side === "client") {
        if (!numeric) expect((await send(first, link)).status).toBe(202);
        const before = docs.received.length;
        expect((await send(last, link)).status).toBe(400);
        expect(docs.received.length).toBe(before);
      } else {
        docs.handle = (_, res) =>
          res.writeHead(200, stream).end((numeric ? "" : event(first)) + event(last));
        const text = await (await send(call(2, "wait"), link)).text();
        expect(text.includes(numeric ? value : rest)).toBe(false);
        expect(text).toContain("connection ended");
        docs.handle = serveDocs;
      }
      expect((await send(info, link)).status).toBe(404);
    }
  },
);

test("a full upstream budget refuses starts, notifications and streams before committing local headers", async () => {
  const reserve = vi.spyOn(HttpSlots.prototype, "reserve");
  try {
    const link = await open();
    const slots = reserve.mock.contexts[0];
    if (!(slots instanceof HttpSlots)) throw new Error();
    const releases = Array.from({ length: 256 }, () => slots.reserve()!);
    expect(releases.every(Boolean)).toBe(true);
    expect(slots.reserve()).toBeUndefined();
    for (const response of [
      await send(init),
      await send(info, link),
      await send(call(1, "ping"), link),
      await send(null, link, "GET"),
    ])
      expect(response.status).toBe(503);
    expect(docs.received.length).toBe(2);
    releases.pop()!();
    expect((await send(info, link)).status).toBe(202);
    expect(slots.full).toBe(false);
    for (const release of releases) release();
  } finally {
    reserve.mockRestore();
  }
});

test("partial events share the endpoint budget and release it on revocation", async () => {
  const link = await open();
  const take = vi.spyOn(RelayBudget.prototype, "take");
  try {
    docs.handle = (_, res) => res.writeHead(200, stream).write(":" + "a".repeat(999));
    const response = await send(null, link, "GET");
    await vi.waitFor(() => expect(take).toHaveBeenCalledWith(1000));
    const budget = take.mock.contexts[0];
    if (!(budget instanceof RelayBudget)) throw new Error();
    expect(budget.take(maxPending - 999)).toBe(false);
    expect(budget.take(maxPending - 1000)).toBe(true);
    tools.release!();
    expect(await response.text()).toBe("");
    expect(budget.take(1000)).toBe(true);
  } finally {
    take.mockRestore();
  }
});

test("a TLS failure is fixed text and changing lookup results are checked on every POST", async () => {
  rotate(null);
  reconnect({ url: "https://docs.example/notes", secretHeaders: [] });
  resolve = async () => [{ address: "8.8.8.8", family: 4 }];
  expect(await (await send(init)).text()).toContain("connection ended");
  expect(https).toHaveBeenCalledOnce();
  resolve = async () => [{ address: "127.0.0.1", family: 4 }];
  expect(await (await send(init)).text()).toContain("connection ended");
  expect(https).toHaveBeenCalledOnce();
  expect(docs.received).toHaveLength(0);
});

test("a GET can end or disconnect and reconnect without a replay", async () => {
  const link = await open();
  docs.handle = (_, res) => res.writeHead(200, stream).end(event(info).repeat(3));
  expect(await events(await send(null, link, "GET"))).toEqual([info, info, info]);
  docs.handle = (_, res) => res.writeHead(200, stream).write(event(info));
  const opened = await send(null, link, "GET");
  await opened.body!.cancel();
  await vi.waitFor(() => expect(clock.pending).toBe(0));
  docs.handle = (_, res) => res.writeHead(200, stream).end(event(info));
  expect(await events(await send(null, link, "GET"))).toEqual([info]);
  expect(docs.received.filter((r) => r.method === "GET")).toHaveLength(3);
});

test("the seventeenth server request gets one refusal on its own POST", async () => {
  const link = await open();
  const questions = Array.from({ length: 17 }, (_, i) => call(i, "ping"));
  docs.handle = (req, res) => {
    if (req.body?.method) {
      res
        .writeHead(200, stream)
        .end(questions.map(event).join("") + event({ jsonrpc: "2.0", id: 1, result: {} }));
    } else res.writeHead(202).end();
  };
  const messages = await events(await send(call(1, "wait"), link));
  expect(messages.slice(0, -1)).toEqual(questions.slice(0, 16));
  await vi.waitFor(() => expect(docs.received.at(-1)?.body?.id).toBe(16));
  expect(docs.received.at(-1)?.body).toEqual({
    jsonrpc: "2.0",
    id: 16,
    error: { code: -32000, message: "Too many unanswered MCP requests." },
  });
  clock.advance(300000);
  expect((await send(info, link)).status).toBe(404);
});

const localAnswer = { address: "127.0.0.1", family: 4 };
function useLocalhost() {
  rotate(null);
  reconnect({ url: docs.url.replace("127.0.0.1", "localhost") });
  rotate(secret);
}

test.each(["deadline", "capacity"])(
  "a pending reply keeps its server request's %s until accepted",
  async (kind) => {
    useLocalhost();
    const link = await open();
    const questions = Array.from({ length: 16 }, (_, id) => call(id, "ping"));
    docs.handle = (req, res) => {
      if (req.method === "GET")
        return res.writeHead(200, stream).end(questions.map(event).join(""));
      if (req.body?.method === "more")
        return res
          .writeHead(200, stream)
          .end(event(call(16, "ping")) + event({ jsonrpc: "2.0", id: 1, result: {} }));
      serveDocs(req, res);
    };
    if (kind === "deadline") questions.length = 1;
    expect(await events(await send(null, link, "GET"))).toEqual(questions);
    clock.advance(299999);
    const lookup = deferred<Awaited<ReturnType<Resolve>>>();
    const entered = deferred<void>();
    resolve = () => {
      entered.resolve();
      return lookup.promise;
    };
    const answer = { jsonrpc: "2.0", id: 0, result: {} };
    const pending = send(answer, link);
    await entered.promise;
    resolve = async () => [localAnswer];
    expect((await send(answer, link)).status).toBe(400);
    if (kind === "deadline") {
      clock.advance(1);
      lookup.resolve([localAnswer]);
      expect((await pending).status).toBe(502);
      expect(docs.received.some((req) => req.body?.id === 0)).toBe(false);
      expect((await send(info, link)).status).toBe(404);
    } else {
      const messages = await events(await send(call(1, "more"), link));
      lookup.resolve([localAnswer]);
      expect((await pending).status).toBe(202);
      await vi.waitFor(() => expect(clock.pending).toBe(15));
      expect(messages).toEqual([{ jsonrpc: "2.0", id: 1, result: {} }]);
      await vi.waitFor(() => expect(docs.received.some((req) => req.body?.id === 16)).toBe(true));
      expect((await send(answer, link)).status).toBe(400);
    }
  },
);

test("the server request deadline still applies while awaiting acceptance", async () => {
  const link = await open();
  const arrived = deferred<ServerResponse>();
  docs.handle = (req, res) => {
    if (req.method === "GET") return res.writeHead(200, stream).end(event(call(7, "ping")));
    if (req.body?.id === 7) return arrived.resolve(res);
    serveDocs(req, res);
  };
  expect(await events(await send(null, link, "GET"))).toEqual([call(7, "ping")]);
  clock.advance(299999);
  const pending = send({ jsonrpc: "2.0", id: 7, result: {} }, link);
  const upstream = await arrived.promise;
  clock.advance(1);
  expect(clock.pending).toBe(0);
  upstream.writeHead(202).end();
  expect((await pending).status).toBe(502);
  expect((await send(info, link)).status).toBe(404);
});

test("cancelling a pending reply leaves the opposite request with the same id active", async () => {
  useLocalhost();
  const link = await open();
  const arrived = deferred<ServerResponse>();
  docs.handle = (req, res) => {
    if (req.body?.method !== "wait") return serveDocs(req, res);
    res.writeHead(200, stream).write(event(call(7, "ping")));
    arrived.resolve(res);
  };
  const response = await send(call(7, "wait"), link);
  const upstream = await arrived.promise;
  const lookup = deferred<Awaited<ReturnType<Resolve>>>();
  const entered = deferred<void>();
  resolve = () => {
    entered.resolve();
    return lookup.promise;
  };
  const answer = { jsonrpc: "2.0", id: 7, result: {} };
  const pending = send(answer, link);
  await entered.promise;
  const cancel = { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 7 } };
  upstream.end(event(cancel) + event(answer));
  expect(await events(response)).toEqual([call(7, "ping"), cancel, answer]);
  lookup.resolve([localAnswer]);
  expect((await pending).status).toBe(502);
  expect(docs.received).toHaveLength(3);
  expect((await send(info, link)).status).toBe(202);
});

test.each(["initialize", "later", "split"])(
  "the upstream session stays private in a %s message",
  async (kind) => {
    const session = randomUUID();
    docs.handle = (req, res) => {
      if (req.body?.method === "initialize") {
        res.setHeader("Mcp-Session-Id", session);
        if (kind === "initialize") return reply(res, "0", { ...initialized, extra: session });
      }
      if (req.body?.method === "read") {
        if (kind === "split")
          return res
            .writeHead(200, stream)
            .end(
              event({ ...info, params: { data: session.slice(0, 10) } }) +
                event({ jsonrpc: "2.0", id: 1, result: { [session.slice(10)]: true } }),
            );
        return reply(res, 1, { extra: session });
      }
      serveDocs(req, res);
    };
    const result =
      kind === "initialize" ? await send(init) : await send(call(1, "read"), await open());
    const text = await result.text();
    expect(text.includes(session.slice(10))).toBe(false);
    expect(text).toContain("connection ended");
    expect(JSON.stringify(logs).includes(session)).toBe(false);
  },
);

test("a live link checks each dispatch against fresh lookup answers", async () => {
  useLocalhost();
  const lookup = vi.fn(async () => [localAnswer]);
  resolve = lookup;
  const link = await open();
  expect(lookup).toHaveBeenCalledTimes(2);
  expect((await send(info, link)).status).toBe(202);
  expect(lookup).toHaveBeenCalledTimes(3);
  lookup.mockResolvedValue([localAnswer, { address: "192.168.1.1", family: 4 }]);
  expect((await send(null, link, "GET")).status).toBe(502);
  expect(lookup).toHaveBeenCalledTimes(4);
  expect(docs.received).toHaveLength(3);
});

test("a truncated GET event ends the link without passing partial data", async () => {
  const link = await open();
  docs.handle = (_, res) => res.writeHead(200, stream).end(event(info).slice(0, -1));
  expect(await (await send(null, link, "GET")).text()).toBe("");
  docs.handle = serveDocs;
  expect((await send(info, link)).status).toBe(404);
});

import { createHash, randomUUID } from "node:crypto";
import {
  mkdtempSync,
  rmSync,
  readdirSync,
  readFileSync,
  lstatSync,
  mkdirSync,
  writeFileSync,
} from "node:fs";
import { request as https } from "node:https";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { Message, Result } from "@whaleshark/protocol";
import type { AdapterTools } from "../adapter.ts";
import { fakeDictation } from "../dictation/test-dictation.ts";
import { Directory } from "../directory.ts";
import { GivenSecrets } from "../given-secrets.ts";
import { createHandlers, type Handlers } from "../methods.ts";
import { migrations } from "../migrations.ts";
import { setupConnection } from "../test-connection.ts";
import { MemoryProcesses, TestClock } from "../test-sessions.ts";
import { ToolsEndpoint, type SessionTools } from "../tools/endpoint.ts";
import { firstTools } from "../tools/first-tools.ts";
import { serveDocs, version } from "./http-docs.ts";
import type { Http, Resolve } from "./http.ts";
import { McpList } from "./list.ts";
import { issuer, publicAddress, redirect, resource, testIssuer } from "./test-issuer.ts";

vi.mock("node:https", async (original) => ({
  ...(await original<typeof import("node:https")>()),
  request: vi.fn(),
}));
let fixture: Awaited<ReturnType<typeof testIssuer>>;
let clock: TestClock,
  service: SessionTools,
  endpoint: ToolsEndpoint,
  handlers: Handlers,
  directory: Directory,
  db: DatabaseSync;
let list: McpList,
  resolve: Resolve,
  root: string,
  home: string,
  dataDir: string,
  folder: string,
  server: string,
  code: string,
  logs: string[];
let stops: (() => Promise<void>)[];
const transport: Http = {
  kind: "http",
  auth: "oauth",
  url: resource + "#local",
  headers: { "X-Docs": "configured" },
  secretHeaders: [],
};
const definition = { name: "http-docs", enabled: true, transport };
const uid = process.getuid!();
const row = () => directory.get("mcp", "machine")!.data.servers[0]!;
const tokens = () =>
  fixture.seen
    .filter((entry) => entry.path === "/team/token")
    .map(({ body }) => new URLSearchParams(body));
const wait = async (done: () => boolean) =>
  vi.waitFor(() => expect(done()).toBe(true), { timeout: 4000, interval: 5 });
function connect() {
  const client = setupConnection({ handlers, directory });
  client.hello();
  let next = 0;
  const call = async (method: string, params: unknown = { server }) => {
    const id = ++next;
    client.request(id, method, params);
    const response = () =>
      client.sent.find(
        (entry): entry is Extract<Message, { type: "reply" }> =>
          entry.type === "reply" && entry.id === id,
      );
    await wait(() => !!response());
    return response()!;
  };
  return { ...client, call };
}
let a: ReturnType<typeof connect>, b: ReturnType<typeof connect>;
beforeEach(async () => {
  clock = new TestClock();
  fixture = await testIssuer();
  vi.mocked(https).mockImplementation((options, callback) =>
    fixture.send(
      options as import("node:https").RequestOptions,
      callback as (res: IncomingMessage) => void,
    ),
  );
  resolve = async () => [publicAddress];
  logs = [];
  const log = (line: string) => logs.push(line);
  root = mkdtempSync(join(tmpdir(), "oauth-"));
  home = join(root, "home");
  dataDir = join(root, "data");
  for (const dir of [home, dataDir, join(root, "project")]) mkdirSync(dir, { mode: 0o700 });
  db = new DatabaseSync(join(dataDir, "server.db"), { enableForeignKeyConstraints: true });
  db.exec("PRAGMA journal_mode=WAL");
  for (const migration of migrations) migration.run(db);
  endpoint = await ToolsEndpoint.open({ clock, log, version: "1" });
  directory = new Directory();
  stops = [];
  handlers = createHandlers(
    {
      db,
      directory,
      home,
      dataDir,
      uid,
      log,
      processes: new MemoryProcesses(),
      fail: (error) => {
        throw error;
      },
      onStop: (stop) => stops.push(stop),
      machine: { start: vi.fn(), setArchivedSessions: vi.fn(), setDisplayName: vi.fn() },
      tools: {
        containsToken: (text) => endpoint.containsToken(text),
        serve: (options) => {
          service = endpoint.serve(options);
          return {
            ...service,
            relay: (relay) => {
              list = relay.list;
              service.relay!({ ...relay, resolve: (host) => resolve(host) });
            },
          };
        },
      },
    },
    {
      sessionClock: clock,
      adapters: [],
      environment: async () => ({ HOME: home }),
      dictation: fakeDictation,
      tools: firstTools(),
      idleCloseMs: 1000,
      checkCacheMs: 1000,
      maxProjects: 5,
      maxSessions: 5,
    },
  );
  a = connect();
  b = connect();
  code = randomUUID();
  await a.call("directory.subscribe", {});
  await b.call("directory.subscribe", {});
  await a.call("mcp.add", definition);
  server = row().id;
  folder = join(dataDir, "mcp", "secrets", server);
});
afterEach(async () => {
  a.connection.closed();
  b.connection.closed();
  await endpoint.stop();
  for (const stop of stops) await stop();
  await fixture.close();
  db.close();
  rmSync(root, { recursive: true, force: true });
  vi.mocked(https).mockReset();
});

async function start() {
  const reply = await a.call("mcp.signInStart", { server, redirect });
  expect(reply.error?.code).toBeUndefined();
  const result = reply.result as Result<"mcp.signInStart">;
  const params = new URL(result.authorizationUrl).searchParams;
  return { params, state: params.get("state")!, result };
}
const finish = (state: string, client = a) =>
  client.call("mcp.signInFinish", { server, code, state });
async function signIn() {
  const { state } = await start();
  expect((await finish(state)).error?.code).toBeUndefined();
}
function grant(session: string) {
  const { tools } = service.grant(session, {
    agent: session,
    project: "project",
    env: { HOME: home },
    secrets: new GivenSecrets(),
  });
  tools.confirmServers!(["http-docs"]);
  return tools;
}
const init = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: version,
    capabilities: {},
    clientInfo: { name: "fake", version: "1" },
  },
};
const call = (id: number) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name: "read", arguments: {} },
});
function send(tools: AdapterTools, body: unknown = init, link?: string, method = "POST") {
  return fetch(tools.servers[0]!.url, {
    method,
    body: method === "POST" ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      authorization: "Bearer " + tools.token,
      ...(link && { "mcp-session-id": link }),
    },
    signal: AbortSignal.timeout(8000),
  });
}
async function open(tools: AdapterTools) {
  const response = await send(tools);
  const id = response.headers.get("mcp-session-id")!;
  expect(!!id).toBe(true);
  await response.text();
  expect(
    (await send(tools, { jsonrpc: "2.0", method: "notifications/initialized" }, id)).status,
  ).toBe(202);
  return id;
}
function privateValues(entries: Map<string, string>, outputs: unknown[]) {
  const files = readdirSync(dataDir, { recursive: true, encoding: "utf8" });
  expect(files).toContain("server.db-wal");
  for (const [value, file] of entries) {
    expect(JSON.stringify(outputs).includes(value)).toBe(false);
    for (const path of files) {
      expect(path.includes(value)).toBe(false);
      const full = join(dataDir, path);
      if (lstatSync(full).isFile())
        expect(readFileSync(full).includes(value)).toBe(full === join(folder, file));
    }
  }
}
test("two grants use one private dynamic registration and the original checked route", async () => {
  const first = grant("one"),
    second = grant("two");
  const { params, state, result } = await start();
  expect(row().status).toBe("needs-sign-in");
  const waiting = await send(first);
  expect(waiting.status).toBe(200);
  expect(await waiting.json()).toMatchObject({
    error: { code: -32000, message: "Sign in to http-docs in Whaleshark." },
  });
  expect(fixture.docs.received).toHaveLength(0);
  expect(result.confirmClientSecret).toBe(false);
  expect(result.issuer).toBe(issuer);
  expect(result.tokenEndpoint).toBe(issuer + "/token");
  expect(params.get("scope")).toBe("docs:read");
  expect(params.get("resource")).toBe(resource);
  expect(params.get("client_id")).toBe("registered");
  expect(params.get("response_type")).toBe("code");
  expect(params.get("redirect_uri")).toBe(redirect);
  expect(params.get("code_challenge_method")).toBe("S256");
  expect(JSON.parse(fixture.seen.at(-1)!.body).redirect_uris).toEqual([redirect]);
  expect((await b.call("mcp.signInCancel")).error?.code).toBe("authentication_failed");
  expect((await finish(state, b)).error?.code).toBe("authentication_failed");
  expect((await a.call("mcp.signInStart", { server, redirect })).error?.code).toBe("conflict");
  expect((await finish(state)).error?.code).toBeUndefined();
  expect((await finish(state)).error?.code).toBe("authentication_failed");
  expect(row().status).toBe("ok");
  const exchange = tokens()[0]!;
  const verifier = exchange.get("code_verifier")!;
  expect(/^[\w-]{43}$/.test(verifier) && verifier !== state).toBe(true);
  expect(
    createHash("sha256").update(verifier).digest("base64url") === params.get("code_challenge"),
  ).toBe(true);
  expect(exchange.get("redirect_uri")).toBe(redirect);
  expect(exchange.get("resource")).toBe(resource);
  const secret = String(fixture.registration.client_secret);
  expect(exchange.get("code") === code && exchange.get("client_secret") === secret).toBe(true);
  const access = String(fixture.tokens.access_token),
    refresh = String(fixture.tokens.refresh_token);
  for (const { headers } of fixture.seen)
    expect(!headers.authorization && !headers["x-docs"]).toBe(true);
  fixture.docs.handle = (req, res) => {
    if (req.body?.method === "initialize") res.setHeader("mcp-session-id", "upstream");
    serveDocs(req, res);
  };
  const link = await open(first);
  await open(second);
  expect((await send(first, null, link, "GET")).status).toBe(405);
  expect((await send(first, null, link, "DELETE")).status).toBe(200);
  expect(fixture.docs.received).toHaveLength(6);
  for (const req of fixture.docs.received) {
    expect(req.headers.authorization === "Bearer " + access).toBe(true);
    expect(req.headers["x-docs"]).toBe("configured");
    expect(req.url).toBe("/mcp/");
  }
  for (const options of fixture.calls) {
    expect(options.hostname).toBe(publicAddress.address);
    expect(options.servername).toBe(
      (options.headers as Record<string, string>).host ??
        (options.headers as Record<string, string>).Host,
    );
    expect(options.rejectUnauthorized).toBe(true);
    expect(options.maxHeaderSize).toBe(16384);
  }
  const generation = String(
    JSON.parse(readFileSync(join(folder, "oauth-current"), "utf8")).generation,
  );
  expect(readdirSync(folder).sort()).toEqual([
    "oauth-access-" + generation,
    "oauth-current",
    "oauth-refresh-" + generation,
    "oauth-secret-" + generation,
  ]);
  for (const file of readdirSync(folder)) {
    const stat = lstatSync(join(folder, file));
    expect([stat.uid, stat.mode & 0o7777, stat.nlink]).toEqual([uid, 0o600, 1]);
  }
  const hidden = new Map([
    [secret, "oauth-secret-" + generation],
    [access, "oauth-access-" + generation],
    [refresh, "oauth-refresh-" + generation],
    [code, ""],
    [verifier, ""],
  ]);
  privateValues(hidden, [logs, a.logs, b.logs, a.sent, b.sent, row(), first, second]);
  privateValues(new Map([[state, ""]]), [
    logs,
    a.logs,
    b.logs,
    b.sent,
    a.sent.filter((m) => m.type !== "reply" || !m.result?.authorizationUrl),
  ]);
  const restart = new McpList({ db, directory: new Directory(), dataDir, uid }, clock);
  expect(!!restart.oauth.current(server, transport)).toBe(true);
  expect((await b.call("mcp.signOut")).result).toEqual({});
  expect((await a.call("mcp.signOut")).result).toEqual({});
  expect(row().status).toBe("needs-sign-in");
  expect(readdirSync(folder)).toEqual([]);
  expect(!!restart.oauth.current(server, transport)).toBe(false);
  await signIn();
  await open(first);
});

const edit = (changes: Partial<Http>) =>
  a.call("mcp.update", { id: server, transport: { ...transport, ...changes } });
const setSecret = (value: string | null) =>
  a.call("mcp.setSecret", { id: server, kind: "oauth", name: "clientSecret", value });
const begin = () => a.call("mcp.signInStart", { server, redirect });
test("manual client confirmation precedes use and binds the issuer and token endpoint across sign-out", async () => {
  expect((await setSecret(randomUUID())).error?.code).toBe("invalid_params");
  const clientId = "a+b:c";
  await edit({ clientId });
  await signIn();
  expect(tokens()[0]!.get("client_id")).toBe(clientId);
  expect(tokens()[0]!.has("client_secret")).toBe(false);
  const secret = randomUUID();
  await setSecret(secret);
  expect(row()).toMatchObject({
    status: "needs-sign-in",
    transport: { clientSecretSet: true, clientId },
  });
  const first = await start();
  expect(first.result.confirmClientSecret).toBe(true);
  expect((await a.call("mcp.signInCancel")).result).toEqual({});
  expect((await finish(first.state)).error?.code).toBe("authentication_failed");
  expect(readdirSync(folder).sort()).toEqual(["oauth-binding", "oauth-clientSecret"]);
  expect(readFileSync(join(folder, "oauth-binding"), "utf8").includes(issuer)).toBe(false);
  fixture.provider.token_endpoint_auth_methods_supported = ["client_secret_basic"];
  const next = await start();
  expect(next.result.confirmClientSecret).toBe(true);
  fixture.tokens.access_token = "bad";
  expect((await finish(next.state)).error?.code).toBe("authentication_failed");
  expect(readdirSync(folder).sort()).toEqual(["oauth-binding", "oauth-clientSecret"]);
  const basic = "Basic " + Buffer.from("a%2Bb%3Ac:" + secret).toString("base64");
  expect(fixture.seen.at(-1)!.headers.authorization === basic).toBe(true);
  fixture.tokens.access_token = randomUUID();
  const retry = await start();
  expect(retry.result.confirmClientSecret).toBe(false);
  await finish(retry.state);
  expect(row().status).toBe("ok");
  await b.call("mcp.signOut");
  expect(readdirSync(folder).sort()).toEqual(["oauth-binding", "oauth-clientSecret"]);
  fixture.provider.token_endpoint = issuer + "/new";
  expect((await begin()).error?.code).toBe("invalid_params");
  expect(fixture.seen.every(({ path }) => path !== "/team/new")).toBe(true);
  expect(fixture.seen.every(({ path }) => path !== "/team/register")).toBe(true);
  privateValues(
    new Map([
      [secret, "oauth-clientSecret"],
      [basic, ""],
    ]),
    [a.sent, b.sent, logs, a.logs, b.logs],
  );
  await setSecret(randomUUID());
  expect((await start()).result.confirmClientSecret).toBe(true);
  await edit({ clientId, url: resource + "other" });
  expect(readdirSync(folder)).toEqual([]);
  expect(row().transport).toMatchObject({ clientSecretSet: false });
});

test("transport, conflict, row and connection checks precede any request", async () => {
  expect((await a.call("mcp.signOut", { server: "gone" })).error?.code).toBe("not_found");
  await edit({ auth: "none" });
  expect((await begin()).error?.code).toBe("unsupported");
  await edit({ url: "http://127.0.0.1/mcp" });
  expect((await begin()).error?.code).toBe("unsupported");
  await edit({ secretHeaders: ["aUTHorization"] });
  expect((await begin()).error?.code).toBe("invalid_params");
  expect(row().status).toBe("needs-secret");
  await a.call("mcp.update", {
    id: server,
    transport: { kind: "command", command: "notes", args: [], env: {}, secretEnv: [] },
  });
  expect((await begin()).error?.code).toBe("unsupported");
  expect(fixture.calls).toHaveLength(0);
});

test("state is single use and attempts last ten minutes including discovery", async () => {
  const { state } = await start();
  expect((await a.call("mcp.signInFinish", { server, code })).error?.code).toBe("invalid_params");
  expect((await begin()).error?.code).toBe("conflict");
  expect((await finish("x".repeat(43))).error?.code).toBe("authentication_failed");
  expect((await finish(state)).error?.code).toBe("authentication_failed");
  const next = await start();
  clock.advance(600000);
  expect((await finish(next.state)).error?.code).toBe("timed_out");
  expect(tokens()).toHaveLength(0);
  const last = await start();
  clock.advance(599999);
  await finish(last.state);
  expect(row().status).toBe("ok");
  const replacement = await start();
  expect(row().status).toBe("ok");
  await open(grant("one"));
  fixture.tokens.token_type = "wrong";
  expect((await finish(replacement.state)).error?.code).toBe("authentication_failed");
  expect(row().status).toBe("ok");
});

test("four attempts reserve before discovery and a lost peer releases all its reservations", async () => {
  const ids = [server];
  for (let i = 1; i <= 4; i++) ids.push(list.add({ ...definition, name: "server" + i }).id);
  const held: ServerResponse[] = [];
  const handle = fixture.handle;
  fixture.handle = (_, res) => held.push(res);
  ids
    .slice(0, 4)
    .forEach((id, i) => a.request(80 + i, "mcp.signInStart", { server: id, redirect }));
  await wait(() => held.length === 4);
  expect((await b.call("mcp.signInStart", { server, redirect })).error?.code).toBe("conflict");
  expect((await b.call("mcp.signInStart", { server: ids[4], redirect })).error?.code).toBe(
    "limit_reached",
  );
  a.connection.closed();
  await wait(() => held.every((res) => res.destroyed));
  fixture.handle = handle;
  expect((await b.call("mcp.signInStart", { server, redirect })).error?.code).toBeUndefined();
});

test.each(["edit", "remove", "disconnect", "cancel", "stop", "expire", "sign-out"])(
  "an exchange cannot commit after %s",
  async (action) => {
    const { state } = await start();
    let held: ServerResponse | undefined;
    fixture.handle = (_, res) => {
      held = res;
    };
    a.request(80, "mcp.signInFinish", { server, code, state });
    await wait(() => !!held);
    expect((await finish(state)).error?.code).toBe("authentication_failed");
    expect((await begin()).error?.code).toBe("conflict");
    if (action === "edit") await edit({ clientId: "other" });
    if (action === "remove") await b.call("mcp.remove", { id: server });
    if (action === "disconnect") a.connection.closed();
    if (action === "cancel") await a.call("mcp.signInCancel");
    if (action === "expire") clock.advance(600000);
    if (action === "stop") for (const stop of stops.splice(0)) await stop();
    if (action === "sign-out") await b.call("mcp.signOut");
    await wait(() => held!.destroyed);
    held!.end(JSON.stringify(fixture.tokens));
    expect(row()?.status).not.toBe("ok");
    expect((await finish(state, b)).error?.code).toBe(
      action === "remove" ? "not_found" : "authentication_failed",
    );
    expect(!!list.oauth.current(server, transport)).toBe(false);
  },
);

test("two sessions share pre-dispatch refresh, rotate once, and keep the token when omitted", async () => {
  const one = grant("one"),
    two = grant("two");
  await signIn();
  const first = await open(one),
    second = await open(two);
  const old = fixture.tokens.refresh_token;
  const next = randomUUID(),
    access = randomUUID();
  fixture.tokens.refresh_token = next;
  fixture.tokens.access_token = access;
  clock.advance(59999);
  await (await send(one, call(2), first)).text();
  expect(tokens()).toHaveLength(1);
  clock.advance(1);
  const handle = fixture.handle;
  let held: ServerResponse | undefined;
  fixture.handle = (_, res) => {
    held = res;
  };
  const pending = Promise.all([send(one, call(3), first), send(two, call(2), second)]);
  await wait(() => !!held);
  expect(fixture.docs.received).toHaveLength(5);
  handle("/team/token", held!);
  for (const result of await pending) expect(await result.text()).toContain("received");
  expect(tokens()).toHaveLength(2);
  expect(tokens()[1]!.get("refresh_token") === old).toBe(true);
  expect(tokens()[1]!.get("resource")).toBe(resource);
  expect(
    fixture.docs.received.slice(-2).every((r) => r.headers.authorization === "Bearer " + access),
  ).toBe(true);
  fixture.handle = handle;
  delete fixture.tokens.refresh_token;
  for (const id of [4, 5]) {
    clock.advance(60000);
    await (await send(one, call(id), first)).text();
    expect(tokens().at(-1)!.get("refresh_token") === next).toBe(true);
  }
  expect(tokens()).toHaveLength(4);
  expect(row().status).toBe("ok");
});

test("parallel and stale 401s do not replay calls or expire the replacement until it is refused", async () => {
  delete fixture.tokens.expires_in;
  await signIn();
  const one = grant("one"),
    two = grant("two");
  const [left, right] = await Promise.all([open(one), open(two)]);
  const responses: ServerResponse[] = [];
  fixture.docs.handle = (_, res) => responses.push(res);
  const requests = [send(one, call(2), left), send(two, call(2), right), send(one, call(3), left)];
  await wait(() => responses.length === 3);
  const deny = (res: ServerResponse) =>
    res.writeHead(401, { "WWW-Authenticate": "private-challenge" }).end("private-body");
  fixture.tokens.access_token = randomUUID();
  deny(responses[0]!);
  deny(responses[1]!);
  await wait(
    () =>
      tokens().length === 2 &&
      list.oauth.current(server, transport)?.access === fixture.tokens.access_token,
  );
  deny(responses[2]!);
  for (const response of await Promise.all(requests)) {
    const text = await response.text();
    expect(text.includes("Retry") && !text.includes("private")).toBe(true);
  }
  expect(responses).toHaveLength(3);
  fixture.docs.handle = (_, res) => {
    deny(res);
  };
  await (await send(one, call(4), left)).text();
  expect(row().status).toBe("needs-sign-in");
  expect(tokens()).toHaveLength(2);
  expect((await send(two, call(3), right)).status).toBe(404);
  expect(readdirSync(folder)).toEqual([]);
});

test.each(["missing", "failure", "sign-out"])(
  "refresh ends locally on %s and cannot restore a generation",
  async (action) => {
    if (action === "missing") delete fixture.tokens.refresh_token;
    await signIn();
    const tools = grant("one");
    const link = await open(tools);
    clock.advance(60000);
    let held: ServerResponse | undefined;
    fixture.handle = (_, res) => {
      held = res;
    };
    const response = send(tools, call(2), link);
    if (action !== "missing") {
      await wait(() => !!held);
      if (action === "failure") held!.writeHead(400).end(code);
      else {
        await a.call("mcp.signOut");
        await wait(() => held!.destroyed);
        held!.end(JSON.stringify(fixture.tokens));
      }
    }
    expect((await (await response).text()).includes(code)).toBe(false);
    expect(fixture.docs.received).toHaveLength(2);
    expect(row().status).toBe("needs-sign-in");
    expect(readdirSync(folder)).toEqual([]);
    expect(tokens()).toHaveLength(action === "missing" ? 1 : 2);
  },
);

test.each(["old", "new", "client"])(
  "screen split and escaped %s access tokens across a refresh",
  async (kind) => {
    const before = String(fixture.tokens.access_token);
    await signIn();
    const tools = grant("one");
    const link = await open(tools);
    let stream: ServerResponse | undefined;
    fixture.docs.handle = (req, res) => {
      if (req.method !== "GET") return serveDocs(req, res);
      stream = res;
      res.writeHead(200, { "Content-Type": "text/event-stream" }).flushHeaders();
    };
    const read = await send(tools, null, link, "GET");
    const after = randomUUID();
    fixture.tokens.access_token = after;
    clock.advance(60000);
    expect((await (await send(tools, call(2), link)).text()).includes("received")).toBe(true);
    expect(fixture.docs.received.at(-1)?.headers.authorization === "Bearer " + after).toBe(true);
    const value = kind === "old" ? before : after;
    const data = (text: string) =>
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/info", params: { value: text } });
    stream!.write("data: " + data("ordinary") + "\n\n");
    const reader = read.body!.pipeThrough(new TextDecoderStream()).getReader();
    let output = "";
    while (!output.includes("\n\n")) {
      const chunk = await reader.read();
      if (chunk.done) break;
      output += chunk.value;
    }
    expect(output.includes("ordinary")).toBe(true);

    const escaped = Array.from(
      value.slice(8),
      (ch) => "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0"),
    ).join("");
    if (kind === "client") {
      expect((await send(tools, data(value.slice(0, 8)), link)).status).toBe(202);
      expect((await send(tools, data("tail").replace("tail", escaped), link)).status).toBe(400);
    } else {
      stream!.write("data: " + data(value.slice(0, 8)) + "\n\n");
      stream!.end("data: " + data("tail").replace("tail", escaped) + "\n\n");
    }
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      output += chunk.value;
    }
    expect(output.includes(escaped) || output.includes(value.slice(8))).toBe(false);
    expect((await send(tools, call(3), link)).status).toBe(404);
  },
);

test("pruning detects an incomplete generation and a failed database edit keeps the old sign-in", async () => {
  await signIn();
  db.exec(
    "CREATE TRIGGER refuse BEFORE UPDATE ON mcp_servers BEGIN SELECT RAISE(ABORT,'refused'); END",
  );
  expect(() => list.update({ id: server, transport: { ...transport, clientId: "new" } })).toThrow();
  expect(!!list.oauth.current(server, transport)).toBe(true);
  db.exec("DROP TRIGGER refuse");
  const path = join(
    folder,
    readdirSync(folder).find((name) => name.startsWith("oauth-secret-"))!,
  );
  writeFileSync(path, "x".repeat(16385));
  expect(!!list.oauth.current(server, transport)).toBe(false);
  clock.advance(3600000);
  expect(row().status).toBe("needs-sign-in");
  expect(readdirSync(folder)).toEqual([]);
});

test.each([0, 1, 2])("discovery falls back in order through OpenID path %i", async (index) => {
  fixture.challenge = "";
  const root = "/.well-known/oauth-protected-resource";
  const paths = [
    "/.well-known/oauth-authorization-server/team",
    "/.well-known/openid-configuration/team",
    "/team/.well-known/openid-configuration",
  ];
  const expectedResource = index === 2 ? "https://docs.example" : resource;
  fixture.resource.resource = expectedResource;
  if (index === 1) delete fixture.resource.scopes_supported;
  const handle = fixture.handle;
  fixture.handle = (path, res) => {
    if (path === (index === 2 ? root : root + "/mcp/")) return handle("/info", res);
    if (path === paths[index]) return handle(paths[0]!, res);
    if (paths.includes(path)) {
      res.writeHead(404).end();
      return;
    }
    handle(path, res);
  };
  const { state, params } = await start();
  expect(params.get("scope")).toBe(index === 1 ? null : "read write");
  expect(params.get("resource")).toBe(expectedResource);
  expect(fixture.seen.map((req) => req.path)).toEqual([
    "/mcp/",
    root + "/mcp/",
    ...(index === 2 ? [root] : []),
    ...paths.slice(0, index + 1),
    "/team/register",
  ]);
  await finish(state);
  expect(tokens()[0]?.get("resource")).toBe(expectedResource);
  await open(grant("one"));
  expect(fixture.docs.received[0]!.url).toBe("/mcp/");
});

test("untrusted discovery and registration values never make a usable grant", async () => {
  const reject = async (record: Record<string, unknown>, key: string, values: unknown[]) => {
    const old = record[key];
    for (const value of values) {
      record[key] = value;
      const error = (await begin()).error;
      expect(error?.code, key).toBe("unsupported");
      expect(error!.message.length).toBeLessThanOrEqual(200);
      expect(error!.message.includes("https:")).toBe(false);
    }
    record[key] = old;
  };
  await reject(fixture.resource, "resource", [resource.slice(0, -1), issuer, undefined]);
  await reject(fixture.resource, "authorization_servers", [
    [],
    ["http://127.0.0.1/"],
    ["https://127.0.0.1"],
    [issuer + "?x"],
  ]);
  const provider = fixture.provider;
  await reject(provider, "issuer", [issuer + "/", issuer + "?x"]);
  await reject(provider, "code_challenge_methods_supported", [undefined, [], ["plain"]]);
  await reject(provider, "registration_endpoint", [
    undefined,
    "http://127.0.0.1/dcr",
    "https://192.168.1.1/dcr",
  ]);
  await reject(provider, "authorization_endpoint", [
    issuer + "?state=x",
    issuer + "?client_id=other",
    issuer + "?code_verifier=x",
    issuer + "#",
    issuer + "?a&a",
    "https://[::1]/",
    "http://issuer.example/",
    "https://user@issuer.example/",
  ]);
  await reject(provider, "token_endpoint", [
    issuer + "?code=x",
    "http://localhost/token",
    "https://10.0.0.1/",
    "https://169.254.1.1",
    "https://[2001:db8::1]/",
  ]);
  await reject(provider, "token_endpoint_auth_methods_supported", [["private_key_jwt"], ["none"]]);
  await reject(fixture.registration, "redirect_uris", [[], [redirect, redirect], [redirect + "/"]]);
  await reject(fixture.registration, "client_id", [
    "",
    "🐋".repeat(257),
    fixture.registration.client_secret,
  ]);
  await reject(fixture.registration, "token_endpoint_auth_method", ["none", "private_key_jwt"]);
  for (const challenge of [
    'Bearer resource_metadata="http://localhost"',
    'Bearer scope="a", Scope="a"',
    'Bearer scope="x", Bearer scope="y"',
    'Bearer scope="x',
    'Bearer resource_metadata="https://127.0.0.1"',
  ]) {
    fixture.challenge = challenge;
    expect((await begin()).error?.code).toBe("unsupported");
  }
  expect(tokens()).toHaveLength(0);
});

test("scope, response bytes, invalid text, duplicate keys, compression and redirects", async () => {
  const scope = "s".repeat(2048);
  fixture.challenge = 'Bearer resource_metadata="https://docs.example/info", scope="' + scope + '"';
  expect((await start()).params.get("scope")?.length).toBe(2048);
  await a.call("mcp.signInCancel");
  fixture.challenge = fixture.challenge.replace(scope, scope + "s");
  expect((await begin()).error?.code).toBe("unsupported");
  fixture.challenge = fixture.challenge.replace(scope + "s", "read");
  const handle = fixture.handle;
  const send = (text: string | Buffer, status = 200, headers: Record<string, string> = {}) => {
    fixture.handle = (path, res) => {
      if (path !== "/info") return handle(path, res);
      res.writeHead(status, headers);
      res.end(text);
    };
  };
  const full = JSON.stringify(fixture.resource).padEnd(65536);
  send(full);
  await start();
  await a.call("mcp.signInCancel");
  for (const invalid of [
    full + " ",
    Buffer.from([255]),
    "not JSON",
    full.replace("{", '{"resour\\u0063e":"bad",'),
    full.replace("{", '{"bad":"\\u0000",'),
  ]) {
    send(invalid);
    expect((await begin()).error?.code).toBe("unsupported");
  }
  send(full, 200, { "Content-Encoding": "gzip" });
  expect((await begin()).error?.code).toBe("unsupported");
  send(full, 302, { location: issuer });
  expect((await begin()).error?.code).toBe("unsupported");
  send(full, 200, { "X-Large": "x".repeat(16384) });
  expect((await begin()).error?.code).toBe("unsupported");
});

test("token validation checks the bearer grammar, byte limits and expiry arithmetic", async () => {
  const original = { ...fixture.tokens };
  for (const change of [
    { access_token: "abc" },
    { access_token: "a b c" },
    { access_token: "aaaa\n" },
    { access_token: "x".repeat(16385) },
    { refresh_token: "x".repeat(16385) },
    { token_type: "MAC" },
    ...[0, -1, 1.5, "60", null, Math.floor((Number.MAX_SAFE_INTEGER - clock.now()) / 1000) + 1].map(
      (expires_in) => ({ expires_in }),
    ),
  ]) {
    fixture.tokens = { ...original, ...change };
    const { state } = await start();
    expect((await finish(state)).error?.code).toBe("authentication_failed");
    expect(row().status).toBe("needs-sign-in");
  }
  fixture.tokens = {
    ...original,
    access_token: "1234",
    refresh_token: "x".repeat(16384),
    expires_in: Math.floor((Number.MAX_SAFE_INTEGER - clock.now()) / 1000),
  };
  await signIn();
  fixture.tokens = { ...original, access_token: "x".repeat(16384), expires_in: 1 };
  await signIn();
  expect(row().status).toBe("ok");
});

test("lookup, body, chain deadlines and the outgoing budget all release on failure", async () => {
  const releases = Array.from({ length: 256 }, () => list.oauth.http.slots.reserve()!);
  expect((await begin()).error?.code).toBe("limit_reached");
  for (const release of releases) release();
  let calls = 0;
  resolve = async () => {
    calls++;
    return new Promise(() => {});
  };
  const pending = begin();
  await wait(() => calls === 1);
  clock.advance(15000);
  expect((await pending).error?.code).toBe("timed_out");
  resolve = async () => [publicAddress];
  const handle = fixture.handle;
  let held: ServerResponse | undefined;
  fixture.handle = (path, res) => {
    if (path === "/info") {
      held = res;
      res.write(" ");
    } else handle(path, res);
  };
  const body = begin();
  await wait(() => !!held);
  clock.advance(15000);
  expect((await body).error?.code).toBe("timed_out");
  fixture.handle = handle;
  resolve = async () => {
    clock.advance(14999);
    return [publicAddress];
  };
  fixture.challenge = "";
  expect((await begin()).error?.code).toBe("unsupported");
  fixture.challenge = 'Bearer resource_metadata="https://docs.example/info"';
  fixture.handle = (path, res) => {
    if (path.startsWith("/.well-known/")) {
      res.writeHead(404).end();
    } else if (path === "/team/.well-known/openid-configuration")
      handle("/.well-known/oauth-authorization-server/team", res);
    else handle(path, res);
  };
  expect((await begin()).error?.code).toBe("timed_out");
  resolve = async () => [publicAddress];
  fixture.handle = handle;
  await start();
});

test("every dispatch rechecks all answers including the token endpoint and resource", async () => {
  const { state } = await start();
  resolve = async () => [publicAddress, { address: "127.0.0.1", family: 4 }];
  expect((await finish(state)).error?.code).toBe("authentication_failed");
  expect(tokens()).toHaveLength(0);
  resolve = async () => [publicAddress];
  await signIn();
  resolve = async () => [{ address: "192.168.1.1", family: 4 }];
  await (await send(grant("one"))).text();
  expect(fixture.docs.received).toHaveLength(0);
});

test("the same checked link can retry a 401, then receives a fixed denial for insufficient scope", async () => {
  await signIn();
  const one = grant("one");
  const link = await open(one);
  let status = 401;
  fixture.docs.handle = (req, res) => {
    if (status === 200) return serveDocs(req, res);
    res
      .writeHead(status, {
        "WWW-Authenticate": 'Bearer error="insufficient_scope", scope="private"',
      })
      .end(code);
  };
  expect(await (await send(one, call(2), link)).text()).toContain("Retry");
  status = 200;
  expect(await (await send(one, call(3), link)).text()).toContain("received");
  status = 401;
  expect(await (await send(one, call(4), link)).text()).toContain("Retry");
  status = 403;
  const denied = await send(one, call(5), link);
  expect(denied.headers.has("www-authenticate")).toBe(false);
  const text = await denied.text();
  expect(
    text.includes("Permission denied") && !text.includes("private") && !text.includes(code),
  ).toBe(true);
  expect(tokens()).toHaveLength(3);
  expect(fixture.docs.received).toHaveLength(6);
});

test("a copied definition has no sign-in or secret and an edited transport loses its grant", async () => {
  const clientId = "manual";
  await edit({ clientId });
  await setSecret(randomUUID());
  await signIn();
  const one = grant("one");
  const link = await open(one);
  const result = await a.call("mcp.add", {
    ...row(),
    name: "another",
    transport: { ...row().transport, secretHeaders: [] },
  });
  expect(result.result).toMatchObject({
    server: { status: "needs-sign-in", transport: { clientId, clientSecretSet: false } },
  });
  await edit({ clientId: "other" });
  expect((await send(one, call(2), link)).status).toBe(404);
  expect((await send(one)).status).toBe(404);
  expect(row().status).toBe("needs-sign-in");
  expect(readdirSync(folder)).toEqual([]);
});

test("outgoing OAuth bodies are bounded before dispatch", async () => {
  const http = list.oauth.http;
  const signal = new AbortController().signal;
  const send = (bytes: number) =>
    http.fetch(
      issuer + "/token",
      { signal },
      {
        body: "x".repeat(bytes),
        type: "application/x-www-form-urlencoded",
      },
    );
  await send(65536);
  await expect(send(65537)).rejects.toThrow();
  expect(fixture.seen.map((req) => req.body.length)).toEqual([65536]);
});

test("a grant with no refresh token refuses an expiring sign-in without resolving the resource", async () => {
  delete fixture.tokens.refresh_token;
  await signIn();
  const tools = grant("one");
  clock.advance(60000);
  const lookups = vi.fn(async () => [publicAddress]);
  resolve = lookups;
  const response = await send(tools);
  expect(await response.json()).toMatchObject({
    error: { code: -32000, message: "Sign in to http-docs in Whaleshark." },
  });
  expect(lookups).not.toHaveBeenCalled();
  expect(readdirSync(folder)).toEqual([]);
});

test("a manual credential changed during consent invalidates the return and no secret goes upstream", async () => {
  await edit({ secretHeaders: ["X-Key"] });
  const { state } = await start();
  const secret = randomUUID();
  await b.call("mcp.setSecret", { id: server, kind: "header", name: "X-Key", value: secret });
  expect((await finish(state)).error?.code).toBe("authentication_failed");
  const second = await start();
  writeFileSync(join(folder, "header-X-Key"), randomUUID());
  expect((await finish(second.state)).error?.code).toBe("authentication_failed");
  expect(tokens()).toHaveLength(0);
  expect(JSON.stringify(fixture.seen).includes(secret)).toBe(false);
});

test("a dynamic public client can register without a secret, and an elapsed lookup cannot dispatch", async () => {
  fixture.registration.token_endpoint_auth_method = "none";
  delete fixture.registration.client_secret;
  await signIn();
  expect(tokens()[0]!.has("client_secret")).toBe(false);
  expect(tokens()[0]!.get("client_id")).toBe("registered");
  const count = fixture.calls.length;
  resolve = async () => {
    clock.jump(15000);
    return [publicAddress];
  };
  expect((await begin()).error?.code).toBe("timed_out");
  expect(fixture.calls.length).toBe(count);
  expect(row().status).toBe("ok");
});

test("renaming while the issuer rotates a token keeps both grants on the same refresh", async () => {
  await signIn();
  const one = grant("one"),
    two = grant("two");
  const first = await open(one);
  const before = fixture.tokens.refresh_token;
  const after = randomUUID();
  fixture.tokens.refresh_token = after;
  fixture.tokens.access_token = randomUUID();
  clock.advance(60000);
  const handle = fixture.handle;
  let held: ServerResponse | undefined;
  fixture.handle = (_, res) => {
    if (held) res.writeHead(400).end();
    else held = res;
  };
  const request = send(one, call(2), first);
  await wait(() => !!held);
  expect((await a.call("mcp.update", { id: server, name: "new-name" })).error).toBeUndefined();
  const joined = vi.spyOn(list.oauth, "before");
  const other = send(two);
  await wait(() => joined.mock.calls.length === 1);
  handle("/team/token", held!);
  const [left, right] = await Promise.all([request, other]);
  const results = await Promise.all([left.text(), right.text()]);
  expect(tokens().length).toBe(2);
  expect(tokens()[1]?.get("refresh_token") === before).toBe(true);
  expect(results[0]!.includes("received") && !!right.headers.get("mcp-session-id")).toBe(true);
  expect(list.oauth.current(server, transport)?.refreshToken === after).toBe(true);
  expect(row().status).toBe("ok");
});

test.each([119999, 120000, 121992])(
  "registration checks the start deadline after lookup at %i ms",
  async (elapsed) => {
    const handle = fixture.handle;
    fixture.handle = (path, res) => {
      if (path.startsWith("/.well-known/")) {
        res.writeHead(404).end();
        return;
      }
      if (path === "/team/.well-known/openid-configuration")
        return handle("/.well-known/oauth-authorization-server/team", res);
      handle(path, res);
    };
    const started = clock.now();
    let lookups = 0;
    resolve = async () => {
      lookups++;
      clock.jump(lookups === 9 ? elapsed - 8 * 14999 : 14999);
      return [publicAddress];
    };
    const reply = await begin();
    expect(clock.now() - started).toBe(elapsed);
    expect(reply.error?.code).toBe(elapsed < 120000 ? undefined : "timed_out");
    expect(fixture.seen.filter((r) => r.path === "/team/register").length).toBe(
      elapsed < 120000 ? 1 : 0,
    );
  },
);

test("a lookup crossing the ten-minute deadline cannot send the code", async () => {
  const { state } = await start();
  clock.advance(599999);
  resolve = async () => {
    clock.jump(1);
    return [publicAddress];
  };
  expect((await finish(state)).error?.code).toBe("timed_out");
  expect(tokens().length).toBe(0);
  expect(row().status).toBe("needs-sign-in");
});

test("an idle non-refreshable sign-in retires exactly once at the skew cutoff", async () => {
  delete fixture.tokens.refresh_token;
  await signIn();
  const tools = grant("one");
  const link = await open(tools);
  const events = () =>
    b.sent.filter((m) => m.type === "event" && m.name === "directory.changed").length;
  const before = events();
  clock.advance(59999);
  expect(row().status).toBe("ok");
  clock.advance(1);
  expect(row().status).toBe("needs-sign-in");
  expect(events()).toBe(before + 1);
  expect(readdirSync(folder)).toEqual([]);
  expect((await send(tools, call(2), link)).status).toBe(404);
  clock.advance(3600000);
  expect(events()).toBe(before + 1);
});

test("startup and hourly pruning retire a non-refreshable token after a clock jump", async () => {
  delete fixture.tokens.refresh_token;
  await signIn();
  clock.jump(120001);
  list.prune();
  expect(row().status).toBe("needs-sign-in");
  expect(readdirSync(folder)).toEqual([]);
  await signIn();
  list.oauth.stop();
  clock.jump(120001);
  const restarted = new McpList({ db, directory: new Directory(), dataDir, uid }, clock);
  const stop = restarted.startPruning(clock, (error) => {
    throw error;
  });
  expect(readdirSync(folder)).toEqual([]);
  stop();
  restarted.oauth.stop();
});

test("a successful replacement retires only old links and cancels their expiry", async () => {
  delete fixture.tokens.refresh_token;
  await signIn();
  const one = grant("one");
  const old = await open(one);
  clock.advance(30000);
  fixture.tokens.token_type = "bEaReR";
  fixture.tokens.access_token = randomUUID();
  await signIn();
  expect((await send(one, call(2), old)).status).toBe(404);
  const next = await open(one);
  clock.advance(30000);
  expect(row().status).toBe("ok");
  expect((await (await send(one, call(2), next)).text()).includes("received")).toBe(true);
  clock.advance(30000);
  expect(row().status).toBe("needs-sign-in");
});

test.each(["before dispatch", "on 401"])(
  "a full outgoing budget %s keeps both grants and the current generation",
  async (when) => {
    await signIn();
    const one = grant("one"),
      two = grant("two");
    const left = await open(one),
      right = await open(two);
    const before = readdirSync(folder);
    if (when === "before dispatch") clock.advance(60000);
    else
      fixture.docs.handle = (_, res) => {
        res.writeHead(401).end();
      };
    const releases = Array.from({ length: 255 }, () => list.oauth.http.slots.reserve()!);
    const output = await (await send(one, call(2), left)).text();
    for (const release of releases) release();
    expect(tokens().length).toBe(1);
    expect(row().status).toBe("ok");
    expect(readdirSync(folder)).toEqual(before);
    expect(output.includes("Too many outgoing MCP requests")).toBe(true);
    fixture.docs.handle = serveDocs;
    if (when === "on 401") clock.advance(60000);
    for (const [tools, link] of [
      [one, left],
      [two, right],
    ] as const)
      expect((await (await send(tools, call(3), link)).text()).includes("received")).toBe(true);
    expect(tokens().length).toBe(2);
  },
);

test("expiry history is scoped to the saved OAuth client and the initiating peer", async () => {
  const first = await start();
  clock.advance(600000);
  expect((await finish(first.state, b)).error?.code).toBe("authentication_failed");
  expect((await finish(first.state)).error?.code).toBe("timed_out");
  const second = await start();
  clock.advance(600000);
  await edit({ clientId: "new-client" });
  expect((await finish(second.state)).error?.code).toBe("authentication_failed");
});

test("a full budget refuses an event stream without ending its link", async () => {
  await signIn();
  const tools = grant("one");
  const link = await open(tools);
  clock.advance(60000);
  const releases = Array.from({ length: 255 }, () => list.oauth.http.slots.reserve()!);
  const stream = await send(tools, null, link, "GET");
  for (const release of releases) release();
  expect(stream.status).toBe(503);
  expect(tokens().length).toBe(1);
  expect((await (await send(tools, call(2), link)).text()).includes("received")).toBe(true);
  expect(tokens().length).toBe(2);
});

test("expired operations do not start a lookup or compete for outgoing slots", async () => {
  const lookup = vi.fn(async () => [publicAddress]);
  resolve = lookup;
  const operation = { signal: new AbortController().signal, deadline: clock.now() };
  await expect(list.oauth.http.validate(issuer, operation)).rejects.toMatchObject({
    code: "timed_out",
  });
  expect(lookup).not.toHaveBeenCalled();
  const releases = Array.from({ length: 256 }, () => list.oauth.http.slots.reserve()!);
  await expect(list.oauth.http.fetch(issuer, operation)).rejects.toMatchObject({
    code: "timed_out",
  });
  for (const release of releases) release();
});

test("long-lived tokens without refresh rearm at the Node timer limit", async () => {
  delete fixture.tokens.refresh_token;
  fixture.tokens.expires_in = 2147544;
  await signIn();
  list.oauth.stop();
  const restartedClock = new TestClock();
  const timer = vi.spyOn(restartedClock, "setTimeout");
  const restarted = new McpList({ db, directory: new Directory(), dataDir, uid }, restartedClock);
  restarted.prune();
  expect(timer.mock.calls.at(-1)?.[1]).toBe(2_147_483_647);
  restartedClock.advance(2_147_483_999);
  expect(!!restarted.oauth.available(server, transport)).toBe(true);
  restartedClock.advance(1);
  expect(!!restarted.oauth.current(server, transport)).toBe(false);
  restarted.oauth.stop();
  expect(readdirSync(folder)).toEqual([]);
});

test("a rotating refresh uses the current header definition when it publishes", async () => {
  await signIn();
  const one = grant("one");
  const link = await open(one);
  const next = randomUUID();
  fixture.tokens.refresh_token = next;
  const handle = fixture.handle;
  let held: ServerResponse | undefined;
  fixture.handle = (_, res) => {
    if (!held) held = res;
    else res.writeHead(400).end();
  };
  clock.advance(60000);
  const pending = send(one, call(2), link);
  await wait(() => !!held);
  expect((await edit({ secretHeaders: ["X-Key"] })).error).toBeUndefined();
  const value = randomUUID();
  const updated = await b.call("mcp.setSecret", {
    id: server,
    kind: "header",
    name: "X-Key",
    value,
  });
  expect(updated.error).toBeUndefined();
  await (await pending).text();
  handle("/team/token", held!);
  await open(grant("two"));
  expect(tokens().length).toBe(2);
  expect(list.oauth.current(server, transport)?.refreshToken === next).toBe(true);
  expect(fixture.docs.received.at(-1)?.headers["x-key"] === value).toBe(true);
  expect(row().status).toBe("ok");
});

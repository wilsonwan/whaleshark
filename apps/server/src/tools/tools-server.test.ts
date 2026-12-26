import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { request } from "node:http";
import { connect as connectTcp, type Socket } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { methods, errorCode, type KnownItem, type VisualCheckResult } from "@whaleshark/protocol";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vite-plus/test";
import { terminalsSocketName } from "../terminals/host-protocol.ts";
import { startHost, until } from "../terminals/test-terminals.ts";
import { commitAll, initRepository, testGitEnvironment, write } from "../git-test-support.ts";
import { holdReason, sinkVariable, toolsMessageText } from "../fake-tool-scripts.ts";
import {
  addProject,
  agentPids,
  connect,
  dataDir,
  entityData,
  home,
  folder,
  isRunning,
  known,
  root,
  waitForTimeline,
  start,
  startSession,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForAgentItem,
  waitForOpenRequests,
  waitForState,
  waitUntilGone,
  withoutTextChanges,
} from "../test-session-server.ts";
import {
  startTestServer,
  withTimeout,
  type ProtocolClient,
  type ServerProcess,
} from "../test-support.ts";
import { agentClosedText, stoppingText } from "./calls.ts";
import { unauthorizedBody } from "./endpoint.ts";
import { holdEndedText, shownText } from "./first-tools.ts";
import { badToolName, lookupResult, waitingText } from "./test-catalogue.ts";
import { FakeSink } from "./test-sink.ts";

vi.setConfig({ testTimeout: 60_000 });

let sink: FakeSink;
const mcpClients: Client[] = [];

const coreNames = [
  "find_tools",
  "show_message",
  "keep_working",
  "show_page",
  "check_page",
  "show_proof",
];

async function startWithSink(): Promise<{ server: ServerProcess; url: string; port: number }> {
  const server = await start("sessions", { [sinkVariable]: sink.path });
  const match = /^Serving tools to agents at (http:\/\/127\.0\.0\.1:(\d+)\/mcp)$/m.exec(
    server.stderr(),
  );
  if (match?.[1] === undefined || match[2] === undefined) {
    throw new Error("The server did not say where it serves tools");
  }
  return { server, url: match[1], port: Number(match[2]) };
}

async function sendAndWaitForReply(
  client: ProtocolClient,
  session: string,
  text: string,
): Promise<string> {
  const before = agentTexts(await timeline(client, session)).length;
  await client.client.call("sessions.send", { session, text });
  return waitForTimeline(
    session,
    async () => {
      const texts = agentTexts(await timeline(client, session));
      return texts.length > before ? texts.at(-1) : undefined;
    },
    30000,
    () => `No agent message came for ${text}`,
  );
}

function agentTexts(items: readonly unknown[]): string[] {
  return known(items as KnownItem[]).flatMap((item) => (item.kind === "agent" ? [item.text] : []));
}

function notices(items: readonly unknown[]): string[] {
  return known(items as KnownItem[]).flatMap((item) => (item.kind === "notice" ? [item.text] : []));
}

async function waitForNotices(
  client: ProtocolClient,
  session: string,
  text: string,
  count: number,
): Promise<void> {
  await waitForTimeline(
    session,
    async () =>
      notices(await timeline(client, session)).filter((each) => each === text).length >= count
        ? true
        : undefined,
    20000,
    () => `Fewer than ${count} notices came`,
  );
}

async function sendWhenFree(client: ProtocolClient, session: string, text: string): Promise<void> {
  await waitForTimeline(
    session,
    async () =>
      client.client.call("sessions.send", { session, text }).then(
        () => true,
        (error: unknown) => {
          const code = (error as { failure?: { code?: string } }).failure?.code;
          if (code !== errorCode.sessionBusy) throw error;
          return undefined;
        },
      ),
    30000,
    () => "The turn did not end",
  );
}

async function startWithToolsMessage(client: ProtocolClient, project?: string) {
  const session = await startSession(client, "fake", project);
  expect(await turn(client, session, "tools-message")).toBe("done");
  const received = sink.toolsMessages().at(-1);
  if (received === undefined) throw new Error("The fake received no tools");
  return { session, ...received };
}

interface Answer {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function send(
  port: number,
  options: {
    method?: string;
    path?: string;
    headers?: Record<string, string>;
    body?: string | Buffer;
  },
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        method: options.method ?? "POST",
        path: options.path ?? "/mcp",
        headers: { host: `127.0.0.1:${port}`, ...options.headers },
        agent: false,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on("error", reject);
    req.end(options.body);
  });
}

const initialize = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "whaleshark-test", version: "1.0.0" },
  },
});

const json = (token: string) => ({
  authorization: `Bearer ${token}`,
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
});

async function mcpClient(
  url: string,
  token: string,
): Promise<{ client: Client; sessionId: string }> {
  const client = new Client({ name: "whaleshark-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  mcpClients.push(client);
  return { client, sessionId: transport.sessionId ?? "" };
}

function closed(socket: Socket): Promise<string> {
  return new Promise((resolve) => {
    let received = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => (received += chunk));
    socket.on("error", () => {});
    socket.on("close", () => resolve(received));
  });
}

function opened(host: string, port: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connectTcp({ host, port });
    socket.once("connect", () => resolve(socket));
    socket.once("error", reject);
  });
}

function sessionChanges(client: ProtocolClient, session: string, from = 0) {
  return withoutTextChanges(client, from).flatMap((event) =>
    event.name === "directory.changed"
      ? event.data.entities.flatMap((entity) =>
          entity.kind === "session" && entity.id === session ? [entity.data] : [],
        )
      : [],
  );
}

async function holdThrough(url: string, token: string): Promise<string> {
  const { client } = await mcpClient(url, token);
  const result = await client.callTool({
    name: "keep_working",
    arguments: { reason: holdReason, minutes: 1 },
  });
  return (result.content as { text: string }[])[0]?.text ?? "";
}

async function rawSession(port: number, token: string): Promise<string> {
  const answer = await send(port, { headers: json(token), body: initialize });
  const id = answer.headers["mcp-session-id"];
  if (answer.status !== 200 || typeof id !== "string") throw new Error("No MCP session was made");
  const initialised = await send(port, {
    headers: { ...json(token), "mcp-session-id": id },
    body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
  });
  expect(initialised.status).toBe(202);
  return id;
}

const listRequest = JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" });

afterEach(async () => {
  for (const client of mcpClients.splice(0)) await client.close().catch(() => {});
});

describe("on one server", () => {
  useSessionServers("all");

  let server: ServerProcess;
  let url: string;
  let port: number;
  let project: string;

  beforeAll(async () => {
    sink = await FakeSink.open(join(root, "sink.sock"));
    ({ server, url, port } = await startWithSink());
    project = await addProject(await connect());
  });
  beforeEach(() => {
    sink.messages.length = 0;
  });
  afterAll(() => sink.close());

  describe("the listener", () => {
    test("listens on 127.0.0.1 only: the machine's other addresses refuse the same port", async () => {
      const others = [
        "127.0.0.2",
        "::1",
        ...Object.entries(networkInterfaces()).flatMap(([name, addresses]) =>
          (addresses ?? []).map((each) =>
            each.family === "IPv6" && each.scopeid !== 0 && each.scopeid !== undefined
              ? `${each.address}%${name}`
              : each.address,
          ),
        ),
      ].filter((address) => address !== "127.0.0.1");
      for (const address of new Set(others)) {
        await expect(opened(address, port), address).rejects.toMatchObject({
          code: "ECONNREFUSED",
        });
      }
      const socket = await opened("127.0.0.1", port);
      socket.destroy();
    });
  });

  describe("the checks", () => {
    test("only the app can ask to put a folder on GitHub", async () => {
      const client = await connect();
      const { token, session } = await startWithToolsMessage(client, project);
      const { client: mcp, sessionId } = await mcpClient(url, token);
      const method = "git.putOnGitHub";
      const params = methods[method].params.parse({
        target: { session },
        owner: "sam",
        name: "garden",
        private: true,
      });
      await expect(mcp.callTool({ name: method, arguments: params })).rejects.toThrow(
        "Unknown tool",
      );
      const direct = await send(port, {
        headers: { ...json(token), "mcp-session-id": sessionId },
        body: JSON.stringify({ jsonrpc: "2.0", id: 7, method, params }),
      });
      expect(direct.body).toContain('"code":-32601');
    });
    test("an agent finds no tool for guest links, and none of its calls makes one", async () => {
      const client = await connect();
      const { token, session } = await startWithToolsMessage(client, project);
      const { client: mcp, sessionId } = await mcpClient(url, token);
      const { tools } = await mcp.listTools();
      const found = await mcp.callTool({
        name: "find_tools",
        arguments: { query: "guest link share" },
      });
      expect(JSON.stringify([tools, found])).not.toMatch(/guest/i);
      const params = { session, name: "Kim", scope: "all" };
      for (const name of [
        "guests.make",
        "guests_make",
        "guests.switch",
        "make_guest_link",
        "guests.lend",
        "guests_lend",
        "guests.takeBack",
      ])
        await expect(mcp.callTool({ name, arguments: params })).rejects.toThrow("Unknown tool");
      const direct = await send(port, {
        headers: { ...json(token), "mcp-session-id": sessionId },
        body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "guests.make", params }),
      });
      expect(direct.body).toContain('"code":-32601');
      const lent = await send(port, {
        headers: { ...json(token), "mcp-session-id": sessionId },
        body: JSON.stringify({ jsonrpc: "2.0", id: 8, method: "guests.lend", params }),
      });
      expect(lent.body).toContain('"code":-32601');
      const written = await mcp.callTool({
        name: "settings_read",
        arguments: { names: ["guests"] },
      });
      expect(written.isError).toBe(true);
      expect(await client.client.call("guests.subscribe", {})).toMatchObject({
        on: false,
        links: [],
      });
    });

    test("a settings call with a prototype key fails as a whole over HTTP", async () => {
      const client = await connect();
      const { token } = await startWithToolsMessage(client, project);
      const id = await rawSession(port, token);
      const response = await send(port, {
        headers: { ...json(token), "mcp-session-id": id },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 101,
          method: "tools/call",
          params: {
            name: "settings_read",
            arguments: { names: ["branchPrefix"], ["__proto__"]: {} },
          },
        }),
      });
      expect(response.body).toContain("invalid_input:");
      expect(response.body).not.toContain("branchPrefix");
    });

    test("invalid UTF-8 inside inline HTML is a parse error before dispatch", async () => {
      const client = await connect();
      const { token, session } = await startWithToolsMessage(client, project);
      const { sessionId } = await mcpClient(url, token);
      const headers = { ...json(token), "mcp-session-id": sessionId };
      const body = Buffer.from(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 100,
          method: "tools/call",
          params: { name: "show_page", arguments: { title: "Report", html: "xyz" } },
        }),
      );
      const bad = Buffer.from(body);
      bad[bad.indexOf("xyz") + 1] = 0xff;
      const refused = await send(port, { headers, body: bad });
      expect(refused.status).toBe(400);
      expect(JSON.parse(refused.body)).toMatchObject({ error: { code: -32700 } });
      expect(await client.client.call("pages.list", { session })).toEqual({ pages: [] });
      expect((await send(port, { headers, body })).status).toBe(200);
      expect((await client.client.call("pages.list", { session })).pages).toHaveLength(1);
    });

    test("a body over 256 KiB gets 413 once 256 KiB was read, and its connection closes", async () => {
      const client = await connect();
      const { token } = await startWithToolsMessage(client, project);
      const socket = await opened("127.0.0.1", port);
      const answer = closed(socket);
      socket.write(
        [
          "POST /mcp HTTP/1.1",
          `Host: 127.0.0.1:${port}`,
          `Authorization: Bearer ${token}`,
          "Content-Type: application/json",
          "Transfer-Encoding: chunked",
          "",
          "",
        ].join("\r\n"),
      );
      const piece = Buffer.alloc(300 * 1024, "a");
      socket.write(`${piece.length.toString(16)}\r\n`);
      socket.write(piece);
      expect(await withTimeout(answer, 20_000, "the connection to close")).toMatch(
        /^HTTP\/1\.1 413 /,
      );
    });
  });

  describe("check_page", () => {
    test("a connected app draws the page, and the agent gets text and an image", async () => {
      const drawn: VisualCheckResult = {
        state: "drawn",
        scheme: "light",
        errors: [],
        moreErrors: 0,
        height: 90,
        contentWidth: 360,
        picture: "/9j/" + "A".repeat(100_000),
      };
      const visualCheck = vi.fn(async () => drawn);
      const client = await connect();
      const session = await startSession(client, "fake", project);
      expect(await turn(client, session, "tools-message")).toBe("done");
      const { client: mcp } = await mcpClient(url, sink.toolsMessages().at(-1)!.token);
      await mcp.callTool({ name: "show_page", arguments: { title: "Plan", html: "ok" } });
      const { pages } = await client.client.call("pages.list", { session });
      const check = () => mcp.callTool({ name: "check_page", arguments: { page: pages[0]!.id } });
      expect((await check()).content).toEqual([
        { type: "text", text: expect.stringContaining("No connected app can draw") },
      ]);
      await connect(visualCheck);
      expect((await check()).content).toEqual([
        { type: "text", text: expect.stringContaining('"height":90') },
        { type: "image", data: drawn.picture, mimeType: "image/jpeg" },
      ]);
      expect(visualCheck).toHaveBeenCalledOnce();
    });
  });

  describe("show_page", () => {
    test.each([
      {
        value: "cret",
        title: "x".repeat(112) + "cretcret",
        expected: "x".repeat(112) + "[secret]",
      },
    ])(
      "a title with $value stays scrubbed and identical on every surface",
      async ({ value, title, expected }) => {
        const client = await connect();
        const session = await startSession(client, "fake", project);
        await client.client.call("sessions.send", { session, text: "tools-secret" });
        const [request] = await waitForOpenRequests(client, session);
        await client.client.call("sessions.answer", {
          session,
          request: request!.request,
          answer: { kind: "secret", value },
        });
        await waitForState(client, session, "done");
        const { client: mcp } = await mcpClient(url, sink.toolsMessages().at(-1)!.token);
        const result = await mcp.callTool({ name: "show_page", arguments: { title, html: "ok" } });
        const { pages } = await client.client.call("pages.list", { session });
        const page = pages[0]!.id;
        const db = new DatabaseSync(join(dataDir, "server.db"), { readOnly: true });
        try {
          expect
            .soft(db.prepare("SELECT title FROM pages WHERE id = ?").get(page)?.title)
            .toBe(expected);
        } finally {
          db.close();
        }
        expect.soft(result.content).toEqual([
          {
            type: "text",
            text: JSON.stringify({ page, title: expected, size: 2, replaced: false, version: 1 }),
          },
        ]);
        expect.soft(pages[0]!.title).toBe(expected);
        expect
          .soft((await client.client.call("pages.read", { session, page })).page.title)
          .toBe(expected);
        expect(await timeline(client, session)).toContainEqual(
          expect.objectContaining({ kind: "page", page, title: expected }),
        );
      },
    );
  });

  describe("the scripts", () => {
    test("tools-message lists the core and adds the message as a notice", async () => {
      const client = await connect();
      const { session } = await startWithToolsMessage(client, project);
      const items = known(await timeline(client, session));
      expect(items.map((item) => item.kind)).toEqual(["user", "notice", "agent"]);
      expect(notices(items)).toEqual([toolsMessageText]);
      expect(agentTexts(items)).toEqual([
        `Listed ${coreNames.join(", ")}. show_message gave result: ${shownText}`,
      ]);
    });

    test("tools-find loads a matching tool with a list change, and it can be called", async () => {
      const client = await connect();
      const session = await startSession(client, "fake", project);
      const [found, listed, called] = (
        await sendAndWaitForReply(client, session, "tools-find")
      ).split(/\n(?=Listed |test_lookup gave )/);
      const matches = [...(found ?? "").matchAll(/^(?:find_tools gave result: )?(\w+): /gm)].map(
        (match) => match[1],
      );
      expect(matches[0]).toBe("test_lookup");
      expect(listed).toBe(`Listed ${[...new Set([...coreNames, ...matches])].join(", ")}.`);
      expect(called).toBe(`test_lookup gave result: ${lookupResult}`);
    });
  });

  describe("the hold", () => {
    test("tools-hold holds the session; a turn sent during it ends with the session still working; tools-release ends it", async () => {
      const client = await connect();
      const session = await startSession(client, "fake", project);
      const from = client.events.length;
      expect(await sendAndWaitForReply(client, session, "tools-hold")).toMatch(
        /^keep_working gave result: The session is held working until \d\d:\d\d, local time\.$/,
      );
      const held = await entityData(client, "session", session);
      expect(held).toMatchObject({ state: "working", hold: { reason: holdReason } });
      expect(held.hold?.until).toBeGreaterThan(Date.now());
      expect(held.hold?.until).toBeLessThanOrEqual(Date.now() + 60_000);
      await sendWhenFree(client, session, "tools-find-none");
      await sendWhenFree(client, session, "tools-release");
      await waitForState(client, session, "done", from);
      expect(await entityData(client, "session", session)).toMatchObject({
        state: "done",
        hold: null,
      });
      expect(agentTexts(await timeline(client, session)).at(-1)).toBe(
        `keep_working gave result: ${holdEndedText}`,
      );
      const changes = sessionChanges(client, session, from);
      const released = changes.findIndex((data, index) => index > 0 && data.hold === null);
      const whileHeld = changes.slice(0, released).filter((data) => data.hold !== null);
      expect(whileHeld.length).toBeGreaterThanOrEqual(3);
      expect(new Set(whileHeld.map((data) => data.state))).toEqual(new Set(["working"]));
    });

    test("a stop of a held session with no turn ends its agent's process and leaves it stopped, with no item", async () => {
      const client = await connect();
      const { session, token, url } = await startWithToolsMessage(client, project);
      const [pid] = agentPids(server, session);
      expect(await holdThrough(url, token)).toMatch(/^The session is held working until /);
      expect(await entityData(client, "session", session)).toMatchObject({ state: "working" });
      const before = (await timeline(client, session)).length;
      await client.client.call("sessions.stop", { session });
      await waitUntilGone(pid as number);
      expect(await entityData(client, "session", session)).toMatchObject({
        state: "stopped",
        hold: null,
      });
      expect(await timeline(client, session)).toHaveLength(before);
    });
  });

  describe("revoking", () => {
    test("a stop that closes the agent ends the waiting call with its tool error, and the token gets 401 after", async () => {
      const client = await connect();
      const session = await startSession(client, "fake", project);
      expect(await turn(client, session, "tools-wait")).toBe("done");
      await waitForNotices(client, session, waitingText, 1);
      const { token, url } = sink.toolsMessages().at(-1) as { token: string; url: string };
      await holdThrough(url, token);
      await client.client.call("sessions.stop", { session });
      const [ended] = await sink.waitFor(
        () => (sink.ended("test_wait").length > 0 ? sink.ended("test_wait") : undefined),
        "the waiting call to end",
      );
      expect(ended?.outcome).toBe(`tool error: ${agentClosedText}`);
      const after = await send(port, { headers: json(token), body: initialize });
      expect(after.status).toBe(401);
      expect(after.body).toBe(unauthorizedBody);
    });
  });

  describe("MCP sessions", () => {
    test("a token keeps at most 4 MCP sessions: a fifth closes the oldest", async () => {
      const client = await connect();
      const { token } = await startWithToolsMessage(client, project);
      const ids: string[] = [];
      for (let index = 0; index < 5; index++) {
        ids.push(await rawSession(port, token));
      }
      const listed = await Promise.all(
        ids.map((id) =>
          send(port, { headers: { ...json(token), "mcp-session-id": id }, body: listRequest }),
        ),
      );
      expect(listed.map((answer) => answer.status)).toEqual([404, 200, 200, 200, 200]);
    });

    test("a DELETE ends the MCP session, and its id then answers 404", async () => {
      const client = await connect();
      const { token } = await startWithToolsMessage(client, project);
      const id = await rawSession(port, token);
      const headers = { ...json(token), "mcp-session-id": id };
      expect((await send(port, { method: "DELETE", headers })).status).toBe(200);
      expect((await send(port, { headers, body: listRequest })).status).toBe(404);
    });
  });

  test("each row of the checks table gives its answer", async () => {
    const client = await connect();
    const own = join(root, "distrusted");
    mkdirSync(own);
    const project = (await client.client.call("projects.add", { path: own })).project.id;
    await client.client.call("projects.setTrust", { project, trust: "trusted" });
    const first = await startWithToolsMessage(client, project);
    const second = await startWithToolsMessage(client, project);
    expect(first.token).not.toBe(second.token);
    const live = json(first.token);

    expect(
      (await send(port, { headers: { ...live, host: `localhost:${port}` }, body: initialize }))
        .status,
    ).toBe(403);
    expect(
      (await send(port, { headers: { ...live, origin: "null" }, body: initialize })).status,
    ).toBe(403);
    expect((await send(port, { path: "/other", headers: live, body: initialize })).status).toBe(
      404,
    );
    const put = await send(port, { method: "PUT", headers: live, body: initialize });
    expect(put.status).toBe(405);
    expect(put.headers.allow).toBe("POST, GET, DELETE");

    const { authorization: _, ...noToken } = live;
    const refusedTokens = [
      await send(port, { headers: noToken, body: initialize }),
      await send(port, { headers: json(first.token.slice(1)), body: initialize }),
      await send(port, { headers: json(`${first.token.slice(1)}A`), body: initialize }),
    ];
    for (const answer of refusedTokens) {
      expect(answer.status).toBe(401);
      expect(answer.body).toBe(unauthorizedBody);
      expect(answer.headers["www-authenticate"]).toBe("Bearer");
    }

    const { sessionId } = await mcpClient(url, second.token);
    const otherSession = await send(port, {
      headers: { ...live, "mcp-session-id": sessionId },
      body: initialize,
    });
    expect(otherSession.status).toBe(404);

    expect(
      (await send(port, { headers: { ...live, "content-type": "text/plain" }, body: initialize }))
        .status,
    ).toBe(415);
    expect((await send(port, { headers: live, body: "{" })).status).toBe(400);
    const initialised = await send(port, { headers: live, body: initialize });
    expect(initialised.status).toBe(200);
    expect(initialised.headers["mcp-session-id"]).toMatch(/^[0-9a-f-]{36}$/);

    await client.client.call("projects.setTrust", { project, trust: "untrusted" });
    for (const pid of [first.pid, second.pid]) await waitUntilGone(pid);
    const ended = await send(port, { headers: live, body: initialize });
    expect(ended.status).toBe(401);
    expect(ended.body).toBe(unauthorizedBody);
  });

  describe("the token", () => {
    test("settings exclude live grants from both the caller and other sessions", async () => {
      const client = await connect();
      const other = await startWithToolsMessage(client, project);
      const session = await startSession(client, "fake", project);
      await client.client.call("sessions.send", { session, text: "tools-secret" });
      await waitForOpenRequests(client, session);
      const own = sink.toolsMessages().at(-1)!.token;
      const { client: writer } = await mcpClient(url, own);
      const { client: reader } = await mcpClient(url, other.token);
      const db = new DatabaseSync(join(dataDir, "server.db"), { readOnly: true });
      try {
        for (const model of [own, "prefix" + other.token + "suffix"]) {
          const price = { agent: null, model, input: 1, output: 2, cacheRead: 0, cacheWrite: 0 };
          const reply = await writer.callTool({
            name: "settings_update",
            arguments: { values: { priceOverrides: [price] } },
          });
          expect(reply).toMatchObject({
            isError: true,
            content: [{ text: expect.stringMatching(/^not_allowed:/) }],
          });
          const saved = db.prepare("SELECT 1 FROM settings WHERE name = 'priceOverrides'").get();
          expect(saved).toBeUndefined();
          const page = await reader.callTool({ name: "settings_read", arguments: {} });
          const shown = JSON.stringify([
            reply,
            page,
            await entityData(client, "settings", "machine"),
            await timeline(client, session),
            server.stdout(),
            server.stderr(),
          ]);
          for (const token of [own, other.token]) expect(shown.includes(token)).toBe(false);
        }
      } finally {
        db.close();
      }
    });

    test("is found in no file, log, process argument or environment after tools-message", async () => {
      const client = await connect();
      const { token, pid } = await startWithToolsMessage(client, project);
      const hash = createHash("sha256").update(token).digest();
      const needles = [
        Buffer.from(token),
        Buffer.from(hash.toString("hex")),
        Buffer.from(hash.toString("base64url")),
        hash,
      ];
      const holds = (bytes: Buffer) => needles.some((needle) => bytes.includes(needle));
      const files = (folder: string): string[] =>
        readdirSync(folder, { recursive: true, encoding: "utf8" })
          .map((name) => join(folder, name))
          .filter((path) => statSync(path, { throwIfNoEntry: false })?.isFile() === true);
      const scanned = [...files(dataDir), ...files(home)];
      expect(scanned.length).toBeGreaterThan(0);
      for (const path of scanned) expect(holds(readFileSync(path)), path).toBe(false);
      expect(holds(Buffer.from(server.stdout() + server.stderr()))).toBe(false);
      expect(isRunning(pid)).toBe(true);
      for (const owner of [pid, server.child.pid as number]) {
        for (const part of ["cmdline", "environ"]) {
          expect(holds(readFileSync(`/proc/${owner}/${part}`)), `${owner} ${part}`).toBe(false);
        }
      }
    });
  });

  test("SIGTERM during a call of the waiting tool: the call gets its error before the server exits", async () => {
    const client = await connect();
    const session = await startSession(client, "fake", project);
    expect(await turn(client, session, "tools-wait")).toBe("done");
    await waitForNotices(client, session, waitingText, 1);
    await stop(server);
    const [ended] = await sink.waitFor(
      () => (sink.ended("test_wait").length > 0 ? sink.ended("test_wait") : undefined),
      "the waiting call to end",
    );
    expect(ended?.outcome).toBe(`tool error: ${stoppingText}`);
  });
});

describe("on a server of its own", () => {
  useSessionServers();

  beforeEach(async () => {
    sink = await FakeSink.open(join(root, "sink.sock"));
  });
  afterEach(() => sink.close());

  describe("session terminals through the tools endpoint", () => {
    async function withHost(run: (host: ReturnType<typeof startHost>) => Promise<void>) {
      mkdirSync(dataDir, { mode: 0o700 });
      const env = {
        HOME: home,
        SHELL: "/bin/sh",
        PATH: "/usr/bin:/bin",
        WHALESHARK_TERMINAL_HOST: "detached",
      };
      const host = startHost(dataDir, env);
      try {
        await until(() => existsSync(join(dataDir, terminalsSocketName)), "the host socket");
        await start("sessions", {
          SHELL: env.SHELL,
          WHALESHARK_TERMINAL_HOST: "detached",
          [sinkVariable]: sink.path,
        });
        await run(host);
      } finally {
        host.kill("SIGCONT");
        host.kill();
        await until(() => host.exitCode !== null || host.signalCode !== null, "host exit");
      }
    }

    test("agent tools cannot replace a saved folder command", async () => {
      await withHost(async () => {
        const client = await connect();
        const project = await addProject(client);
        const command = { name: "Check", line: "echo original" };
        await client.client.call("projects.setChoices", { project, commands: [command] });
        const { session, token, url } = await startWithToolsMessage(client, project);
        const { client: agent } = await mcpClient(url, token);
        const change = { project, commands: [{ ...command, line: "other" }] };
        await expect(
          agent.callTool({ name: "projects.setChoices", arguments: change }),
        ).rejects.toThrow("Unknown tool");
        const reply = await agent.callTool({
          name: "settings_update",
          arguments: { values: { ["folder-commands:" + project]: change.commands } },
        });
        expect(reply.isError).toBe(true);
        expect(await entityData(client, "project", project)).toMatchObject({ commands: [command] });
        const { terminal } = await client.client.call("terminals.create", {
          target: { session },
          cols: 80,
          rows: 24,
          command,
        });
        await expect
          .poll(async () => {
            const result = await client.client.call("terminals.read", {
              target: { session },
              terminal: terminal.id,
            });
            return result.lines;
          })
          .toContain("original");
      });
    });
    test("a subagent uses the parent worktree for its adapter, Git, files and terminal", async () => {
      const env = testGitEnvironment(root);
      initRepository(env, folder);
      write(folder, "tracked", "initial");
      commitAll(env, folder);
      await withHost(async () => {
        const client = await connect();
        const project = await addProject(client);
        await client.client.call("projects.setWorktreeSettings", {
          project,
          worktreeByDefault: true,
        });
        const { session: owner } = await client.client.call("sessions.start", {
          project,
          agent: "fake",
          worktree: { base: { kind: "current" }, hint: "own" },
        });
        const { sessionFolder } = await client.client.call("sessions.worktree", {
          session: owner.id,
        });
        write(sessionFolder, "only-here", "ok");
        await client.client.call("sessions.send", { session: owner.id, text: "tools-subagent" });
        await waitForAgentItem(client, owner.id);
        const child = (await client.client.call("directory.subscribe", {})).entities.find(
          (row) => row.kind === "session" && row.data.parent === owner.id,
        )!;
        expect(child).toMatchObject({ data: { worktree: null } });
        const target = { session: child.id };
        expect((await timeline(client, child.id))[1]).toMatchObject({
          text: "Working in " + sessionFolder,
        });
        expect((await client.client.call("git.status", { target })).folder).toBe(sessionFolder);
        expect((await client.client.call("files.list", { target })).entries).toContainEqual(
          expect.objectContaining({ name: "only-here" }),
        );
        const { terminal } = await client.client.call("terminals.create", {
          target,
          cols: 80,
          rows: 24,
        });
        expect(terminal.folder).toBe(sessionFolder);
        await client.client.call("terminals.close", { terminal: terminal.id });
      });
    });
  });

  test("a catalogue entry that breaks a rule stops the server at start with code 1 and a line naming it", async () => {
    const server = startTestServer("bad-catalogue", ["run", "--data-dir", dataDir], {
      env: { HOME: home },
    });
    const { code } = await withTimeout(server.exited, 20_000, "the server to exit");
    expect(code).toBe(1);
    expect(server.stderr()).toContain(`"${badToolName}"`);
    expect(server.stderr()).not.toMatch(/^Listening on /m);
  });
});

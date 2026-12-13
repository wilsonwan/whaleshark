import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { connect as connectTcp, type Socket } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { errorCode, maxNoticeLength, type KnownItem } from "@whaleshark/protocol";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { terminalsLogName, terminalsSocketName } from "../terminals/host-protocol.ts";
import { writeTestShell } from "../terminals/test-shell.ts";
import { startHost, until } from "../terminals/test-terminals.ts";
import { commitAll, initRepository, testGitEnvironment, write } from "../git-test-support.ts";
import { serverApp } from "../app.ts";
import { floodCalls, holdReason, sinkVariable, toolsMessageText } from "../fake-tool-scripts.ts";
import {
  addProject,
  agentPids,
  checkOrder,
  connect,
  dataDir,
  entityData,
  home,
  folder,
  isRunning,
  known,
  root,
  sleep,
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
  withoutTitleChanges,
} from "../test-session-server.ts";
import {
  startTestServer,
  withTimeout,
  type ProtocolClient,
  type ServerProcess,
} from "../test-support.ts";
import {
  agentClosedText,
  stoppingText,
  tooLargeText,
  tooManyRunningText,
  turnStoppedText,
  waitText,
} from "./calls.ts";
import { maxResultBytes } from "./catalogue.ts";
import { maxConnections, serverName, unauthorizedBody } from "./endpoint.ts";
import { maxRunningCalls } from "./tokens.ts";
import { noMatchText } from "./find-tools.ts";
import {
  holdEndedText,
  maxNoticesPerMinute,
  shownText,
  tooManyNoticesText,
} from "./first-tools.ts";
import { badToolName, largeResultBytes, lookupResult, waitingText } from "./test-catalogue.ts";
import { FakeSink } from "./test-sink.ts";

vi.setConfig({ testTimeout: 60_000 });
useSessionServers();

let sink: FakeSink;
const mcpClients: Client[] = [];

beforeEach(async () => {
  sink = await FakeSink.open(join(root, "sink.sock"));
});

afterEach(async () => {
  for (const client of mcpClients.splice(0)) await client.close().catch(() => {});
  await sink.close();
});

const coreNames = ["find_tools", "show_message", "keep_working"];
const testOnlyNames = ["test_lookup", "test_wait", "test_turn_wait", "test_large"];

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

/** Sends a message and waits until the session's newest agent message is a new one. */
async function sendAndWaitForReply(
  client: ProtocolClient,
  session: string,
  text: string,
): Promise<string> {
  const before = agentTexts(await timeline(client, session)).length;
  await client.client.call("sessions.send", { session, text });
  const start = Date.now();
  for (;;) {
    const texts = agentTexts(await timeline(client, session));
    if (texts.length > before) return texts.at(-1) as string;
    if (Date.now() - start > 30_000) throw new Error(`No agent message came for ${text}`);
    await sleep(20);
  }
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
  const start = Date.now();
  while (notices(await timeline(client, session)).filter((each) => each === text).length < count) {
    if (Date.now() - start > 20_000) throw new Error(`Fewer than ${count} notices came`);
    await sleep(20);
  }
}

/** Sends once the session's turn has ended, while a hold may still show it working. */
async function sendWhenFree(client: ProtocolClient, session: string, text: string): Promise<void> {
  const start = Date.now();
  for (;;) {
    const sent = await client.client.call("sessions.send", { session, text }).then(
      () => true,
      (error: unknown) => {
        const code = (error as { failure?: { code?: string } }).failure?.code;
        if (code !== errorCode.sessionBusy) throw error;
        return false;
      },
    );
    if (sent) return;
    if (Date.now() - start > 30_000) throw new Error("The turn did not end");
    await sleep(20);
  }
}

/** A session whose agent ran `tools-message`, and the token and pid its fake received. */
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

/** Resolves when the socket closes, with what it received before. */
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

describe("session terminals through the tools endpoint", () => {
  async function withHost(run: (host: ReturnType<typeof startHost>) => Promise<void>) {
    mkdirSync(dataDir, { mode: 0o700 });
    const env = {
      HOME: home,
      SHELL: writeTestShell(root),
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

  test("each token reaches only its own terminals across two projects", () =>
    withHost(async () => {
      const client = await connect();
      const project = await addProject(client);
      const path = join(root, "another");
      mkdirSync(path);
      const other = (await client.client.call("projects.add", { path })).project.id;
      await client.client.call("projects.setTrust", { project: other, trust: "trusted" });
      const sessions = [];
      for (const target of [project, project, other]) {
        const { session, url, token } = await startWithToolsMessage(client, target);
        const { client: mcp } = await mcpClient(url, token);
        const { terminal } = await client.client.call("terminals.create", {
          target: { session },
          cols: 80,
          rows: 24,
        });
        sessions.push({ mcp, id: terminal.id });
      }
      const shared = await client.client.call("terminals.create", {
        target: { project },
        cols: 80,
        rows: 24,
      });
      for (const { mcp, id } of sessions) {
        const listed = await mcp.callTool({ name: "terminal_list", arguments: {} });
        const [block] = listed.content as { text: string }[];
        expect(JSON.parse(block!.text)).toEqual({ terminals: [expect.objectContaining({ id })] });
        for (const { id: terminal } of [...sessions, shared.terminal]) {
          for (const [name, args] of [
            ["terminal_send", { text: "colors", enter: true }],
            ["terminal_wait", { for: "text", text: "red", after: 0, timeoutMs: 5000 }],
            ["terminal_read", {}],
          ] as const) {
            const result = await mcp.callTool({ name, arguments: { terminal, ...args } });
            if (terminal === id) {
              expect(result.isError).not.toBe(true);
              if (name === "terminal_read") expect(JSON.stringify(result.content)).toContain("red");
            } else {
              expect(result).toMatchObject({
                isError: true,
                content: [{ text: expect.stringMatching(/^not_found:/) }],
              });
            }
          }
        }
      }
    }));

  test("archiving drains an in-flight create and the three behind it", () =>
    withHost(async (host) => {
      const client = await connect();
      const project = await addProject(client);
      const { session, url, token } = await startWithToolsMessage(client, project);
      const { client: mcp } = await mcpClient(url, token);
      host.kill("SIGSTOP");
      const calls = Array.from({ length: 5 }, () =>
        mcp.callTool({ name: "terminal_create", arguments: {} }),
      );
      expect(await Promise.race(calls)).toMatchObject({
        isError: true,
        content: [{ text: tooManyRunningText }],
      });
      const archived = client.client.call("sessions.archive", { session, archived: true });
      const replies = await Promise.all(calls);
      expect(
        replies.filter(
          (reply) => (reply.content as { text: string }[])[0]?.text === agentClosedText,
        ),
      ).toHaveLength(4);
      host.kill("SIGCONT");
      await archived;
      const hostLog = readFileSync(join(dataDir, terminalsLogName), "utf8");
      const started = hostLog.match(/Created terminal /g)?.length ?? 0;
      expect(started).toBeLessThanOrEqual(1);
      expect(hostLog.match(/Closed terminal /g)?.length ?? 0).toBe(started);
      const { terminal } = await client.client.call("terminals.create", {
        target: { project },
        cols: 80,
        rows: 24,
      });
      expect((await client.client.call("terminals.list", {})).terminals.map((t) => t.id)).toEqual([
        terminal.id,
      ]);
    }));
});

describe("the listener", () => {
  test("listens on 127.0.0.1 only: the machine's other addresses refuse the same port", async () => {
    const { port } = await startWithSink();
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
      await expect(opened(address, port), address).rejects.toMatchObject({ code: "ECONNREFUSED" });
    }
    const socket = await opened("127.0.0.1", port);
    socket.destroy();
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

describe("the checks", () => {
  test("each row of the checks table gives its answer", async () => {
    const { port, url } = await startWithSink();
    const client = await connect();
    const project = await addProject(client);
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

  test("a settings call with a prototype key fails as a whole over HTTP", async () => {
    const { port } = await startWithSink();
    const client = await connect();
    const { token } = await startWithToolsMessage(client);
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
    const { port, url } = await startWithSink();
    const client = await connect();
    const { token, session } = await startWithToolsMessage(client);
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

  test("schedule creation shares the 256 KiB request limit", async () => {
    const { port } = await startWithSink();
    const client = await connect();
    const { token } = await startWithToolsMessage(client);
    const id = await rawSession(port, token);
    const headers = { ...json(token), "mcp-session-id": id };
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: 101,
      method: "tools/call",
      params: {
        name: "schedule_create",
        arguments: { name: "Review", prompt: "Review", target: "self", when: { everyMinutes: 15 } },
      },
    }).padEnd(256 * 1024);
    expect((await send(port, { headers, body })).body).toContain("nextDueAt");
    expect((await send(port, { headers, body: body + " " })).status).toBe(413);
  });

  test("a body declared over 256 KiB gets 413 before it is read", async () => {
    const { port } = await startWithSink();
    const client = await connect();
    const { token } = await startWithToolsMessage(client);
    const socket = await opened("127.0.0.1", port);
    const answer = closed(socket);
    socket.write(
      [
        "POST /mcp HTTP/1.1",
        `Host: 127.0.0.1:${port}`,
        `Authorization: Bearer ${token}`,
        "Content-Type: application/json",
        `Content-Length: ${300 * 1024}`,
        "",
        "",
      ].join("\r\n"),
    );
    expect(await withTimeout(answer, 20_000, "the connection to close")).toMatch(
      /^HTTP\/1\.1 413 /,
    );
  });

  test("a body over 256 KiB gets 413 once 256 KiB was read, and its connection closes", async () => {
    const { port } = await startWithSink();
    const client = await connect();
    const { token } = await startWithToolsMessage(client);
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

  test(`${maxConnections + 1} connections at once: the last is closed at once and the others are served`, async () => {
    const { port } = await startWithSink();
    const sockets = await Promise.all(
      Array.from({ length: maxConnections }, () => opened("127.0.0.1", port)),
    );
    const ask = (socket: Socket) =>
      new Promise<string>((resolve) => {
        socket.setEncoding("utf8");
        socket.once("data", resolve);
        socket.write(`GET /other HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`);
      });
    for (const answer of await Promise.all(sockets.map(ask)))
      expect(answer).toMatch(/^HTTP\/1\.1 404 /);
    const extra = await opened("127.0.0.1", port);
    expect(await withTimeout(closed(extra), 5000, "the extra connection to close")).toBe("");
    expect(await ask(sockets[0] as Socket)).toMatch(/^HTTP\/1\.1 404 /);
    for (const socket of sockets) socket.destroy();
  });

  test("a connection that sends half its headers is closed after 10 seconds", async () => {
    const { port } = await startWithSink();
    const socket = await opened("127.0.0.1", port);
    const answer = closed(socket);
    const sent = Date.now();
    socket.write(`POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n`);
    await withTimeout(answer, 30_000, "the connection to close");
    const waited = Date.now() - sent;
    expect(waited).toBeGreaterThanOrEqual(9_000);
    expect(waited).toBeLessThan(20_000);
  });
});

describe("show_page", () => {
  test.each([
    {
      value: "abc…",
      title: "abc…" + "x".repeat(108) + "abcde",
      expected: "[secret]" + "x".repeat(108) + "abcd",
    },
    { value: "cret", title: "x".repeat(112) + "cretcret", expected: "x".repeat(112) + "[secret]" },
  ])(
    "a title with $value stays scrubbed and identical on every surface",
    async ({ value, title, expected }) => {
      const { url } = await startWithSink();
      const client = await connect();
      const session = await startSession(client);
      await client.client.call("sessions.send", { session, text: "tools-secret" });
      const [request] = await waitForOpenRequests(client, session);
      await client.client.call("sessions.answer", {
        session,
        request: request!.request,
        answer: { kind: "secret", value },
      });
      await waitForState(client, session, "done");
      const { client: mcp } = await mcpClient(url, sink.toolsMessages()[0]!.token);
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
          text: JSON.stringify({ page, title: expected, size: 2, replaced: false }),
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

  test("a tab in a file name works for both files.read and show_page", async () => {
    const { url } = await startWithSink();
    const client = await connect();
    const { token, session } = await startWithToolsMessage(client);
    const { client: mcp } = await mcpClient(url, token);
    const path = "sales\tby-month.html";
    const html = "<p>January</p>";
    writeFileSync(join(folder, path), html);
    expect(await client.client.call("files.read", { target: { session }, path })).toMatchObject({
      content: { kind: "text", text: html },
    });
    const shown = await mcp.callTool({ name: "show_page", arguments: { title: "Sales", path } });
    expect(shown.isError).not.toBe(true);
    const { pages } = await client.client.call("pages.list", { session });
    expect(await client.client.call("pages.read", { session, page: pages[0]!.id })).toMatchObject({
      html,
    });
  });
});

describe("the scripts", () => {
  test("tools-message lists the core and adds the message as a notice", async () => {
    await startWithSink();
    const client = await connect();
    const { session } = await startWithToolsMessage(client);
    const items = known(await timeline(client, session));
    expect(items.map((item) => item.kind)).toEqual(["user", "notice", "agent"]);
    expect(notices(items)).toEqual([toolsMessageText]);
    expect(agentTexts(items)).toEqual([
      `Listed ${coreNames.join(", ")}. show_message gave result: ${shownText}`,
    ]);
  });

  test("tools-find loads a matching tool with a list change, and it can be called", async () => {
    await startWithSink();
    const client = await connect();
    const session = await startSession(client);
    const [found, listed, called] = (
      await sendAndWaitForReply(client, session, "tools-find")
    ).split(/\n(?=Listed |test_lookup gave )/);
    const matches = [...(found ?? "").matchAll(/^(?:find_tools gave result: )?(\w+): /gm)].map(
      (match) => match[1],
    );
    expect(matches[0]).toBe("test_lookup");
    expect(listed).toBe(`Listed ${[...coreNames, ...matches].join(", ")}.`);
    expect(called).toBe(`test_lookup gave result: ${lookupResult}`);
  });

  test("tools-find-none: a result that says so, and the list unchanged", async () => {
    await startWithSink();
    const client = await connect();
    const session = await startSession(client);
    const text = await sendAndWaitForReply(client, session, "tools-find-none");
    expect(text).toBe(`find_tools gave result: ${noMatchText}\nListed ${coreNames.join(", ")}.`);
  });

  test("tools-flood: 60 calls pass the call limit, the 61st gets the wait error, and one more passes after the wait", async () => {
    await startWithSink();
    const client = await connect();
    const session = await startSession(client);
    const lines = (await sendAndWaitForReply(client, session, "tools-flood")).split("\n");
    const outcomes = lines.slice(0, floodCalls).map((line) => line.replace(/^\d+: /, ""));
    const shown = `result: ${shownText}`;
    const tooMany = `tool error: ${tooManyNoticesText}`;
    const wait = `tool error: ${waitText(1)}`;
    expect(outcomes.filter((outcome) => outcome === shown)).toHaveLength(maxNoticesPerMinute);
    expect(outcomes.filter((outcome) => outcome === tooMany)).toHaveLength(
      60 - maxNoticesPerMinute,
    );
    expect(outcomes.filter((outcome) => outcome === wait)).toHaveLength(1);
    expect(lines[floodCalls]).toMatch(/^after the wait: result: test_lookup: /);
    expect(notices(await timeline(client, session))).toHaveLength(maxNoticesPerMinute);
  });

  test("tools-bad-input: three tool errors that echo no text, and the session unharmed", async () => {
    await startWithSink();
    const client = await connect();
    const session = await startSession(client);
    const text = await sendAndWaitForReply(client, session, "tools-bad-input");
    const lines = text.split("\n");
    expect(lines).toEqual([
      "tool error: The input does not fit the tool's schema at: text.",
      "tool error: The input does not fit the tool's schema at: text.",
      "failed: MCP error -32602: Unknown tool: no_such_tool",
    ]);
    expect(text).not.toContain("yyyy");
    expect(await turn(client, session, "tools-message")).toBe("done");
  });

  test("tools-stale: the kept token gets 401 after the agent was closed and opened again", async () => {
    await startWithSink();
    const client = await connect();
    const project = await addProject(client);
    const session = await startSession(client, "fake", project);
    expect(await sendAndWaitForReply(client, session, "tools-stale")).toBe("Kept the token.");
    const [pid] = sink.toolsMessages().map((each) => each.pid);
    await client.client.call("projects.setTrust", { project, trust: "untrusted" });
    await waitUntilGone(pid as number);
    expect(await sendAndWaitForReply(client, session, "tools-stale")).toBe(
      "The kept token was refused with 401.",
    );
  });

  test("five calls of the waiting tool at once: the fifth gets the error for too many running", async () => {
    await startWithSink();
    const client = await connect();
    const session = await startSession(client);
    expect(await sendAndWaitForReply(client, session, "tools-wait-five")).toBe(
      `The first to end gave tool error: ${tooManyRunningText}`,
    );
  });

  test("a call that works only during a turn is ended when the turn is stopped, and other calls run on", async () => {
    await startWithSink();
    const client = await connect();
    const session = await startSession(client);
    await client.client.call("sessions.send", { session, text: "tools-turn-wait" });
    await waitForNotices(client, session, waitingText, 2);
    await client.client.call("sessions.stop", { session });
    const [ended] = await sink.waitFor(
      () => (sink.ended("test_turn_wait").length > 0 ? sink.ended("test_turn_wait") : undefined),
      "the call to end",
    );
    expect(ended?.outcome).toBe(`tool error: ${turnStoppedText}`);
    expect(sink.ended("test_wait")).toEqual([]);
    expect((await entityData(client, "session", session)).state).toBe("stopped");
  });

  test("a result of 9 KiB: a tool error and one log line", async () => {
    const { server } = await startWithSink();
    const client = await connect();
    const session = await startSession(client);
    expect(await sendAndWaitForReply(client, session, "tools-large")).toBe(
      `test_large gave tool error: ${tooLargeText}`,
    );
    const lines = server
      .stderr()
      .split("\n")
      .filter((line) => line.includes("test_large"));
    expect(lines).toEqual([
      expect.stringMatching(
        new RegExp(
          `^Tool call in session ${session}: test_large, error in \\d+ ms: result_too_large: its result was ${largeResultBytes} bytes, over ${maxResultBytes}$`,
        ),
      ),
    ]);
  });
});

function sessionChanges(client: ProtocolClient, session: string, from = 0) {
  return withoutTitleChanges(client, from).flatMap((event) =>
    event.name === "directory.changed"
      ? event.data.entities.flatMap((entity) =>
          entity.kind === "session" && entity.id === session ? [entity.data] : [],
        )
      : [],
  );
}

/** Holds the session working through the token its fake received, as the agent would. */
async function holdThrough(url: string, token: string): Promise<string> {
  const { client } = await mcpClient(url, token);
  const result = await client.callTool({
    name: "keep_working",
    arguments: { reason: holdReason, minutes: 1 },
  });
  return (result.content as { text: string }[])[0]?.text ?? "";
}

describe("the hold", () => {
  test("tools-hold holds the session; a turn sent during it ends with the session still working; tools-release ends it", async () => {
    await startWithSink();
    const client = await connect();
    const session = await startSession(client);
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
    const { server } = await startWithSink();
    const client = await connect();
    const { session, token, url } = await startWithToolsMessage(client);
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
    const { port } = await startWithSink();
    const client = await connect();
    const session = await startSession(client);
    expect(await turn(client, session, "tools-wait")).toBe("done");
    await waitForNotices(client, session, waitingText, 1);
    const { token, url } = sink.toolsMessages()[0] as { token: string; url: string };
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

  test("SIGTERM during a call of the waiting tool: the call gets its error before the server exits", async () => {
    const { server } = await startWithSink();
    const client = await connect();
    const session = await startSession(client);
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

describe("MCP sessions", () => {
  test("a token keeps at most 4 MCP sessions: a fifth closes the oldest", async () => {
    const { port } = await startWithSink();
    const client = await connect();
    const { token } = await startWithToolsMessage(client);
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
    const { port } = await startWithSink();
    const client = await connect();
    const { token } = await startWithToolsMessage(client);
    const id = await rawSession(port, token);
    const headers = { ...json(token), "mcp-session-id": id };
    expect((await send(port, { method: "DELETE", headers })).status).toBe(200);
    expect((await send(port, { headers, body: listRequest })).status).toBe(404);
  });

  test("calls whose connections close free their running slots, so the next call runs", async () => {
    const { server, port, url } = await startWithSink();
    const client = await connect();
    const { session, token } = await startWithToolsMessage(client);
    const id = await rawSession(port, token);
    const waiting = Array.from({ length: maxRunningCalls }, (_, index) =>
      request({
        host: "127.0.0.1",
        port,
        method: "POST",
        path: "/mcp",
        headers: { host: `127.0.0.1:${port}`, ...json(token), "mcp-session-id": id },
        agent: false,
      })
        .on("error", () => {})
        .end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 10 + index,
            method: "tools/call",
            params: { name: "test_wait", arguments: {} },
          }),
        ),
    );
    await waitForNotices(client, session, waitingText, maxRunningCalls);
    for (const call of waiting) call.destroy();
    const ended = new RegExp(`^Tool call in session ${session}: test_wait, `, "gm");
    const start = Date.now();
    while ((server.stderr().match(ended) ?? []).length < maxRunningCalls) {
      if (Date.now() - start > 10_000) throw new Error("The dropped calls did not end");
      await sleep(20);
    }
    const { client: mcp } = await mcpClient(url, token);
    const result = await mcp.callTool({ name: "test_lookup", arguments: {} });
    expect(result.isError).not.toBe(true);
    expect((result.content as { text: string }[])[0]?.text).toBe(lookupResult);
  });
});

describe("the token", () => {
  test("settings exclude live grants from both the caller and other sessions", async () => {
    const { server, url } = await startWithSink();
    const client = await connect();
    const project = await addProject(client);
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
        expect(db.prepare("SELECT count(*) AS total FROM settings").get()?.total).toBe(0);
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
    const { server } = await startWithSink();
    const client = await connect();
    const { token, pid } = await startWithToolsMessage(client);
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

describe("the largest messages", () => {
  test("a tools/list with every test tool loaded and the largest find_tools result each fit in 8 KiB; the largest notice fits an item", async () => {
    await startWithSink();
    const client = await connect();
    const { session, token, url } = await startWithToolsMessage(client);
    const { client: mcp } = await mcpClient(url, token);
    expect(mcp.getServerVersion()).toMatchObject({ name: serverName, version: serverApp.version });
    const found = await mcp.callTool({
      name: "find_tools",
      arguments: { query: "tests" },
    });
    const foundText = (found.content as { text: string }[])[0]?.text ?? "";
    for (const name of testOnlyNames) expect(foundText).toContain(`${name}: `);
    expect(Buffer.byteLength(foundText)).toBeLessThanOrEqual(maxResultBytes);
    const listed = await mcp.listTools();
    expect(listed.tools.map((tool) => tool.name)).toEqual([...coreNames, ...testOnlyNames]);
    expect(Buffer.byteLength(JSON.stringify(listed))).toBeLessThanOrEqual(maxResultBytes);
    const largest = "🐋".repeat(maxNoticeLength);
    const shown = await mcp.callTool({ name: "show_message", arguments: { text: largest } });
    expect(shown.isError).not.toBe(true);
    const items = await timeline(client, session);
    expect(notices(items).at(-1)).toBe(largest);
    checkOrder(items);
  });
});

import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { PermissionMode } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { acpAdapter } from "./acp.ts";
import {
  begin,
  lastAgentText,
  rawEntries,
  sentMethods,
  waitForExit,
} from "./acp-server-support.ts";
import { askText, inspectServers } from "./acp-stand-in-scripts.ts";
import type { AdapterEvent, AdapterTools } from "./adapter.ts";
import { ToolsEndpoint } from "./tools/endpoint.ts";
import { catalogueOf } from "./tools/find-tools.ts";
import { firstTools } from "./tools/first-tools.ts";
import { systemSessionClock } from "./timeline.ts";
import { acpStandIn, acpVersions, toolsHooks } from "./test-setups.ts";
import {
  addProject,
  connect,
  dataDir,
  entityData,
  folder,
  home,
  known,
  root,
  startSession,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForOpenRequests,
  waitForState,
} from "./test-session-server.ts";

vi.setConfig({ testTimeout: 60_000 });
useSessionServers();

const agent = "acptest";

function checkFiles(check: (data: string) => void) {
  for (const file of readdirSync(root, { recursive: true, withFileTypes: true })) {
    const path = join(file.parentPath, file.name);
    check(path);
    if (file.isFile()) check(readFileSync(path, "latin1"));
  }
}

async function open(setup = "acp-tools", mode: PermissionMode = "ask") {
  const agent = setup === "copilot-tools" ? "copilot" : "acptest";
  const server = await begin(setup);
  const client = await connect();
  const project = await addProject(client);
  const session = await startSession(client, agent, project, mode);
  await client.client.call("timeline.subscribe", { session });
  const items = async (id = session) => known(await timeline(client, id));
  const report = async (id = session) => {
    expect(await turn(client, id, "mcp-servers")).toBe("done");
    return JSON.parse(lastAgentText(await items(id))) as {
      method: string;
      names: string[];
      count: number;
      digest: string;
    };
  };
  return { server, client, session, project, items, report };
}

test.each(["resume", "load"])("ACP grants survive turns and change on %s", async (method) => {
  const { server, client, session, project, items, report } = await open(
    method === "resume" ? "acp-tools" : "acp-tools-load",
  );
  const first = await report();
  expect(first).toMatchObject({
    method: "session/new",
    names: ["whaleshark"],
    count: 1,
    digest: expect.stringMatching(/^[a-f0-9]{64}$/u),
    toolArgs: true,
  });
  const other = await startSession(client, agent, project);
  const second = await report(other);
  expect(await turn(client, session, "mcp-message")).toBe("done");
  expect(await report()).toEqual(first);
  expect(await turn(client, session, "exit")).toBe("done");
  await waitForExit(server, session);
  const resumed = await report();
  expect(resumed.method).toBe("session/" + method);
  expect(new Set([first.digest, second.digest, resumed.digest]).size).toBe(3);
  expect(await report(other)).toEqual(second);
  expect(await turn(client, session, "mcp-message")).toBe("done");
  const rows = await items();
  expect(rows.filter((row) => row.kind === "notice").map((row) => row.text)).toEqual([
    "ACP message",
    "ACP message",
  ]);
  expect(rows.filter((row) => row.kind === "tool")).toEqual(
    Array(2).fill(
      expect.objectContaining({
        status: "done",
        tool: expect.objectContaining({
          kind: "other",
          name: "whaleshark__show_message",
          output: "Shown.",
        }),
      }),
    ),
  );
  expect((await items(other)).some((row) => row.kind === "notice")).toBe(false);
  expect(
    sentMethods(session).filter((name) =>
      ["session/new", "session/resume", "session/load"].includes(name),
    ),
  ).toEqual(["session/new", "session/" + method]);
  expect(rawEntries(session).filter((line) => line.includes('"value":"[token]"'))).toHaveLength(2);
  await stop(server);
  const noBearer = (data: string) => expect(/Bearer [a-zA-Z0-9_-]{43}/u.test(data)).toBe(false);
  noBearer(JSON.stringify(client.events) + server.stderr() + server.stdout());
  checkFiles(noBearer);
});

test("missing HTTP warns only on the affected turn and leaves the declaration intact", async () => {
  const { server, client, items, report } = await open("acp-tools-no-http");
  expect(await report()).toMatchObject({ names: [], count: 0, toolArgs: true });
  expect(await report()).toMatchObject({ names: [] });
  const notices = (await items()).filter((row) => row.kind === "notice");
  expect(notices).toHaveLength(1);
  expect(server.stderr().split(notices[0].text)).toHaveLength(2);
  expect((await client.client.call("agents.list", {})).agents).toMatchObject([
    { id: agent, tools: true, capabilities: { relayedServers: true } },
  ]);
});

test("the installed program is optional for tool declarations", async () => {
  await begin("acp-tools-missing");
  const client = await connect();
  expect((await client.client.call("agents.list", {})).agents).toMatchObject([
    { id: agent, state: "missing", tools: true, capabilities: { relayedServers: true } },
  ]);
});

test.each(["answer", "refuse", "stop"])("discover and %s the ACP secret tool", async (action) => {
  const { server, client, session, items } = await open();
  await client.client.call("sessions.send", { session, text: "mcp-find-secret" });
  const [request] = await waitForOpenRequests(client, session);
  expect(request.details).toMatchObject({ kind: "secret", label: "ACP test value" });
  const value = randomBytes(23).toString("base64url");
  const check = (data: string) => expect(data.includes(value)).toBe(false);
  if (action === "stop") await client.client.call("sessions.stop", { session });
  else
    await client.client.call("sessions.answer", {
      session,
      request: request.request,
      answer: { kind: "secret", value: action === "answer" ? value : null },
    });
  await waitForState(client, session, action === "stop" ? "stopped" : "done");
  const rows = await items();
  check(JSON.stringify([rows, client.events]));
  expect(rows.filter((row) => row.kind === "request").map((row) => row.outcome)).toEqual([
    action === "answer" ? "answered" : action === "refuse" ? "dismissed" : "cancelled",
  ]);
  const calls = rows.filter((row) => row.kind === "tool");
  expect(calls[0]).toMatchObject({ status: "done", tool: { name: "whaleshark__find_tools" } });
  if (action === "answer") {
    expect(lastAgentText(rows)).toBe(createHash("sha256").update(value).digest("hex"));
    expect(calls[1]).toMatchObject({
      status: "done",
      tool: { name: "whaleshark__ask_for_secret", output: "[secret]" },
    });
  } else if (action === "stop") {
    await expect
      .poll(
        () =>
          rawEntries(session).some((line) =>
            line.includes("The cancelled call returned a tool error."),
          ),
        { timeout: 10000 },
      )
      .toBe(true);
  } else {
    expect(lastAgentText(rows)).toBe("Tool error");
    expect(calls[1]).toMatchObject({
      status: "failed",
      tool: { name: "whaleshark__ask_for_secret" },
    });
  }
  await stop(server);
  check(server.stderr() + server.stdout());
  checkFiles(check);
});

test("the endpoint holds a completed turn for a minute and stop releases it", async () => {
  const { client, session, items } = await open();
  const before = Date.now();
  await client.client.call("sessions.send", { session, text: "mcp-hold" });
  await expect
    .poll(async () => (await items()).at(-1), { timeout: 10000 })
    .toMatchObject({ kind: "agent", streaming: false });
  const data = await entityData(client, "session", session);
  expect(data).toMatchObject({ state: "working", hold: { reason: "ACP build" } });
  expect(data.hold?.until).toBeGreaterThanOrEqual(before + 60000);
  expect(data.hold?.until).toBeLessThanOrEqual(Date.now() + 60000);
  await client.client.call("sessions.stop", { session });
  expect(await entityData(client, "session", session)).toMatchObject({
    state: "stopped",
    hold: null,
  });
});

test.each([
  ["ask", "copilot-tools", 1],
  ["ask", "acp-tools", 1],
  ["accept-edits", "acp-tools", 1],
  ["auto", "acp-tools", 1],
  ["full-access", "acp-tools", 3],
  ["ask", "acp-tools-no-origin", 0],
] as const)("permission outcomes in %s using %s", async (mode, setup, automatic) => {
  const { client, session, items } = await open(setup, mode);
  await client.client.call("sessions.send", { session, text: "mcp-ask" });
  const calls = ["show_message", "test_turn_wait", "show_message"];
  for (const tool of calls.slice(automatic)) {
    const [request] = await waitForOpenRequests(client, session);
    if (request.details.kind !== "approval") throw new Error("Expected approval");
    expect(request.details.title).toBe("whaleshark__" + tool);
    const deny = request.details.choices.find((choice) => !choice.allows);
    if (!deny) throw new Error("Missing deny option");
    await client.client.call("sessions.answer", {
      session,
      request: request.request,
      answer: { kind: "approval", choice: deny.id },
    });
  }
  await waitForState(client, session, "done");
  const rows = await items();
  expect(rows.filter((row) => row.kind === "request")).toHaveLength(3 - automatic);
  expect(rows.filter((row) => row.kind === "agent").map((row) => row.text)).toEqual(
    calls.map((_, i) => askText(i < automatic ? "allow_once" : "reject_once")),
  );
});

test("a plausible Copilot tool name without origin evidence goes to the person", async () => {
  const { client, session, items } = await open("copilot-tools");
  expect(await turn(client, session, "mcp-message")).toBe("done");
  expect(await items()).toContainEqual(
    expect.objectContaining({ kind: "notice", text: "ACP message" }),
  );
  await client.client.call("sessions.send", { session, text: "copilot-mcp-name" });
  const [request] = await waitForOpenRequests(client, session);
  expect(request.details).toMatchObject({ kind: "approval", title: "whaleshark__show_message" });
  await client.client.call("sessions.stop", { session });
  await waitForState(client, session, "stopped");
  expect((await items()).filter((row) => row.kind === "request")).toMatchObject([
    { outcome: "cancelled" },
  ]);
});

async function direct(tools: AdapterTools, reference?: string) {
  const events: AdapterEvent[] = [];
  const raw: string[] = [];
  const logs: string[] = [];
  const adapter = acpAdapter(toolsHooks, {
    versions: acpVersions,
    locate: () => acpStandIn({ capabilities: ["http", "resume", "close"] }),
  });
  const session = await adapter.open({
    sessionId: "echo",
    reference,
    folder,
    mode: "ask",
    model: null,
    thinkingLevel: null,
    trusted: true,
    env: { HOME: home, PATH: "" },
    processes: { add: () => {}, remove: () => {} },
    report: (event) => events.push(event),
    rawLog: (text) => raw.push(text),
    log: (line) => logs.push(line),
    drop: (line) => logs.push(line),
    tools,
  });
  return { session, events, raw, logs };
}

test("the adapter redacts a synthetic token before any output or recording", async () => {
  const token = randomBytes(32).toString("base64url");
  const { session, events, raw, logs } = await direct({
    token,
    url: "http://127.0.0.1:1/mcp",
    preAllowed: [],
    servers: [],
  });
  try {
    await session.startTurn("mcp-echo", []);
    await expect
      .poll(() => events.some((event) => event.type === "turn-ended"), { timeout: 10000 })
      .toBe(true);
  } finally {
    await session.close();
  }
  const check = (data: string) =>
    expect(
      [
        token.slice(0, 17),
        token.slice(17),
        token.slice(1, 13),
        token.slice(14, 28),
        token.slice(29),
      ].some((part) => data.includes(part)),
    ).toBe(false);
  check(JSON.stringify([raw, logs, events]));
  checkFiles(check);
  expect(raw.some((line) => line.includes("stderr: stderr [secret]"))).toBe(true);
  const text = events
    .flatMap((event) =>
      event.type === "item-added" && event.content.kind === "agent"
        ? [event.content.text]
        : event.type === "text-appended"
          ? [event.text]
          : [],
    )
    .join("");
  expect(text).toBe("single [secret]escaped [secret]split [secret] end.[secret]");
  expect(events).toContainEqual(
    expect.objectContaining({ type: "turn-ended", outcome: "failed", error: "error [secret]" }),
  );
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "item-changed",
      content: expect.objectContaining({
        kind: "tool",
        tool: expect.objectContaining({
          kind: "other",
          input: expect.stringContaining("[secret]"),
          output: "[secret]",
        }),
      }),
    }),
  );
});

test("the endpoint refuses an old grant both before and after resume", async () => {
  const endpoint = await ToolsEndpoint.open({ version: "1", log: () => {} });
  const service = endpoint.serve({
    clock: systemSessionClock,
    catalogue: catalogueOf(firstTools()),
    sessions: () => {
      throw new Error("Unexpected tool call");
    },
  });
  const probe = async (token: string) => {
    const response = await fetch(endpoint.url, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "test", version: "1" },
        },
      }),
      signal: AbortSignal.timeout(5000),
    });
    await response.text();
    return response.status;
  };
  try {
    const first = service.grant("echo").tools;
    const opened = await direct(first);
    try {
      await opened.session.startTurn("mcp-servers", []);
      expect(await probe(first.token)).toBe(200);
    } finally {
      await opened.session.close();
    }
    expect(await probe(first.token)).toBe(401);
    const reference = opened.events.find((event) => event.type === "reference")?.reference;
    expect(reference).toBeDefined();
    const fresh = service.grant("echo").tools;
    const resumed = await direct(fresh, reference);
    try {
      await resumed.session.startTurn("mcp-servers", []);
      expect(await probe(fresh.token)).toBe(200);
      expect(await probe(first.token)).toBe(401);
    } finally {
      await resumed.session.close();
    }
    expect(await probe(fresh.token)).toBe(401);
  } finally {
    await endpoint.stop();
  }
});

test("Copilot withholds escaped fragments across completed tool calls in the timeline, events, log and database", async () => {
  const { server, client, session, items } = await open("copilot-tools");
  expect(await turn(client, session, "mcp-completed")).toBe("done");
  const rows = await items();
  await stop(server);
  const parts = /u00[0-9a-f]{2}[a-zA-Z0-9_-]{12}/u;
  for (const [source, data] of Object.entries({
    timeline: JSON.stringify(rows),
    events: JSON.stringify(client.events),
    log: rawEntries(session).join(""),
    database: readFileSync(join(dataDir, "server.db"), "latin1"),
  })) {
    expect.soft(data.includes("completed part 2"), source).toBe(true);
    expect.soft(parts.test(data), source).toBe(false);
  }
  checkFiles((data) => expect(parts.test(data)).toBe(false));
  expect(
    rows
      .filter((row) => row.kind === "tool")
      .map((row) => "output" in row.tool && row.tool.output === "[secret]"),
  ).toEqual([true, true, true]);
});

test("no echoed token reaches the timeline, events, database or logs", async () => {
  const { server, client, session, items } = await open();
  expect(await turn(client, session, "mcp-echo")).toBe("error");
  const rows = await items();
  const check = (value: string) =>
    expect(
      /u00[0-9a-f]{2}[a-zA-Z0-9_-]{12}|(?:single |escaped |split |stderr |error )[A-Za-z0-9_-]{17}|[A-Za-z0-9_-]{26} end\.|Bearer [A-Za-z0-9_-]{43}/u.test(
        value,
      ),
    ).toBe(false);
  check(JSON.stringify([rows, client.events]));
  await stop(server);
  check(server.stdout() + server.stderr());
  checkFiles(check);
  expect(rows.filter((row) => row.kind === "agent").map((row) => row.text)).toEqual([
    "single [secret]",
    "escaped [secret]",
    "split [secret] end.",
    "[secret]",
  ]);
  expect(rows.filter((row) => row.kind === "tool")).toMatchObject([
    { status: "done", tool: { output: "[secret]" } },
    { tool: { input: expect.stringContaining("[secret]"), output: "[secret]" } },
  ]);
});

test("the stand-in rejects a malformed or misdirected handover in memory", () => {
  const token = randomBytes(32).toString("base64url");
  const local = {
    type: "http",
    name: "whaleshark",
    url: "http://127.0.0.1:1234/mcp",
    headers: [{ name: "Authorization", value: "Bearer " + token }],
  };
  const relay = { ...local, name: "docs", url: local.url + "/s/docs" };
  const valid = (servers: unknown, args: string[] = [], env: NodeJS.ProcessEnv = {}) =>
    inspectServers("session/new", servers, args, env) !== undefined;
  expect(valid([local, relay])).toBe(true);
  expect(valid([local], ["--value=" + token])).toBe(false);
  expect(valid([local], [], { VALUE: token })).toBe(false);
  for (const malformed of [
    null,
    [null],
    [relay],
    [{ ...local, name: null }],
    [{ ...local, url: null }],
    [{ ...local, url: "http://example.invalid:1234/mcp" }],
    [{ ...local, headers: null }],
    [{ ...local, headers: [] }],
    [{ ...local, headers: [{ name: "Authorization", value: "Bearer " + token + "x" }] }],
    [{ ...local, headers: [{ name: "Wrong", value: "Bearer " + token }] }],
    [local, relay, relay],
    [local, { ...relay, name: "a".repeat(33) }],
    [local, { ...relay, url: local.url }],
    [local, { ...relay, headers: [] }],
    [local, ...Array.from({ length: 51 }, (_, i) => ({ ...relay, name: "a" + i }))],
  ])
    expect(valid(malformed)).toBe(false);
});

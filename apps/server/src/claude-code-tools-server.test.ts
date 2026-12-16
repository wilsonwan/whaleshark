import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { McpHttpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { claudeCodeId } from "./claude-code.ts";
import { sinkVariable } from "./fake-tool-scripts.ts";
import { logsFolderName } from "@whaleshark/server-release";
import { rawLogFileName } from "./raw-log.ts";
import {
  addProject,
  agentPids,
  connect,
  dataDir,
  entityData,
  home,
  known,
  root,
  refusal,
  start,
  startSession,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForOpenRequests,
  waitForState,
} from "./test-session-server.ts";
import type { ServerProcess } from "./test-support.ts";
import { turnStoppedText } from "./tools/calls.ts";
import { FakeSink } from "./tools/test-sink.ts";

vi.setConfig({ testTimeout: 60_000 });
useSessionServers();
let sink: FakeSink;

beforeEach(async () => {
  sink = await FakeSink.open(join(root, "sink.sock"));
});

afterEach(async () => {
  await sink.close();
});

async function open(setup = "sessions") {
  const server = await start(setup, { [sinkVariable]: sink.path });
  const client = await connect();
  const project = await addProject(client, "untrusted");
  const session = await startSession(client, claudeCodeId, project, "ask");
  const items = async () => known(await timeline(client, session));
  return { server, client, session, items };
}

async function received(server: ServerProcess, session: string) {
  const pid = agentPids(server, session).at(-1);
  const report = await sink.waitFor(
    () => sink.messages.find((m) => m.type === "mcp-servers" && m.pid === pid),
    "the initialise request",
  );
  if (report.type !== "mcp-servers") throw new Error("Expected the servers");
  const servers = report.servers as Record<string, McpHttpServerConfig>;
  expect(Object.keys(servers)).toEqual(["whaleshark"]);
  const config = servers.whaleshark;
  const header = config?.headers?.Authorization;
  if (!config || !header?.startsWith("Bearer ")) throw new Error("Missing bearer header");
  const token = header.slice(7);
  expect(/^[\w-]{43}$/u.test(token)).toBe(true);
  expect(server.stderr().includes(`Serving tools to agents at ${config.url}`)).toBe(true);
  expect(config.type).toBe("http");
  expect(config.alwaysLoad).toBe(true);
  expect(config.timeout).toBe(86400000);
  for (const part of ["cmdline", "environ"]) {
    const bytes = readFileSync(`/proc/${pid}/${part}`);
    expect(bytes.includes(token)).toBe(false);
    expect(bytes.includes("--mcp-config")).toBe(false);
  }
  const live = async () =>
    (await fetch(config.url, { method: "POST", headers: { Authorization: header } })).status;
  expect(await live()).toBe(415);
  return { token, live };
}

function checkFiles(server: ServerProcess, needles: string[]) {
  const clean = (bytes: Buffer) => needles.every((needle) => !bytes.includes(needle));
  for (const folder of [dataDir, home]) {
    const paths = readdirSync(folder, { recursive: true, encoding: "utf8" })
      .map((name) => join(folder, name))
      .filter((path) => statSync(path, { throwIfNoEntry: false })?.isFile());
    expect(paths.length).toBeGreaterThan(0);
    for (const path of paths) {
      expect(clean(Buffer.from(path))).toBe(true);
      expect(clean(readFileSync(path))).toBe(true);
    }
  }
  expect(clean(Buffer.from(server.stdout() + server.stderr()))).toBe(true);
}

test("an untrusted project gets the live server over input, with a fresh token on resume", async () => {
  const { server, client, session, items } = await open();
  expect(await turn(client, session, "mcp-message")).toBe("done");
  const first = await received(server, session);
  const entries = await items();
  expect(entries.filter((item) => item.kind === "notice")).toMatchObject([{ text: "tools check" }]);
  expect(entries.filter((item) => item.kind === "tool")).toMatchObject([
    {
      status: "done",
      tool: { kind: "other", name: "mcp__whaleshark__show_message", output: "Shown." },
    },
  ]);
  expect(entries.some((item) => item.kind === "request")).toBe(false);
  const raw = readFileSync(join(dataDir, logsFolderName, rawLogFileName), "utf8");
  expect(
    raw.includes('"mcp_servers":[{"name":"whaleshark","source":"dynamic","status":"connected"}]'),
  ).toBe(true);
  checkFiles(server, [first.token]);
  expect(await turn(client, session, "exit")).toBe("done");
  await server.waitForLog(
    new RegExp(`^The agent process \\d+ of session ${session} ended with`, "m"),
  );
  expect(await turn(client, session, "mcp-message")).toBe("done");
  const next = await received(server, session);
  expect(first.token === next.token).toBe(false);
  expect(await first.live()).toBe(401);
  expect((await items()).filter((item) => item.kind === "notice")).toHaveLength(2);
  await stop(server);
  checkFiles(server, [first.token, next.token]);
});

test("streamed text and thinking are replaced live, on stop and on disk", async () => {
  const { server, client, session, items } = await open();
  await client.client.call("timeline.subscribe", { session });
  await client.client.call("sessions.send", { session, text: "mcp-stream" });
  await vi.waitFor(
    async () => {
      expect((await items()).some((item) => item.kind === "agent" && item.text.endsWith("."))).toBe(
        true,
      );
    },
    { timeout: 20_000 },
  );
  const { token } = await received(server, session);
  const needles = [token.slice(0, 21), token.slice(21)];
  const check = async () => {
    const entries = await items();
    expect(needles.some((part) => JSON.stringify([entries, client.events]).includes(part))).toBe(
      false,
    );
    expect(
      entries.some((item) => item.kind === "thinking" && item.text === "thinking [secret]."),
    ).toBe(true);
    expect(entries.some((item) => item.kind === "agent" && item.text === "reply [secret].")).toBe(
      true,
    );
    checkFiles(server, needles);
  };
  await check();
  await client.client.call("sessions.stop", { session });
  await waitForState(client, session, "stopped");
  await check();
  await stop(server);
  checkFiles(server, needles);
});

test("find_tools loads ask_for_secret in the turn and the tool line is scrubbed", async () => {
  const { server, client, session, items } = await open();
  await client.client.call("sessions.send", { session, text: "mcp-find-secret" });
  const [request] = await waitForOpenRequests(client, session);
  expect(request?.details).toMatchObject({ kind: "secret", label: "check" });
  const { token } = await received(server, session);
  const random = randomBytes(16).toString("hex");
  const value = `${random}"\\é${random.slice(0, 6)}`;
  await client.client.call("sessions.answer", {
    session,
    request: request!.request,
    answer: { kind: "secret", value },
  });
  await waitForState(client, session, "done");
  const entries = await items();
  const hash = createHash("sha256").update(value).digest("hex");
  expect(entries.some((item) => item.kind === "agent" && item.text === hash)).toBe(true);
  expect(entries.filter((item) => item.kind === "request")).toMatchObject([
    { outcome: "answered" },
  ]);
  expect(entries.filter((item) => item.kind === "tool")).toMatchObject([
    { status: "done", tool: { name: "mcp__whaleshark__find_tools" } },
    { status: "done", tool: { name: "mcp__whaleshark__ask_for_secret", output: "[secret]" } },
  ]);
  const needles = [token, value, random, JSON.stringify(value).slice(1, -1)];
  expect(JSON.stringify(client.events).includes(random)).toBe(false);
  checkFiles(server, needles);
  await stop(server);
  checkFiles(server, needles);
});

test("stopping cancels the secret request and the stand-in receives the tool error", async () => {
  const { client, session, items } = await open();
  await client.client.call("sessions.send", { session, text: "mcp-find-secret" });
  await waitForOpenRequests(client, session);
  await client.client.call("sessions.stop", { session });
  const ended = await sink.waitFor(() => sink.ended("ask_for_secret")[0], "the secret tool error");
  expect(ended.outcome).toBe(`tool error: ${turnStoppedText}`);
  expect((await items()).filter((item) => item.kind === "request")).toMatchObject([
    { outcome: "cancelled" },
  ]);
});

test("keep_working holds the session for one minute after the turn", async () => {
  const { client, session, items } = await open();
  const before = Date.now();
  await client.client.call("sessions.send", { session, text: "mcp-hold" });
  await vi.waitFor(
    async () => expect((await items()).at(-1)).toMatchObject({ kind: "agent", streaming: false }),
    {
      timeout: 20_000,
    },
  );
  const held = await entityData(client, "session", session);
  expect(held).toMatchObject({ state: "working", hold: { reason: "check" } });
  expect(held.hold?.until).toBeGreaterThanOrEqual(before + 60_000);
  expect(held.hold?.until).toBeLessThanOrEqual(Date.now() + 60_000);
});

test.each(["mcp-failed", "mcp-not-applied"])(
  "%s reports the failure once and continues",
  async (script) => {
    const { server, client, session, items } = await open(
      script === "mcp-failed" ? "sessions" : "claude-code-mcp-not-applied",
    );
    const before = server.stderr().length;
    expect(await turn(client, session, script)).toBe("done");
    expect(await turn(client, session, "recall")).toBe("done");
    expect((await items()).filter((item) => item.kind === "notice")).toHaveLength(1);
    const output = server.stdout() + server.stderr().slice(before);
    const lines = output
      .split("\n")
      .filter((line) => /MCP servers|Whaleshark's tools|MCP_SERVERS_NOT_APPLIED/iu.test(line));
    if (script === "mcp-not-applied") {
      const raw = readFileSync(join(dataDir, logsFolderName, rawLogFileName), "utf8");
      expect(raw.includes("stderr: MCP servers declined by the stand-in.")).toBe(true);
      expect(output.includes("MCP servers declined by the stand-in.")).toBe(false);
    }
    const warnings = lines.filter((line) => line.includes("[CLAUDE_SDK_MCP_SERVERS_NOT_APPLIED]"));
    expect(warnings.length).toBe(script === "mcp-not-applied" ? 1 : 0);
    expect(lines.length).toBe(1 + warnings.length);
    expect(lines.some((line) => line.includes("did not take Whaleshark's tools"))).toBe(true);
  },
);

test.each([
  ["mcp-user-server", "show_message", 1],
  ["mcp-ask-first", "test_turn_wait", 0],
] as const)("%s asks before calling %s", async (script, tool, notices) => {
  const { client, session, items } = await open();
  await client.client.call("sessions.send", { session, text: script });
  const [request] = await waitForOpenRequests(client, session);
  expect(request?.details).toMatchObject({
    kind: "approval",
    subject: { kind: "tool", name: `mcp__whaleshark__${tool}` },
  });
  await client.client.call("sessions.answer", {
    session,
    request: request!.request,
    answer: { kind: "approval", choice: "deny" },
  });
  await waitForState(client, session, "done");
  expect((await items()).filter((item) => item.kind === "notice")).toHaveLength(notices);
  expect(sink.ended(tool)).toHaveLength(0);
});

test("task text, streamed pieces and a refused stop keep the session token private", async () => {
  const { server, client, session, items } = await open();
  await client.client.call("timeline.subscribe", { session });
  await client.client.call("sessions.send", { session, text: "task-refuse" });
  const task = await vi.waitFor(
    async () => {
      const current = (await items()).find((item) => item.kind === "subagent");
      if (!current?.progress) throw new Error("Waiting for task progress");
      return current;
    },
    { timeout: 20_000 },
  );
  const { token } = await received(server, session);
  const needles = [token.slice(0, 21), token.slice(21)];
  const failed = await refusal(
    client.client.call("sessions.stopSubagent", { session, item: task.id }),
  );
  expect(failed).toEqual({
    code: "agent_unavailable",
    message: "Claude Code could not stop the subagent",
  });
  expect(task).toMatchObject({
    name: "[secret]",
    description: "[secret]",
    progress: { lastTool: "[secret]", summary: "[secret]" },
  });
  expect((await items()).find((item) => item.id === task.id)).toMatchObject({ status: "running" });
  await client.client.call("sessions.stop", { session });
  const shown = JSON.stringify([client.events, failed, await items(), server.stderr()]);
  for (const part of [...needles, "refuse-task", "private-output"])
    expect(shown.includes(part)).toBe(false);
  await stop(server);
  checkFiles(server, needles);
});

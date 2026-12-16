import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { errorCode, maxItemBytes, type KnownItem, type TimelineItem } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import {
  codexId,
  missingMessage,
  notInstalledText,
  notStartedText,
  outdatedMessage,
  signedOutMessage,
  tooOldText,
  unansweredText,
  unreadableStatusMessage,
  unreadableVersionMessage,
  unreadableVersionText,
  untrustedText,
} from "./codex.ts";
import {
  addedContent,
  addedPath,
  approvalCommand,
  approvalAllowedText,
  authError,
  closingText,
  commandPieces,
  commandText,
  compactClosingText,
  compactIntroText,
  crashCommand,
  crashText,
  defaultText,
  earlyClosingText,
  earlyText,
  exitText,
  failedCommandOutput,
  failedText,
  failureDetails,
  failureError,
  floodBytes,
  floodOutput,
  foreignText,
  goingOnText,
  imagePath,
  lastError,
  loginStatusText,
  malformedText,
  mcpErrorText,
  mcpText,
  mismatchedOutput,
  modifiedPath,
  ownText,
  parallelCommands,
  parallelOutputBytes,
  reasoningParts,
  releaseFileName,
  retriedText,
  retryText,
  searchQuery,
  slowStart,
  standInModel,
  standInStderrLine,
  startupError,
  subagentClosingText,
  subagentIntroText,
  subagentOutput,
  subagentPrompt,
  subagentReportText,
  subagentSecretText,
  threadError,
  turnRefusedText,
  type StartMode,
} from "./codex-stand-in-scripts.ts";
import { catalogueOf } from "./tools/find-tools.ts";
import { firstTools } from "./tools/first-tools.ts";
import { maxRawLogBytes } from "./raw-log.ts";
import { conversationGoneText } from "./sessions.ts";
import {
  addProject,
  agentPids,
  checkOrder,
  connect,
  dataDir,
  entityData,
  folder,
  home,
  kinds,
  known,
  refusal,
  sleep,
  start,
  startSession,
  states,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForOpenRequests,
  waitForState,
  waitUntilGone,
} from "./test-session-server.ts";
import { codexStandInVersion, oldCodexVersion, programChangedFile } from "./test-setups.ts";
import type { ProtocolClient, ServerProcess } from "./test-support.ts";
import { residentBytes, withTimeout } from "./test-support.ts";

vi.setConfig({ testTimeout: 60_000 });

useSessionServers();

/**
 * Measured from /proc every 50 ms during the flood. A server that streams the text on survives a
 * 64 MiB heap limit and dies at 56 MiB; at 80 MiB its resident memory grew by 69 to 74 MiB over
 * 3 runs, and the bound is a little over twice that. One that keeps the lines it reads runs out of
 * heap at 80 MiB.
 */
const floodHeapLimitMiB = 80;
const floodMemoryBound = 160 * 1024 * 1024;

const codex = (client: ProtocolClient, project?: string) => startSession(client, codexId, project);

function withoutRunFields(items: TimelineItem[]): unknown[] {
  return items.map(({ id: _id, seq: _seq, rev: _rev, time: _time, ...rest }) =>
    rest.kind === "tool" ? { ...rest, duration: null } : rest,
  );
}

function rawEntries(session: string): string[] {
  const text = readFileSync(join(dataDir, "logs", "agents.log"), "utf8");
  const entries: string[] = [];
  for (const line of text.split("\n")) {
    const prefix = / (\S+) /.exec(line);
    if (prefix?.[1] === session)
      entries.push(line.slice(line.indexOf(session) + session.length + 1));
  }
  return entries;
}

interface Sent {
  id?: unknown;
  method?: string;
  params?: Record<string, unknown>;
  error?: { code?: unknown; message?: unknown };
}

async function waitForSuggestion(client: ProtocolClient, session: string): Promise<void> {
  await vi.waitFor(async () => {
    expect((await entityData(client, "session", session)).suggestion).toBe("Run the tests");
  }, 10_000);
}

function sentRequests(session: string): Sent[] {
  return rawEntries(session)
    .filter((entry) => entry.startsWith("sent: "))
    .map((entry) => JSON.parse(entry.slice("sent: ".length)) as Sent);
}

const standInFolder = () => join(home, ".codex-stand-in");

function chooseStart(mode: StartMode): void {
  mkdirSync(standInFolder(), { recursive: true });
  writeFileSync(join(standInFolder(), "start"), mode);
}

function threadFiles(): string[] {
  return readdirSync(join(standInFolder(), "threads"));
}

function storedReference(session: string): string | null {
  const db = new DatabaseSync(join(dataDir, "server.db"), { readOnly: true });
  try {
    const row = db
      .prepare("SELECT agent_reference AS reference FROM sessions WHERE id = ?")
      .get(session);
    if (row === undefined) throw new Error(`No session ${session}`);
    return row.reference === null ? null : String(row.reference);
  } finally {
    db.close();
  }
}

function lastAgentText(items: TimelineItem[]): string {
  const item = known(items)
    .filter((each) => each.kind === "agent")
    .at(-1);
  if (item?.kind !== "agent") throw new Error("The agent said nothing");
  return item.text;
}

function commandOf(item: KnownItem | undefined) {
  if (item?.kind !== "tool" || item.tool.kind !== "command") throw new Error("expected a command");
  return { ...item, tool: item.tool };
}

async function environment(client: ProtocolClient, session: string): Promise<Map<string, string>> {
  expect(await turn(client, session, "env")).toBe("done");
  const fields = new Map<string, string>();
  for (const line of lastAgentText(await timeline(client, session)).split("\n")) {
    const match = /^([a-zA-Z ]+): (.*)$/u.exec(line);
    if (match) fields.set(match[1] as string, match[2] as string);
  }
  return fields;
}

async function waitForCleanExit(server: ServerProcess, session: string): Promise<void> {
  const [pid] = agentPids(server, session);
  await server.waitForLog(
    new RegExp(`^The agent process ${pid} of session ${session} ended with exit code 0$`, "m"),
  );
}

async function resumed(
  server: ServerProcess,
  client: ProtocolClient,
  session: string,
  processes: number,
): Promise<void> {
  const reference = storedReference(session);
  expect(reference).not.toBeNull();
  const fields = await environment(client, session);
  expect(fields.get("request")).toBe("thread/resume");
  expect(storedReference(session)).toBe(reference);
  expect(threadFiles()).toEqual([reference]);
  expect(agentPids(server, session)).toHaveLength(processes);
}

async function waitForText(client: ProtocolClient, session: string, prefix: string) {
  await vi.waitFor(
    async () => {
      const items = known(await timeline(client, session));
      expect(items.some((item) => item.kind === "agent" && item.text.startsWith(prefix))).toBe(
        true,
      );
    },
    { timeout: 30_000, interval: 20 },
  );
}

const slow = async (client: ProtocolClient, session: string, text = "slow") => {
  await client.client.call("sessions.send", { session, text });
  await waitForText(client, session, slowStart);
};

describe("a turn", () => {
  test("default goes working then done, and the timeline holds every item in its final version", async () => {
    const server = await start("codex");
    const client = await connect();
    const session = await codex(client);
    expect(states(client, session)).toEqual(["idle"]);

    expect(await turn(client, session, "default")).toBe("done");
    expect(states(client, session)).toEqual(["idle", "working", "done"]);
    const items = await timeline(client, session);
    checkOrder(items);
    expect(kinds(items)).toEqual([
      "user",
      "thinking",
      "agent",
      "tool:command",
      "tool:edit",
      "tool:edit",
      "tool:other",
      "tool:search",
      "tool:read",
      "agent",
    ]);
    const [user, thinking, message, command, added, modified, mcp, search, image, end] =
      known(items);
    expect(user).toMatchObject({ kind: "user", text: "default" });
    expect(thinking).toMatchObject({
      text: reasoningParts.map((part) => part.join("")).join("\n\n"),
      streaming: false,
    });
    expect(message).toMatchObject({
      author: "Codex",
      model: standInModel,
      text: defaultText.join(""),
      streaming: false,
    });
    expect(command).toMatchObject({
      status: "done",
      tool: {
        command: commandText,
        output: commandPieces.join(""),
        outputTruncated: false,
        exitCode: 0,
      },
    });
    expect(added).toMatchObject({
      status: "done",
      tool: {
        changes: [
          {
            change: "added",
            path: addedPath,
            hunks: [
              {
                oldStart: 0,
                newStart: 1,
                lines: [{ kind: "added", text: addedContent.trimEnd() }],
              },
            ],
          },
        ],
      },
    });
    expect(modified).toMatchObject({
      status: "done",
      tool: {
        changes: [
          {
            change: "modified",
            path: modifiedPath,
            hunks: [
              {
                oldStart: 3,
                newStart: 3,
                lines: [
                  { kind: "context", text: "export function names(listing) {" },
                  { kind: "removed", text: "  return listing;" },
                  { kind: "added", text: "  return listing.map(trim);" },
                  { kind: "context", text: "}" },
                ],
              },
            ],
          },
        ],
      },
    });
    expect(mcp).toMatchObject({
      status: "done",
      tool: { name: "notes.lookup", input: '{"query":"stand-in"}', output: mcpText },
    });
    expect(search).toMatchObject({
      status: "done",
      tool: { query: searchQuery, path: null, results: null, output: null },
    });
    expect(image).toMatchObject({
      status: "done",
      tool: { kind: "read", path: imagePath, lines: null },
    });
    expect(end).toMatchObject({ text: closingText, streaming: false });

    expect(server.stderr()).toMatch(
      new RegExp(
        `^Started the session ${session} in the project \\S+ with the agent ${codexId}$`,
        "m",
      ),
    );
    expect(server.stderr()).toMatch(
      new RegExp(`^Starting Codex ${codexStandInVersion} at \\S+ for session ${session}$`, "m"),
    );
    expect(server.stderr()).toContain(`Stored the agent's reference for session ${session}`);
    expect(server.stderr()).not.toContain("Here is the plan");
    expect(server.stderr()).not.toContain(`Dropped an event of session ${session}`);

    expect(await turn(client, session, "default")).toBe("done");
    const again = (await timeline(client, session)).slice(items.length);
    expect(withoutRunFields(again)).toEqual(withoutRunFields(items));
    expect(new Set(agentPids(server, session)).size).toBe(1);
  });

  test("the raw log records conversation methods, redacted requests and standard error", async () => {
    await start("codex");
    const client = await connect();
    const session = await codex(client);
    expect(await turn(client, session, "default")).toBe("done");
    await waitForSuggestion(client, session);
    const entries = rawEntries(session);
    const requests = sentRequests(session);
    expect(requests.map((request) => request.method)).toEqual([
      "initialize",
      "initialized",
      "model/list",
      "model/list",
      "config/read",
      "thread/start",
      "skills/list",
      "turn/start",
      "thread/sample",
    ]);
    expect(requests[0]?.params).toEqual({
      clientInfo: { name: "whaleshark", title: "Whaleshark", version: expect.any(String) },
      capabilities: {
        experimentalApi: true,
        requestAttestation: false,
        requiredHumanApproval: true,
      },
    });
    expect(requests[4]?.params).toEqual({ cwd: folder, includeLayers: true });
    expect(requests[5]?.params).toEqual({
      approvalPolicy: "never",
      approvalsReviewer: "user",
      config: {
        "features.default_mode_request_user_input": true,
        mcp_servers: {
          whaleshark: {
            url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/u),
            http_headers: { Authorization: "Bearer [token]" },
            startup_timeout_sec: 30,
            tool_timeout_sec: 86400,
            tools: Object.fromEntries(
              catalogueOf(firstTools()).preAllowed.map((name) => [
                name,
                { approval_mode: "approve" },
              ]),
            ),
          },
        },
      },
      sandbox: "danger-full-access",
    });
    expect(requests[7]?.params).toMatchObject({
      input: [{ type: "text", text: "default", text_elements: [] }],
    });
    expect(entries).toContain(`stderr: ${standInStderrLine}`);
    const messages = entries
      .filter((entry) => entry.startsWith("{"))
      .map((entry) => JSON.parse(entry) as { method?: string });
    const methods = messages.map((message) => message.method);
    expect(methods).toContain("turn/completed");
    expect(methods.filter((method) => method === "item/agentMessage/delta")).toHaveLength(
      defaultText.length + 1,
    );
    expect(Math.max(...entries.map((entry) => Buffer.byteLength(entry)))).toBeLessThan(
      maxRawLogBytes,
    );
  });

  test("nodelta gives the same items as default, each added once and final", async () => {
    await start("codex");
    const client = await connect();
    const project = await addProject(client);
    const first = await codex(client, project);
    const second = await codex(client, project);
    expect(await turn(client, first, "default")).toBe("done");
    expect(await turn(client, second, "nodelta")).toBe("done");
    const items = await timeline(client, second);
    expect(items).toHaveLength(10);
    expect(withoutRunFields(items.slice(1))).toEqual(
      withoutRunFields((await timeline(client, first)).slice(1)),
    );
    for (const item of known(items)) {
      if (item.kind === "tool") expect(item.status).toBe("done");
      if (item.kind === "agent" || item.kind === "thinking") expect(item.streaming).toBe(false);
    }
  });

  test("errors: a failed command and a failed MCP call are failed, and the turn ends normally", async () => {
    await start("codex");
    const client = await connect();
    const session = await codex(client);
    expect(await turn(client, session, "errors")).toBe("done");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "tool:command", "tool:other"]);
    expect(commandOf(items[1])).toMatchObject({
      status: "failed",
      tool: { output: failedCommandOutput, exitCode: 1 },
    });
    expect(items[2]).toMatchObject({
      status: "failed",
      tool: { name: "notes.lookup", output: mcpErrorText },
    });
  });

  test("subagent: a child that finishes before its spawn shows only the parent report", async () => {
    const server = await start("codex");
    const client = await connect();
    const session = await codex(client);
    await client.client.call("timeline.subscribe", { session });
    expect(await turn(client, session, "subagent")).toBe("done");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "agent", "subagent", "agent"]);
    expect(items[1]).toMatchObject({ text: subagentIntroText });
    expect(items[2]).toMatchObject({
      status: "done",
      name: null,
      depth: 1,
      description: subagentPrompt.replace("\n", " "),
      result: subagentReportText,
      progress: null,
      resultCut: false,
      duration: expect.any(Number),
    });
    expect(items[3]).toMatchObject({ text: subagentClosingText });
    const text = JSON.stringify([items, client.events, rawEntries(session)]);
    expect(text).not.toContain(subagentSecretText);
    expect(text).not.toContain(subagentOutput.trim());
    expect(server.stderr()).not.toContain(`Dropped an event of session ${session}`);
  });

  test("compact: a compaction item, done and automatic, between the two messages", async () => {
    await start("codex");
    const client = await connect();
    const session = await codex(client);
    expect(await turn(client, session, "compact")).toBe("done");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "agent", "compaction", "agent"]);
    expect(items[1]).toMatchObject({ text: compactIntroText });
    expect(items[2]).toMatchObject({
      trigger: "auto",
      status: "done",
      tokensBefore: null,
      tokensAfter: null,
    });
    expect(items[3]).toMatchObject({ text: compactClosingText });
  });

  test("fail: part of a message, a retried error that is not shown, then a failed turn end with Codex's text and details", async () => {
    const server = await start("codex");
    const client = await connect();
    const session = await codex(client);
    expect(await turn(client, session, "fail")).toBe("error");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "agent", "turn-end"]);
    expect(items[1]).toMatchObject({ text: failedText, streaming: false });
    expect(items[2]).toMatchObject({
      outcome: "failed",
      error: `${failureError}\n${failureDetails}`,
    });
    expect(JSON.stringify(items)).not.toContain(retryText);
    expect(server.stderr()).not.toContain(`Dropped an event of session ${session}`);
  });

  test("retry: an error Codex will retry is not shown, and the turn goes on to its end", async () => {
    const server = await start("codex");
    const client = await connect();
    const session = await codex(client);
    expect(await turn(client, session, "retry")).toBe("done");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "agent", "agent"]);
    expect(items[2]).toMatchObject({ text: retriedText });
    expect(JSON.stringify(items)).not.toContain(retryText);
    expect(server.stderr()).not.toContain(`Dropped an event of session ${session}`);
  });

  test("lasterror: an error that is not retried is the failure when the turn's end gives none", async () => {
    await start("codex");
    const client = await connect();
    const session = await codex(client);
    expect(await turn(client, session, "lasterror")).toBe("error");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "agent", "turn-end"]);
    expect(items[2]).toMatchObject({ outcome: "failed", error: lastError });
  });

  test("auth: the turn fails with Codex's own text about signing in", async () => {
    await start("codex");
    const client = await connect();
    const session = await codex(client);
    expect(await turn(client, session, "auth")).toBe("error");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "turn-end"]);
    expect(items[1]).toMatchObject({ outcome: "failed", error: authError });
  });

  test("early: items written before the answer to turn/start are shown, in order", async () => {
    const server = await start("codex");
    const client = await connect();
    const session = await codex(client);
    expect(await turn(client, session, "early")).toBe("done");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "agent", "agent"]);
    expect(items[1]).toMatchObject({ text: earlyText, streaming: false });
    expect(items[2]).toMatchObject({ text: earlyClosingText, streaming: false });
    expect(server.stderr()).not.toContain(`Dropped an event of session ${session}`);
  });

  test("badend: an end with a broken status is dropped, and the turn goes on to its reply and its end", async () => {
    const server = await start("codex");
    const client = await connect();
    const session = await codex(client);
    expect(await turn(client, session, "badend")).toBe("done");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "agent"]);
    expect(items[1]).toMatchObject({ text: goingOnText, streaming: false });
    expect(
      server.stderr().match(new RegExp(`^Dropped an event of session ${session}: .*$`, "gm")),
    ).toEqual(
      Array(3).fill(
        `Dropped an event of session ${session}: a turn's end from Codex with an unknown status`,
      ),
    );
  });

  test("foreign: what another turn says and how it fails, before turn/start is answered, is not this turn's", async () => {
    const server = await start("codex");
    const client = await connect();
    const session = await codex(client);
    expect(await turn(client, session, "foreign")).toBe("done");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "agent"]);
    expect(items[1]).toMatchObject({ text: ownText, streaming: false });
    expect(JSON.stringify(items)).not.toContain(foreignText);
    expect(server.stderr()).not.toContain(`Dropped an event of session ${session}`);
  });

  test("parallel: 35 commands that stream 990,003 bytes each at once, and complete without output, each keep all of it", async () => {
    const server = await start("codex");
    const client = await connect();
    const session = await codex(client);
    expect(await turn(client, session, "parallel")).toBe("done");
    const commands = known(await timeline(client, session))
      .slice(1)
      .map((item) => commandOf(item));
    expect(commands).toHaveLength(parallelCommands);
    for (const { status, tool } of commands) {
      expect(status).toBe("done");
      expect(tool.output).toHaveLength(parallelOutputBytes);
      expect(tool.outputTruncated).toBe(false);
    }
    expect(server.stderr()).not.toContain(`Dropped an event of session ${session}`);
  });

  test("mismatch: a completion as another type leaves the command open for its output and its own end", async () => {
    const server = await start("codex");
    const client = await connect();
    const session = await codex(client);
    expect(await turn(client, session, "mismatch")).toBe("done");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "tool:command"]);
    expect(commandOf(items[1])).toMatchObject({
      status: "done",
      tool: { command: commandText, output: mismatchedOutput, exitCode: 0 },
    });
    expect(server.stderr()).toContain(
      `Dropped an event of session ${session}: an item from Codex that completed as another type`,
    );
  });

  test("turn-error: Codex answers turn/start with an error, the turn fails with its text, and the process serves the next turn", async () => {
    const server = await start("codex");
    const client = await connect();
    const session = await codex(client);
    expect(await turn(client, session, "turn-error")).toBe("error");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "turn-end"]);
    expect(items[1]).toMatchObject({ outcome: "failed", error: turnRefusedText });
    expect(await turn(client, session, "history")).toBe("done");
    expect(lastAgentText(await timeline(client, session))).toBe("Earlier turns: 0");
    expect(new Set(agentPids(server, session)).size).toBe(1);
  });

  test("startup: the turn fails with Codex's text, nothing else is added, and the next send starts a new process", async () => {
    const server = await start("codex");
    const client = await connect();
    const session = await codex(client);
    chooseStart("startup");
    expect(await turn(client, session, "default")).toBe("error");
    const [pid] = agentPids(server, session);
    await waitUntilGone(pid as number);
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "turn-end"]);
    expect(items[1]).toMatchObject({ outcome: "failed", error: startupError });
    expect(storedReference(session)).toBeNull();
    expect(await client.client.call("ping", {})).toEqual({});
    expect(await environment(client, session)).toSatisfy(
      (fields: Map<string, string>) => fields.get("request") === "thread/start",
    );
    expect(new Set(agentPids(server, session)).size).toBe(2);
  });

  test("an app server that never answers initialize fails the turn after 10 seconds, and its process is gone", async () => {
    const server = await start("codex");
    const client = await connect();
    const session = await codex(client);
    chooseStart("no-initialize");
    const asked = Date.now();
    expect(await turn(client, session, "default")).toBe("error");
    const took = Date.now() - asked;
    expect(took).toBeGreaterThanOrEqual(9_000);
    expect(took).toBeLessThan(25_000);
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "turn-end"]);
    expect(items[1]).toMatchObject({ outcome: "failed", error: notStartedText });
    await waitUntilGone(agentPids(server, session)[0] as number);
  });

  test("a thread Codex cannot open fails the turn with its text, and the next send starts a thread", async () => {
    const server = await start("codex");
    const client = await connect();
    const session = await codex(client);
    chooseStart("thread-error");
    expect(await turn(client, session, "default")).toBe("error");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "turn-end"]);
    expect(items[1]).toMatchObject({ outcome: "failed", error: threadError });
    expect(storedReference(session)).toBeNull();
    await waitUntilGone(agentPids(server, session)[0] as number);
    expect((await environment(client, session)).get("request")).toBe("thread/start");
  });

  test("crash: the command is cancelled, the message stops streaming, the turn fails, and the next send starts a new process and resumes", async () => {
    const server = await start("codex");
    const client = await connect();
    const session = await codex(client);
    expect(await turn(client, session, "crash")).toBe("error");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "agent", "tool:command", "turn-end"]);
    expect(items[1]).toMatchObject({ text: crashText, streaming: false });
    expect(items[2]).toMatchObject({ status: "cancelled", tool: { command: crashCommand } });
    expect(items[3]).toEqual(
      expect.objectContaining({
        outcome: "failed",
        error: "The agent stopped unexpectedly with exit code 1",
      }),
    );
    expect(await client.client.call("ping", {})).toEqual({});
    await resumed(server, client, session, 2);
  });

  test("exit: the turn ends normally, the exit adds nothing, and the next send starts a new process and resumes", async () => {
    const server = await start("codex");
    const client = await connect();
    const session = await codex(client);
    expect(await turn(client, session, "exit")).toBe("done");
    await waitForCleanExit(server, session);
    await resumed(server, client, session, 2);
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "agent", "user", "agent"]);
    expect(items[1]).toMatchObject({ text: exitText, streaming: false });
    expect(states(client, session)).toEqual(["idle", "working", "done", "working", "done"]);
    expect(server.stderr()).not.toContain(`Dropped an event of session ${session}`);
  });

  test("silent: the turn fails after 30 seconds with the text that Codex did not answer, its process is gone, and the next send resumes", async () => {
    const server = await start("codex");
    const client = await connect();
    const session = await codex(client);
    const from = client.events.length;
    const asked = Date.now();
    await client.client.call("sessions.send", { session, text: "silent" });
    await waitForState(client, session, "error", from, 60_000);
    const took = Date.now() - asked;
    expect(took).toBeGreaterThanOrEqual(29_000);
    expect(took).toBeLessThan(45_000);
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "turn-end"]);
    expect(items[1]).toMatchObject({ outcome: "failed", error: unansweredText });
    await waitUntilGone(agentPids(server, session)[0] as number);
    expect(await client.client.call("ping", {})).toEqual({});
    await resumed(server, client, session, 2);
  }, 120_000);

  test("malformed: the valid text is shown, the turn ends normally, the long line is skipped, and each broken line is logged once", async () => {
    const server = await start("codex");
    const client = await connect();
    const session = await codex(client);
    expect(await turn(client, session, "malformed")).toBe("done");
    const dropped = server
      .stderr()
      .match(new RegExp(`^Dropped an event of session ${session}: .*$`, "gm"));
    expect(dropped?.sort()).toEqual(
      [
        "a line from Codex that is not JSON",
        "a notification from Codex of an unknown type",
        "an item from Codex of an unknown type",
        "an item from Codex that does not match its schema",
        "a delta from Codex for an item that is not open",
        "a response from Codex to a request never sent",
        "a line from Codex over 16 MiB",
      ]
        .map((reason) => `Dropped an event of session ${session}: ${reason}`)
        .sort(),
    );
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "agent"]);
    expect(items[1]).toMatchObject({ text: malformedText, streaming: false });
    expect(rawEntries(session)).toContain("(a line over 16 MiB was left out)");
    expect(await client.client.call("ping", {})).toEqual({});
  });

  test("env: the session's folder, app-server --listen stdio:// only, full access asked for, and no cwd named, on start and on resume", async () => {
    const first = await start("codex", { WHALESHARK_CANARY: "canary-value-4711" });
    let client = await connect();
    const session = await codex(client);
    const started = await environment(client, session);
    expect(started.get("cwd")).toBe(folder);
    expect(started.get("arguments")).toBe("app-server --listen stdio://");
    expect(started.get("request")).toBe("thread/start");
    expect(started.get("fields")).toBe("approvalPolicy, approvalsReviewer, config, sandbox");
    expect(started.get("cwd named")).toBe("false");
    expect(started.get("config named")).toBe("true");
    expect(started.get("approvalPolicy")).toBe("never");
    expect(started.get("sandbox")).toBe("danger-full-access");
    expect(started.get("client")).toBe("whaleshark, Whaleshark");
    expect(started.get("experimental")).toBe("true");
    const names = lastAgentText(await timeline(client, session)).split("\n");
    expect(names).toContain("WHALESHARK_CANARY");
    expect(names).toContain("HOME");
    expect(lastAgentText(await timeline(client, session))).not.toContain("canary-value-4711");
    expect(first.stderr()).not.toContain("canary-value-4711");
    await stop(first);

    const next = await start("codex", { WHALESHARK_CANARY: "canary-value-4711" });
    client = await connect();
    const again = await environment(client, session);
    expect(again.get("request")).toBe("thread/resume");
    expect(again.get("fields")).toBe(
      "approvalPolicy, approvalsReviewer, config, excludeTurns, model, sandbox, threadId",
    );
    expect(again.get("cwd")).toBe(folder);
    expect(again.get("arguments")).toBe("app-server --listen stdio://");
    expect(again.get("cwd named")).toBe("false");
    expect(again.get("config named")).toBe("true");
    expect(again.get("approvalPolicy")).toBe("never");
    expect(again.get("sandbox")).toBe("danger-full-access");
    expect(next.stderr()).not.toContain("canary-value-4711");
  });

  test("flood: memory stays bounded, another connection is served, the text goes on in new items and the output ends truncated", async () => {
    const server = await start("codex", {
      NODE_OPTIONS: `--max-old-space-size=${floodHeapLimitMiB}`,
    });
    const pid = server.child.pid as number;
    const client = await connect();
    const other = await connect();
    const session = await codex(client);
    const before = residentBytes(pid);
    let peak = before;
    let slowestPing = 0;
    const from = client.events.length;
    await client.client.call("sessions.send", { session, text: "flood" });
    while (states(client, session, from).at(-1) !== "done") {
      const sent = Date.now();
      await withTimeout(other.client.call("ping", {}), 5000, "a ping during the flood");
      slowestPing = Math.max(slowestPing, Date.now() - sent);
      peak = Math.max(peak, residentBytes(pid));
      await sleep(50);
    }
    expect(peak - before).toBeLessThan(floodMemoryBound);
    expect(slowestPing).toBeLessThan(2000);
    const items = known(await timeline(client, session));
    checkOrder(items);
    const texts = items.filter((item) => item.kind === "agent");
    expect(texts.length).toBeGreaterThan(1);
    let length = 0;
    for (const item of texts) {
      if (item.kind === "agent") {
        expect(item.streaming).toBe(false);
        length += item.text.length;
      }
    }
    expect(length).toBe(floodBytes);
    const command = commandOf(items.at(-1));
    expect(command.status).toBe("done");
    expect(command.tool.outputTruncated).toBe(true);
    expect(floodOutput().endsWith(command.tool.output ?? "")).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(command))).toBeLessThanOrEqual(maxItemBytes);
  });
});

describe("stop", () => {
  test("slow, stopped, ends as stopped within 6 seconds, sends one interrupt with the turn's id, and the same process serves the next turn", async () => {
    const server = await start("codex");
    const client = await connect();
    const session = await codex(client);
    await slow(client, session);
    const switchMode = () =>
      client.client.call("sessions.setMode", { session, mode: "accept-edits" });
    expect(await refusal(switchMode())).toMatchObject({ code: errorCode.agentUnavailable });
    const from = client.events.length;
    const asked = Date.now();
    expect(await client.client.call("sessions.stop", { session })).toEqual({});
    expect(Date.now() - asked).toBeLessThan(6000);
    expect(states(client, session, from)).toEqual(["stopped"]);
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "agent", "turn-end"]);
    expect(items[1]).toMatchObject({
      streaming: false,
      text: expect.stringMatching(new RegExp(`^${slowStart}`)),
    });
    expect(items[2]).toEqual(expect.objectContaining({ outcome: "stopped" }));
    expect(items[2]).not.toHaveProperty("error");
    const interrupts = sentRequests(session).filter((each) => each.method === "turn/interrupt");
    expect(interrupts).toHaveLength(1);
    expect(interrupts[0]?.params).toEqual({ threadId: storedReference(session), turnId: "turn-1" });
    await switchMode();
    expect((await entityData(client, "session", session)).mode).toBe("accept-edits");

    expect(await turn(client, session, "history")).toBe("done");
    expect(new Set(agentPids(server, session)).size).toBe(1);
  });

  test("deaf, stopped, is closed after 5 seconds, ends as stopped, its process is gone, and the next send starts a new one and resumes", async () => {
    const server = await start("codex");
    const client = await connect();
    const session = await codex(client);
    await slow(client, session, "deaf");
    const asked = Date.now();
    await client.client.call("sessions.stop", { session });
    const took = Date.now() - asked;
    expect(took).toBeGreaterThanOrEqual(4900);
    expect(took).toBeLessThan(6000);
    expect(states(client, session).at(-1)).toBe("stopped");
    expect(server.stderr()).toContain(
      `Closed the agent of session ${session}: it did not end its turn within 5 seconds of the stop`,
    );
    const items = known(await timeline(client, session));
    expect(items[1]).toMatchObject({ kind: "agent", streaming: false });
    expect(items.at(-1)).toEqual(expect.objectContaining({ outcome: "stopped" }));
    await waitUntilGone(agentPids(server, session)[0] as number);
    await resumed(server, client, session, 2);
  });

  test("a stop asked before turn/start has returned sends one interrupt once the id arrives, and the turn ends as stopped", async () => {
    await start("codex");
    const client = await connect();
    const session = await codex(client);
    await client.client.call("sessions.send", { session, text: "late" });
    await vi.waitFor(
      () => {
        expect(sentRequests(session).map((request) => request.method)).toContain("turn/start");
      },
      { timeout: 30_000, interval: 20 },
    );
    const stopped = client.client.call("sessions.stop", { session });
    await client.client.call("ping", {});
    expect(sentRequests(session).map((request) => request.method)).not.toContain("turn/interrupt");
    writeFileSync(join(standInFolder(), releaseFileName), "");
    await stopped;
    expect(states(client, session).at(-1)).toBe("stopped");
    const items = known(await timeline(client, session));
    expect(items.at(-1)).toEqual(expect.objectContaining({ kind: "turn-end", outcome: "stopped" }));
    const interrupts = sentRequests(session).filter((each) => each.method === "turn/interrupt");
    expect(interrupts).toHaveLength(1);
    expect(interrupts[0]?.params).toEqual({ threadId: storedReference(session), turnId: "turn-1" });
  });

  test("a stop sent before Codex has said anything ends the turn as stopped, with no agent message", async () => {
    await start("codex");
    const client = await connect();
    const session = await codex(client);
    const sent = client.client.call("sessions.send", { session, text: "default" });
    const stopped = client.client.call("sessions.stop", { session });
    await sent;
    await stopped;
    expect(states(client, session).at(-1)).toBe("stopped");
    const items = known(await timeline(client, session));
    expect(kinds(items)).not.toContain("agent");
    expect(items.at(-1)).toEqual(expect.objectContaining({ kind: "turn-end", outcome: "stopped" }));
  });

  test("two sessions run slow at once with their own processes, items and seq, and stopping one leaves the other", async () => {
    const server = await start("codex");
    const client = await connect();
    const project = await addProject(client);
    const one = await codex(client, project);
    const two = await codex(client, project);
    await slow(client, one);
    await slow(client, two);
    const [first] = agentPids(server, one);
    const [second] = agentPids(server, two);
    expect(first).not.toBe(second);
    await client.client.call("sessions.stop", { session: one });
    expect(states(client, one).at(-1)).toBe("stopped");
    expect(states(client, two).at(-1)).toBe("working");
    const firstItems = await timeline(client, one);
    const secondItems = await timeline(client, two);
    expect(firstItems.map((item) => item.seq).slice(0, 2)).toEqual([1, 2]);
    expect(secondItems.map((item) => item.seq).slice(0, 2)).toEqual([1, 2]);
    expect(new Set([...firstItems, ...secondItems].map((item) => item.id)).size).toBe(
      firstItems.length + secondItems.length,
    );
    expect(threadFiles()).toHaveLength(2);
    const textOf = async () => lastAgentText(await timeline(client, two));
    const atStop = await textOf();
    await vi.waitFor(async () => expect((await textOf()).length).toBeGreaterThan(atStop.length), {
      timeout: 10_000,
      interval: 50,
    });
    expect(states(client, two).at(-1)).toBe("working");
    await client.client.call("sessions.stop", { session: two });
    expect(states(client, two).at(-1)).toBe("stopped");
  });
});

describe("resume", () => {
  test("a first turn starts a thread, and its id is stored as the reference and never logged", async () => {
    const server = await start("codex");
    const client = await connect();
    const session = await codex(client);
    expect(await environment(client, session)).toSatisfy(
      (fields: Map<string, string>) => fields.get("request") === "thread/start",
    );
    expect(server.stderr()).toContain(`Stored the agent's reference for session ${session}`);
    const reference = storedReference(session);
    expect(reference).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u);
    expect(server.stderr()).not.toContain(reference as string);
    expect(threadFiles()).toEqual([reference]);
  });

  test("exit, then history: one thread, resumed, and the earlier turn counted", async () => {
    const server = await start("codex");
    const client = await connect();
    const session = await codex(client);
    expect(await turn(client, session, "exit")).toBe("done");
    await waitForCleanExit(server, session);
    const reference = storedReference(session);
    expect(await turn(client, session, "history")).toBe("done");
    await waitForSuggestion(client, session);
    expect(lastAgentText(await timeline(client, session))).toBe("Earlier turns: 1");
    expect(storedReference(session)).toBe(reference);
    expect(threadFiles()).toEqual([reference]);
    expect(agentPids(server, session)).toHaveLength(2);
    expect(sentRequests(session).map((request) => request.method)).toEqual([
      "initialize",
      "initialized",
      "model/list",
      "model/list",
      "config/read",
      "thread/start",
      "skills/list",
      "turn/start",
      "thread/sample",
      "initialize",
      "initialized",
      "model/list",
      "model/list",
      "config/read",
      "thread/start",
      "thread/unsubscribe",
      "thread/resume",
      "skills/list",
      "turn/start",
      "thread/sample",
    ]);
  });

  test("a restart, then history: the same thread, and the timeline holds each earlier item once", async () => {
    const first = await start("codex");
    let client = await connect();
    const session = await codex(client);
    expect(await turn(client, session, "exit")).toBe("done");
    await stop(first);
    const reference = storedReference(session);

    const second = await start("codex");
    client = await connect();
    expect(await turn(client, session, "history")).toBe("done");
    expect(storedReference(session)).toBe(reference);
    expect(threadFiles()).toEqual([reference]);
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "agent", "user", "agent"]);
    expect(items[1]).toMatchObject({ text: exitText });
    expect(items[3]).toMatchObject({ text: "Earlier turns: 1" });
    expect(agentPids(second, session)).toHaveLength(1);
  });

  test("a thread Codex does not know: conversation-gone, the turn fails, the reference is cleared, and the next send starts a new thread", async () => {
    const first = await start("codex");
    let client = await connect();
    const session = await codex(client);
    expect(await turn(client, session, "exit")).toBe("done");
    await stop(first);
    const reference = storedReference(session) as string;
    rmSync(join(standInFolder(), "threads", reference));

    const server = await start("codex");
    client = await connect();
    expect(await turn(client, session, "history")).toBe("error");
    expect(known(await timeline(client, session)).at(-1)).toMatchObject({
      kind: "turn-end",
      outcome: "failed",
      error: conversationGoneText,
    });
    expect(server.stderr()).toContain(
      `Cleared the agent's reference for session ${session}: the agent could not find its conversation`,
    );
    expect(server.stderr()).not.toContain(reference);
    expect(storedReference(session)).toBeNull();
    expect(sentRequests(session).filter((request) => request.method === "turn/start")).toHaveLength(
      1,
    );

    const fields = await environment(client, session);
    expect(fields.get("request")).toBe("thread/start");
    expect(storedReference(session)).not.toBe(reference);
    expect(threadFiles()).toEqual([storedReference(session)]);
  });

  test("a thread/resume that fails for another reason fails the turn with Codex's text and keeps the reference", async () => {
    const server = await start("codex");
    const client = await connect();
    const session = await codex(client);
    expect(await turn(client, session, "exit")).toBe("done");
    await waitForCleanExit(server, session);
    const reference = storedReference(session);
    chooseStart("thread-error");
    expect(await turn(client, session, "history")).toBe("error");
    expect(known(await timeline(client, session)).at(-1)).toMatchObject({
      outcome: "failed",
      error: threadError,
    });
    expect(storedReference(session)).toBe(reference);
    await resumed(server, client, session, 3);
  });

  test("after the idle close, which changes nothing in the timeline", async () => {
    const server = await start("codex-idle");
    const client = await connect();
    const session = await codex(client);
    expect(await turn(client, session, "default")).toBe("done");
    const before = await timeline(client, session);
    const [pid] = agentPids(server, session);
    await server.waitForLog(
      new RegExp(`^Closed the agent of session ${session}: it was idle after its turn ended$`, "m"),
      10_000,
    );
    await waitUntilGone(pid as number);
    expect(await timeline(client, session)).toEqual(before);
    expect(states(client, session).at(-1)).toBe("done");
    await resumed(server, client, session, 2);
  });

  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    test(`${signal} during slow: the process ends, the next start records the turn as interrupted, and the next send resumes`, async () => {
      const server = await start("codex");
      const client = await connect();
      const session = await codex(client);
      await slow(client, session);
      const [pid] = agentPids(server, session);
      const asked = Date.now();
      server.child.kill(signal);
      const { code } = await withTimeout(server.exited, 10_000, "the server to exit");
      if (signal === "SIGTERM") {
        expect(code).toBe(0);
        expect(Date.now() - asked).toBeLessThan(5000);
      }
      await waitUntilGone(pid as number);
      const db = new DatabaseSync(join(dataDir, "server.db"), { readOnly: true });
      expect(db.prepare("SELECT state FROM sessions").get()?.state).toBe("working");
      db.close();
      const reference = storedReference(session);
      expect(reference).not.toBeNull();

      const next = await start("codex");
      expect(next.stderr()).toContain(`Recorded the turn of session ${session} as interrupted`);
      const again = await connect();
      expect(
        (await again.client.call("directory.subscribe", {})).entities.find(
          (entity) => entity.kind === "session" && entity.id === session,
        )?.data,
      ).toMatchObject({ state: "stopped" });
      const items = known(await timeline(again, session));
      expect(kinds(items)).toEqual(["user", "agent", "turn-end"]);
      expect(items[1]).toMatchObject({ streaming: false });
      expect(items.at(-1)).toEqual(expect.objectContaining({ outcome: "interrupted" }));
      expect(next.stderr()).not.toContain("Started the agent process");
      await resumed(next, again, session, 1);
    });
  }

  test("a stop of the server closes every Codex process, even one that ignores an interrupt, within 5 seconds", async () => {
    const server = await start("codex");
    const client = await connect();
    const project = await addProject(client);
    const sessions = [await codex(client, project), await codex(client, project)];
    for (const session of sessions) await slow(client, session, "deaf");
    const asked = Date.now();
    await stop(server);
    expect(Date.now() - asked).toBeLessThan(5000);
    for (const session of sessions) {
      await waitUntilGone(agentPids(server, session)[0] as number, 100);
    }
  });
});

describe("the mode Codex would run in", () => {
  test.each([
    ["other-policy", ['"on-request"', '"dangerFullAccess"']],
    ["other-sandbox", ['"never"', '"workspaceWrite"']],
  ] as const)(
    "%s: no turn is sent, and the turn fails naming what Codex would run in",
    async (mode, named) => {
      const server = await start("codex");
      const client = await connect();
      const project = await addProject(client);
      const session = await codex(client, project);
      chooseStart(mode);
      expect(await turn(client, session, "default")).toBe("error");
      const items = known(await timeline(client, session));
      expect(kinds(items)).toEqual(["user", "turn-end"]);
      const end = items[1];
      if (end?.kind !== "turn-end") throw new Error("expected a turn end");
      expect(end).toMatchObject({ outcome: "failed" });
      for (const part of named) expect(end.error).toContain(part);
      expect(end.error).toContain("full access");
      expect(sentRequests(session).map((request) => request.method)).toEqual([
        "initialize",
        "initialized",
        "model/list",
        "model/list",
        "config/read",
        "thread/start",
      ]);
      expect(storedReference(session)).toBeNull();
      await waitUntilGone(agentPids(server, session)[0] as number);

      const { agents } = await client.client.call("agents.list", {});
      expect(agents).toMatchObject([
        {
          id: codexId,
          state: "ready",
          permissionModes: ["ask", "accept-edits", "auto"].map((mode) => ({
            mode,
            enforcedBy: "agent",
          })),
        },
      ]);
      expect(
        await refusal(
          client.client.call("sessions.start", { project, agent: codexId, mode: "full-access" }),
        ),
      ).toMatchObject({ code: errorCode.modeUnavailable });
      expect(await turn(client, session, "exit")).toBe("done");
    },
  );
});

describe("agents.list", () => {
  const codexRow = {
    id: "codex",
    name: "Codex",
    setup: expect.objectContaining({ install: expect.any(Object) }),
    tools: true,
    permissionModes: ["ask", "accept-edits", "auto", "full-access"].map((mode) => ({
      mode,
      enforcedBy: "agent",
    })),
    capabilities: {
      models: true,
      compact: true,
      contextUsage: true,
      limits: true,
      limitStop: true,
      spendReset: true,
      subagents: true,
      stopSubagent: false,
      relayedServers: true,
      steer: true,
      images: true,
      files: true,
      audio: false,
      commands: true,
    },
  };

  async function listed(setup: string) {
    const server = await start(setup);
    const client = await connect();
    return { server, client, agents: (await client.client.call("agents.list", {})).agents };
  }

  test("a ready stand-in is ready, with its version, full-access enforced by the agent, conversation capabilities, HTTP tools, and nothing started", async () => {
    const { server, agents } = await listed("codex");
    expect(agents).toEqual([
      { ...codexRow, state: "ready", version: codexStandInVersion, message: null },
    ]);
    expect(server.stderr()).not.toContain("Started the agent process");
    expect(() => readdirSync(standInFolder())).toThrow();
  });

  test("an old version is outdated, with a message that names both versions", async () => {
    const { agents } = await listed("codex-old");
    expect(agents).toEqual([
      {
        ...codexRow,
        state: "outdated",
        version: oldCodexVersion,
        message: outdatedMessage(oldCodexVersion, "0.177.1"),
      },
    ]);
    expect(agents[0]?.message).toMatch(/0\.170\.0.*0\.177\.1.*Update Codex/);
  });

  test("a program that is not installed is missing", async () => {
    const { agents } = await listed("codex-missing");
    expect(agents).toEqual([
      { ...codexRow, state: "missing", version: null, message: missingMessage },
    ]);
  });

  test("a version that cannot be read is unknown", async () => {
    const { agents } = await listed("codex-unreadable");
    expect(agents).toEqual([
      { ...codexRow, state: "unknown", version: null, message: unreadableVersionMessage },
    ]);
  });

  test("a version that never answers is unknown after 10 seconds, and the server goes on", async () => {
    const server = await start("codex-hanging-version");
    const client = await connect();
    const asked = Date.now();
    const { agents } = await client.client.call("agents.list", {});
    const took = Date.now() - asked;
    expect(took).toBeGreaterThanOrEqual(8_000);
    expect(took).toBeLessThan(20_000);
    expect(agents).toEqual([
      { ...codexRow, state: "unknown", version: null, message: unreadableVersionMessage },
    ]);
    expect(await client.client.call("ping", {})).toEqual({});
    expect(server.stderr()).not.toContain("Started the agent process");
  });

  test("a signed-out user is signed-out, with a message that says to sign in", async () => {
    const { agents } = await listed("codex-signed-out");
    expect(agents).toEqual([
      {
        ...codexRow,
        state: "signed-out",
        version: codexStandInVersion,
        message: signedOutMessage,
      },
    ]);
    expect(signedOutMessage).toMatch(/sign in to Codex/i);
  });

  test("a status that never answers is unknown after 10 seconds, and the server goes on", async () => {
    const server = await start("codex-hanging-status");
    const client = await connect();
    const asked = Date.now();
    const { agents } = await client.client.call("agents.list", {});
    const took = Date.now() - asked;
    expect(took).toBeGreaterThanOrEqual(8_000);
    expect(took).toBeLessThan(20_000);
    expect(agents).toEqual([
      {
        ...codexRow,
        state: "unknown",
        version: codexStandInVersion,
        message: unreadableStatusMessage,
      },
    ]);
    expect(server.stderr()).not.toContain("did not finish within");
    expect(await client.client.call("ping", {})).toEqual({});
  });

  test.each(["codex", "codex-signed-out", "codex-hanging-status"])(
    "%s: what login status prints is in no reply and no log",
    async (setup) => {
      const { server, client } = await listed(setup);
      const reply = JSON.stringify(await client.client.call("agents.list", {}));
      if (setup === "codex") {
        const session = await codex(client);
        expect(await turn(client, session, "default")).toBe("done");
      }
      const secrets = [loginStatusText, "stand-in-secret@example.com"];
      const logged = [server.stderr(), server.stdout()];
      try {
        logged.push(readFileSync(join(dataDir, "logs", "agents.log"), "utf8"));
      } catch {
        expect(setup).not.toBe("codex");
      }
      for (const secret of secrets) {
        expect(reply).not.toContain(secret);
        for (const text of logged) expect(text).not.toContain(secret);
      }
    },
    60_000,
  );
});

describe("starting a session with Codex that is not ready", () => {
  test.each([
    ["codex-signed-out", signedOutMessage],
    ["codex-missing", missingMessage],
  ])("%s: agent_unavailable with the check's message, and no session", async (setup, message) => {
    await start(setup);
    const client = await connect();
    const project = await addProject(client);
    expect(
      await refusal(client.client.call("sessions.start", { project, agent: codexId })),
    ).toEqual({ code: errorCode.agentUnavailable, message });
    const snapshot = await client.client.call("directory.subscribe", {});
    expect(snapshot.entities.filter((entity) => entity.kind === "session")).toEqual([]);
  });

  test("a program installed after the first check is ready once the check is no longer kept, and starts", async () => {
    await start("codex-installed-later-short-cache");
    const client = await connect();
    expect((await client.client.call("agents.list", {})).agents[0]).toMatchObject({
      state: "missing",
      message: missingMessage,
    });
    writeFileSync(programChangedFile(dataDir), "");
    await vi.waitFor(
      async () => {
        const { agents } = await client.client.call("agents.list", {});
        expect(agents[0]).toMatchObject({ id: "codex", state: "ready" });
      },
      { timeout: 10_000, interval: 50 },
    );
    const session = await codex(client);
    expect(await turn(client, session, "exit")).toBe("done");
  });
});

describe("a program that cannot run after the session started", () => {
  test("not installed: the turn fails with the text, nothing is started, and the session is error", async () => {
    const server = await start("codex-missing-later");
    const client = await connect();
    const session = await codex(client);
    writeFileSync(programChangedFile(dataDir), "");
    expect(await turn(client, session, "default")).toBe("error");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "turn-end"]);
    expect(items[1]).toMatchObject({ outcome: "failed", error: notInstalledText });
    expect(server.stderr()).not.toContain("Started the agent process");
    expect(server.stderr()).not.toContain("Starting Codex");
    expect(await client.client.call("ping", {})).toEqual({});
  });

  test("too old: the turn fails with a text that names both versions", async () => {
    const server = await start("codex-old-later");
    const client = await connect();
    const session = await codex(client);
    writeFileSync(programChangedFile(dataDir), "");
    expect(await turn(client, session, "default")).toBe("error");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "turn-end"]);
    expect(items[1]).toMatchObject({
      outcome: "failed",
      error: tooOldText(oldCodexVersion, "0.177.1"),
    });
    expect(items[1]).toMatchObject({
      error: expect.stringMatching(/0\.170\.0.*0\.177\.1.*Update Codex/),
    });
    expect(server.stderr()).not.toContain("Started the agent process");
  });

  test("an unreadable version: the turn fails with a text that says so", async () => {
    const server = await start("codex-unreadable-later");
    const client = await connect();
    const session = await codex(client);
    writeFileSync(programChangedFile(dataDir), "");
    expect(await turn(client, session, "default")).toBe("error");
    expect(known(await timeline(client, session))[1]).toMatchObject({
      outcome: "failed",
      error: unreadableVersionText,
    });
    expect(server.stderr()).not.toContain("Started the agent process");
  });

  test("a version that hangs: the turn fails after at most 10 seconds with the same text", async () => {
    const server = await start("codex-hanging-version-later");
    const client = await connect();
    const session = await codex(client);
    writeFileSync(programChangedFile(dataDir), "");
    const asked = Date.now();
    expect(await turn(client, session, "default")).toBe("error");
    const took = Date.now() - asked;
    expect(took).toBeGreaterThanOrEqual(9_000);
    expect(took).toBeLessThan(20_000);
    expect(known(await timeline(client, session))[1]).toMatchObject({
      outcome: "failed",
      error: unreadableVersionText,
    });
    expect(server.stderr()).not.toContain("Started the agent process");
  });
});

describe("trust", () => {
  test("an untrusted project fails the open with the untrusted text, and no process starts", async () => {
    const server = await start("codex");
    const client = await connect();
    const project = await addProject(client, "untrusted");
    const session = await codex(client, project);
    expect(await turn(client, session, "default")).toBe("error");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "turn-end"]);
    expect(items[1]).toMatchObject({ outcome: "failed", error: untrustedText });
    expect(await client.client.call("sessions.commands", { session })).toEqual({
      known: true,
      commands: [],
    });
    expect(server.stderr()).not.toContain("Started the agent process");
    expect(server.stderr()).not.toContain("Starting Codex");
    expect(() => readdirSync(standInFolder())).toThrow();
  });

  test("a project answered not trusted fails the turn the same way, and starts no process", async () => {
    const server = await start("codex");
    const client = await connect();
    const project = await addProject(client, "ask");
    const session = await codex(client, project);
    await client.client.call("sessions.send", { session, text: "default" });
    const [request] = await waitForOpenRequests(client, session);
    expect(request?.details.kind).toBe("trust");
    await client.client.call("sessions.answer", {
      session,
      request: request?.request as string,
      answer: { kind: "trust", trusted: false },
    });
    await waitForState(client, session, "error");
    expect((await entityData(client, "project", project)).trust).toBe("untrusted");
    expect(known(await timeline(client, session)).at(-1)).toMatchObject({
      outcome: "failed",
      error: untrustedText,
    });
    expect(server.stderr()).not.toContain("Started the agent process");
  });
});

describe("Codex conversations", () => {
  const ready = async () => {
    const server = await start("codex");
    const client = await connect();
    const session = await codex(client);
    return { server, client, session };
  };
  const queue = async (client: ProtocolClient, session: string) =>
    (await client.client.call("sessions.queue", { session })).entries;
  const waitForSteers = async (count: number) => {
    await vi.waitFor(
      () => expect(readFileSync(join(standInFolder(), "steers"), "utf8")).toHaveLength(count),
      { timeout: 10000 },
    );
  };
  function step(n: number) {
    writeFileSync(join(standInFolder(), "step-" + n), "");
  }
  test("withdrawing trust hides skills immediately and keeps the running turn's steer", async () => {
    await start("codex");
    const client = await connect();
    const project = await addProject(client);
    const session = await codex(client, project);
    await client.client.call("sessions.send", { session, text: "steer" });
    const commands = async () =>
      (await client.client.call("sessions.commands", { session })).commands;
    await vi.waitFor(async () => expect(await commands()).toMatchObject([{ name: "example" }]), {
      timeout: 10000,
    });
    await client.client.call("projects.setTrust", { project, trust: "untrusted" });
    expect(await commands()).toEqual([]);
    await client.client.call("sessions.send", { session, text: "/example", delivery: "steer" });
    await waitForSteers(1);
    step(1);
    step(2);
    await waitForState(client, session, "done");
    expect(lastAgentText(await timeline(client, session))).toContain("skill example");
    expect(await commands()).toEqual([]);
    const reference = storedReference(session);
    expect(await turn(client, session, "mode")).toBe("error");
    expect(known(await timeline(client, session)).at(-1)).toMatchObject({ error: untrustedText });
    await client.client.call("projects.setTrust", { project, trust: "trusted" });
    expect(await turn(client, session, "mode")).toBe("done");
    expect(sentRequests(session).find((m) => m.method === "thread/resume")?.params).toMatchObject({
      threadId: reference,
      excludeTurns: true,
    });
  });
  test("two identical steers are taken once each at successive tools in the same turn", async () => {
    const { client, session } = await ready();
    await client.client.call("sessions.send", { session, text: "steer" });
    for (let i = 0; i < 2; i++)
      await client.client.call("sessions.send", { session, delivery: "steer", text: "same" });
    await waitForSteers(1);
    const first = sentRequests(session).find((c) => c.method === "turn/steer");
    expect(
      rawEntries(session).some((line) =>
        line.startsWith('{"id":' + String(first?.id) + ',"result":'),
      ),
    ).toBe(false);
    expect(await queue(client, session)).toHaveLength(2);
    step(1);
    await vi.waitFor(async () => expect(await queue(client, session)).toHaveLength(1), {
      timeout: 10000,
    });
    await waitForSteers(2);
    step(2);
    await waitForState(client, session, "done");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual([
      "user",
      "tool:command",
      "user",
      "agent",
      "tool:command",
      "user",
      "agent",
    ]);
    expect(await queue(client, session)).toEqual([]);
    const calls = sentRequests(session).filter((call) => call.method?.startsWith("turn/"));
    expect(new Set(calls.map((call) => call.params?.clientUserMessageId)).size).toBe(3);
    expect(calls.filter((call) => call.method === "turn/start")).toHaveLength(1);
    const replies = rawEntries(session)
      .filter((line) => line.startsWith("{"))
      .map(
        (line) =>
          JSON.parse(line) as {
            id?: unknown;
            method?: string;
            params?: { item?: { clientId?: string } };
          },
      );
    for (const call of calls.filter((c) => c.method === "turn/steer")) {
      const receipt = replies.findIndex(
        (r) =>
          r.method === "item/started" &&
          r.params?.item?.clientId === call.params?.clientUserMessageId,
      );
      expect(receipt).toBeGreaterThan(-1);
      expect(replies.findIndex((r) => r.id === call.id)).toBeGreaterThan(receipt);
    }
  });
  test.each(["stop", "hang-steer", "restart"])(
    "%s with a steer still pending leaves a follow-up without starting it",
    async (mode) => {
      const { server, client, session } = await ready();
      if (mode === "hang-steer") chooseStart("hang-steer");
      await client.client.call("sessions.send", { session, text: "steer-drop" });
      await client.client.call("sessions.send", { session, text: "pending", delivery: "steer" });
      await waitForSteers(1);
      let current = client;
      if (mode === "restart") {
        await stop(server);
        await start("codex");
        current = await connect();
      } else await client.client.call("sessions.stop", { session });
      expect((await entityData(current, "session", session)).state).toBe("stopped");
      expect(await queue(current, session)).toEqual([
        expect.objectContaining({ kind: "follow-up", text: "pending" }),
      ]);
      expect(kinds(known(await timeline(current, session)))).toEqual([
        "user",
        "tool:command",
        "turn-end",
      ]);
      expect(sentRequests(session).filter((call) => call.method === "turn/start")).toHaveLength(1);
    },
  );
  test("a refusal drains at done only, with the uploaded file still attached", async () => {
    const { client, session } = await ready();
    const file = (await client.client.upload({ name: "kept.txt", bytes: Buffer.from("notes") }))
      .attachment;
    await client.client.call("sessions.send", { session, text: "steer-refuse" });
    await client.client.call("sessions.send", {
      session,
      text: "look",
      delivery: "steer",
      attachments: [file.id],
    });
    await waitForSteers(1);
    step(1);
    step(2);
    await vi.waitFor(
      async () => expect(lastAgentText(await timeline(client, session))).toContain(file.id),
      { timeout: 10000 },
    );
    const calls = sentRequests(session).filter(
      (call) => call.method === "turn/start" || call.method === "turn/steer",
    );
    expect(calls.map((c) => c.method)).toEqual(["turn/start", "turn/steer", "turn/start"]);
    expect(calls[2]?.params?.input).toEqual(calls[1]?.params?.input);
  });
  test("one listing process for two calls, two pages and no thread", async () => {
    const { client } = await ready();
    const list = () => client.client.call("agents.models", { agent: codexId });
    const first = await list();
    expect(await list()).toEqual(first);
    expect(first.models.map((m) => m.id)).toEqual([standInModel, "small", "large"]);
    expect(first.models[1]).toMatchObject({ thinkingLevels: [], defaultThinkingLevel: null });
    const record = JSON.parse(readFileSync(join(standInFolder(), "listings"), "utf8")) as {
      pid: number;
      folder: string;
    };
    await waitUntilGone(record.pid);
    expect(() => readdirSync(record.folder)).toThrow();
    expect(threadFiles()).toEqual([]);
  });
  test("starts high, switches to no levels, resets the default on resume and limits a reroute to one turn", async () => {
    const server = await start("codex");
    let client = await connect();
    const project = await addProject(client);
    const {
      session: { id: session },
    } = await client.client.call("sessions.start", {
      agent: codexId,
      project,
      model: "large",
      thinkingLevel: "high",
    });
    const models = async (text: string, model: string) => {
      expect(await turn(client, session, "models")).toBe("done");
      expect(known(await timeline(client, session)).at(-1)).toMatchObject({
        kind: "agent",
        text,
        model,
      });
    };
    await models("large high", "large");
    await client.client.call("sessions.setModel", { session, model: "small", thinkingLevel: null });
    await models("small none", "small");
    await client.client.call("sessions.setModel", { session, model: null, thinkingLevel: null });
    await models(standInModel + " medium", standInModel);
    await turn(client, session, "reroute");
    expect(known(await timeline(client, session)).at(-1)).toMatchObject({ model: "large" });
    await models(standInModel + " medium", standInModel);
    await stop(server);
    await start("codex");
    client = await connect();
    await models(standInModel + " medium", standInModel);
    expect(
      sentRequests(session).find((call) => call.method === "thread/resume")?.params,
    ).toMatchObject({ model: standInModel, excludeTurns: true });
  });
  test.each(["default", "live-model", "refuse-model"] as const)(
    "switches an active turn only on confirmation (%s)",
    async (mode) => {
      const { client, session } = await ready();
      if (mode !== "default") chooseStart(mode);
      await client.client.call("sessions.send", { session, text: "steer" });
      await client.client.call("sessions.send", { session, text: "reply", delivery: "steer" });
      await waitForSteers(1);
      const change = client.client.call("sessions.setModel", {
        session,
        model: "large",
        thinkingLevel: "high",
      });
      if (mode === "refuse-model")
        expect(await refusal(change)).toMatchObject({ code: errorCode.modelUnavailable });
      else await change;
      const live = sentRequests(session).find((call) => call.method === "turn/settings/update");
      const steer = sentRequests(session).find((call) => call.method === "turn/steer");
      expect(live?.params).toEqual({
        threadId: steer?.params?.threadId,
        turnId: steer?.params?.expectedTurnId,
        model: "large",
        effort: "high",
      });
      step(1);
      step(2);
      await waitForState(client, session, "done");
      expect(
        known(await timeline(client, session)).find((item) => item.kind === "agent"),
      ).toMatchObject({ model: mode === "live-model" ? "large" : standInModel });
      expect(await turn(client, session, "models")).toBe("done");
      expect(lastAgentText(await timeline(client, session))).toBe(
        mode === "refuse-model" ? standInModel + " medium" : "large high",
      );
    },
  );
  test("does not retry a disabled live switch on a later turn", async () => {
    const { client, session } = await ready();
    await client.client.call("sessions.send", { session, text: "steer" });
    await client.client.call("sessions.send", { session, text: "reply", delivery: "steer" });
    await waitForSteers(1);
    await client.client.call("sessions.setModel", {
      session,
      model: "large",
      thinkingLevel: "low",
    });
    await client.client.call("sessions.stop", { session });
    const [entry] = await queue(client, session);
    await client.client.call("sessions.unqueue", { session, entry: entry!.id });
    await client.client.call("sessions.send", { session, text: "steer" });
    await client.client.call("sessions.send", { session, text: "other", delivery: "steer" });
    await waitForSteers(2);
    await client.client.call("sessions.setModel", {
      session,
      model: "large",
      thinkingLevel: "high",
    });
    expect(sentRequests(session).filter((c) => c.method === "turn/settings/update")).toHaveLength(
      1,
    );
    step(1);
    step(2);
    await waitForState(client, session, "done");
  });
  test.each(["normal", "early-compact", "fail-compact", "reject-compact", "stop-compact"] as const)(
    "manual compaction (%s) runs without a user turn",
    async (mode) => {
      const { client, session } = await ready();
      if (mode !== "normal") chooseStart(mode);
      expect(await turn(client, session, "usage")).toBe("done");
      const from = client.events.length;
      const previous = (await timeline(client, session)).length;
      const sent = sentRequests(session).length;
      await client.client.call("sessions.compact", { session });
      const failed = mode === "fail-compact" || mode === "reject-compact";
      if (mode === "stop-compact") {
        await vi.waitFor(
          async () =>
            expect(known(await timeline(client, session))[previous]).toMatchObject({
              status: "running",
            }),
          { timeout: 10000 },
        );
        await client.client.call("sessions.send", { session, text: "pending", delivery: "steer" });
        await client.client.call("sessions.stop", { session });
        expect(await queue(client, session)).toMatchObject([{ kind: "follow-up" }]);
      }
      await waitForState(
        client,
        session,
        failed ? "error" : mode === "stop-compact" ? "stopped" : "done",
        from,
      );
      const items = known(await timeline(client, session)).slice(previous);
      expect(items.filter((item) => item.kind === "compaction")).toHaveLength(1);
      expect(items[0]).toMatchObject({
        kind: "compaction",
        trigger: "manual",
        ...(failed
          ? { status: "failed", error: "Cannot compact" }
          : mode === "stop-compact"
            ? { status: "cancelled" }
            : { status: "done", tokensBefore: 2000, tokensAfter: 120 }),
      });
      expect(
        sentRequests(session)
          .slice(sent)
          .filter((call) => call.method?.startsWith("turn/") && call.method !== "turn/interrupt"),
      ).toEqual([]);
    },
  );
  test("usage flushes the latest sample at settlement and skills refresh and run by exact name", async () => {
    const { client, session } = await ready();
    await turn(client, session, "usage");
    expect((await entityData(client, "session", session)).context).toEqual({
      used: 50,
      limit: 4096,
    });
    const names = async () =>
      (await client.client.call("sessions.commands", { session })).commands.map((c) => c.name);
    expect(await names()).toEqual(["example"]);
    await turn(client, session, "skills");
    await vi.waitFor(async () => expect(await names()).toEqual(["example", "changed"]), {
      timeout: 10000,
    });
    await turn(client, session, "/changed @notes");
    expect(lastAgentText(await timeline(client, session))).toBe(
      `$changed @notes\nskill changed ${join(folder, "changed", "SKILL.md")}`,
    );
  });
  test("look receives stored paths in order on a start and an image alone on a steer", async () => {
    const { client, session } = await ready();
    const upload = async (name: string, bytes: Buffer) =>
      (await client.client.upload({ name, bytes })).attachment.id;
    const png = Buffer.from("89504e470d0a1a0a0000", "hex");
    const first = await upload("one.png", png);
    const second = await upload("two.png", png);
    const file = await upload("memo.txt", Buffer.from("note"));
    await client.client.call("sessions.send", {
      session,
      text: "look @note",
      attachments: [first, file, second],
    });
    await waitForState(client, session, "done");
    const lines = lastAgentText(await timeline(client, session)).split("\n");
    expect(lines[0]).toBe("look @note");
    expect(lines[1]).toContain("Attached file: " + join(dataDir, "attachments", file));
    expect(lines[2]).toContain(first);
    expect(lines[3]).toContain(second);
    const next = await upload("next.png", png);
    const from = client.events.length;
    await client.client.call("sessions.send", { session, text: "steer" });
    await client.client.call("sessions.send", {
      session,
      text: "",
      delivery: "steer",
      attachments: [next],
    });
    await waitForSteers(1);
    step(1);
    step(2);
    await waitForState(client, session, "done", from);
    expect(lastAgentText(await timeline(client, session))).toContain(next);
    expect(
      sentRequests(session).find((call) => call.method === "turn/steer")?.params?.input,
    ).toEqual([{ type: "localImage", path: expect.stringContaining(next) }]);
  });
});
describe("Codex requests", () => {
  async function setup(
    mode: "ask" | "auto" | "accept-edits" | "full-access" = "ask",
    startup?: StartMode,
  ) {
    const server = await start("codex");
    const client = await connect();
    const project = await addProject(client);
    const session = await startSession(client, codexId, project, mode);
    if (startup) chooseStart(startup);
    const send = async (text: string, count = 1) => {
      await client.client.call("sessions.send", { session, text });
      return waitForOpenRequests(client, session, count);
    };
    const answer = (request: string, choice: string, peer = client) =>
      peer.client.call("sessions.answer", {
        session,
        request,
        answer: { kind: "approval", choice },
      });
    const items = async () => known(await timeline(client, session));
    const modes = async () =>
      (await client.client.call("agents.list", {})).agents[0]?.permissionModes?.map((m) => m.mode);
    return { server, client, session, send, answer, items, modes, project };
  }

  test("a prompt in full access survives a reconnect and an invalid choice, then commits once", async () => {
    const { client, session, send, answer } = await setup("full-access");
    const [prompt] = await send("approval");
    expect(prompt?.details).toMatchObject({
      kind: "approval",
      subject: { kind: "command", command: approvalCommand },
    });
    const request = prompt!.request;
    expect(await refusal(answer(request, "wrong"))).toMatchObject({
      code: errorCode.invalidParams,
    });
    client.close();
    const first = await connect();
    const second = await connect();
    expect((await waitForOpenRequests(first, session))[0]?.request).toBe(request);
    const results = await Promise.allSettled([
      answer(request, "deny", first),
      answer(request, "deny", second),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")).toMatchObject({
      reason: { failure: { code: errorCode.requestClosed } },
    });
    await waitForState(first, session, "done");
    const items = known(await timeline(first, session));
    expect(commandOf(items[1]).status).toBe("declined");
    expect(lastAgentText(items)).toBe("The command was declined");
    expect(sentRequests(session).filter((m) => m.id === "ask-1")).toHaveLength(1);
  });

  test("agent exit cancels the prompt without sending a decision", async () => {
    const { server, client, session, send, items } = await setup();
    await send("ask");
    process.kill(agentPids(server, session)[0]!, "SIGTERM");
    await waitForState(client, session, "error");
    expect((await items()).find((i) => i.kind === "request")).toMatchObject({
      outcome: "cancelled",
    });
    expect(sentRequests(session).some((m) => m.id === "ask-1")).toBe(false);
  });
  test("switching after a resume keeps the setup and every user's configuration byte", async () => {
    const { client, session, server } = await setup("ask");
    const config = join(home, ".codex");
    mkdirSync(config, { recursive: true });
    writeFileSync(join(config, "config.toml"), "sentinel");
    await turn(client, session, "mode");
    await stop(server);
    await start("codex");
    const next = await connect();
    await turn(next, session, "mode");
    await next.client.call("sessions.setMode", { session, mode: "accept-edits" });
    expect(await turn(next, session, "mode")).toBe("done");
    expect(
      sentRequests(session).findLast((request) => request.method === "turn/start")?.params,
    ).toMatchObject({ sandboxPolicy: { type: "workspaceWrite" } });
    expect(readdirSync(config)).toEqual(["config.toml"]);
    expect(readFileSync(join(config, "config.toml"), "utf8")).toBe("sentinel");
  });

  test("a legacy approval receives the unsupported-method error", async () => {
    const { server, client, session, items } = await setup();
    expect(await turn(client, session, "unsupported")).toBe("done");
    expect(JSON.parse(lastAgentText(await items()))).toMatchObject({ code: -32601 });
    expect(server.stderr()).toContain("a request from Codex, which was refused");
  });

  test("a live switch leaves the approval open and a later switch preserves the thread and model", async () => {
    const { client, session, send, answer, items } = await setup();
    const [prompt] = await send("ask");
    const change = () => client.client.call("sessions.setMode", { session, mode: "accept-edits" });
    expect(await refusal(change())).toEqual({
      code: errorCode.agentUnavailable,
      message: expect.stringContaining("Codex cannot change permissions during a turn."),
    });
    await answer(prompt!.request, "allow-once");
    await waitForState(client, session, "done");
    expect(commandOf((await items())[1]).status).toBe("done");
    const reference = storedReference(session);
    await Promise.all([
      change(),
      client.client.call("sessions.setModel", { session, model: "large", thinkingLevel: "high" }),
    ]);
    expect(await turn(client, session, "mode")).toBe("done");
    expect(JSON.parse(lastAgentText(await items()))).toMatchObject({
      thread: { approvalsReviewer: "user", sandbox: "read-only" },
      turn: {
        approvalPolicy: "on-request",
        model: "large",
        effort: "high",
        sandboxPolicy: {
          type: "workspaceWrite",
          writableRoots: [],
          excludeSlashTmp: true,
          excludeTmpdirEnvVar: true,
          networkAccess: false,
        },
      },
    });
    const notification = rawEntries(session).find((line) =>
      line.includes('"method":"thread/settings/updated"'),
    );
    expect(JSON.parse(notification!)).toMatchObject({
      params: {
        threadSettings: {
          collaborationMode: { mode: "default", settings: { model: expect.any(String) } },
          cwd: folder,
          model: expect.any(String),
          modelProvider: "openai",
        },
      },
    });
    expect(storedReference(session)).toBe(reference);
    await client.client.call("sessions.setMode", { session, mode: "full-access" });
    expect(await turn(client, session, "ask")).toBe("done");
    expect((await items()).filter((i) => i.kind === "request")).toHaveLength(1);
    expect(lastAgentText(await items())).toBe("accept");
  });

  test.each(["mode-refused", "mode-fallback"] as const)(
    "%s narrows ask before input",
    async (startup) => {
      const { client, session, modes } = await setup("ask", startup);
      expect(await turn(client, session, "ask")).toBe("error");
      expect(sentRequests(session).some((m) => m.method === "turn/start")).toBe(false);
      expect(await modes()).toEqual(["accept-edits", "auto", "full-access"]);
      expect(
        await refusal(client.client.call("sessions.setMode", { session, mode: "ask" })),
      ).toMatchObject({ code: errorCode.modeUnavailable });
    },
  );
  test.each(["switch-refused", "switch-fallback", "switch-exit"] as const)(
    "%s leaves the stored choice alone",
    async (startup) => {
      const { client, session, modes } = await setup("ask", startup);
      expect(await turn(client, session, "mode")).toBe("done");
      expect(
        await refusal(client.client.call("sessions.setMode", { session, mode: "auto" })),
      ).toMatchObject({
        code: startup === "switch-exit" ? errorCode.agentUnavailable : errorCode.modeUnavailable,
      });
      expect((await entityData(client, "session", session)).mode).toBe("ask");
      expect((await modes())?.includes("auto")).toBe(startup === "switch-exit");
    },
  );
  test.each(["accept-edits", "full-access"] as const)(
    "a sandbox error in %s only narrows a sandboxed mode",
    async (mode) => {
      const { client, session, items, modes } = await setup(mode);
      expect(await turn(client, session, "sandbox-fail")).toBe("error");
      expect((await items()).at(-1)).toMatchObject({ error: "The sandbox failed" });
      expect((await modes())?.includes(mode)).toBe(mode === "full-access");
    },
  );
  test("a stop interrupts without a decision, and shutdown cancels a second request before resume", async () => {
    const { client, session, server, send, items } = await setup();
    await send("ask");
    await client.client.call("sessions.stop", { session });
    await waitForState(client, session, "stopped");
    expect((await items()).find((i) => i.kind === "request")).toMatchObject({
      outcome: "cancelled",
    });
    expect(sentRequests(session).some((m) => m.method === "turn/interrupt")).toBe(true);
    await send("ask");
    const reference = storedReference(session);
    await stop(server);
    await start("codex");
    const next = await connect();
    expect(
      known(await timeline(next, session))
        .filter((i) => i.kind === "request")
        .map((i) => i.outcome),
    ).toEqual(["cancelled", "cancelled"]);
    expect(sentRequests(session).filter((m) => String(m.id).startsWith("ask-"))).toEqual([]);
    await next.client.call("sessions.setMode", { session, mode: "auto" });
    expect(await turn(next, session, "reviewed")).toBe("done");
    const resumed = known(await timeline(next, session));
    expect(resumed.at(-2)).toMatchObject({ kind: "tool", status: "declined" });
    expect(lastAgentText(resumed)).toContain("Automatic review");
    expect(sentRequests(session).find((m) => m.method === "thread/resume")?.params).toMatchObject({
      threadId: reference,
      approvalsReviewer: "auto_review",
      excludeTurns: true,
    });
  });

  test.each([
    ["ask-edit", "allow-session"],
    ["approval", "allow-once"],
  ])("the stand-in completes an accepted %s", async (script, choice) => {
    const { client, session, send, answer, items } = await setup();
    const [prompt] = await send(script);
    await answer(prompt!.request, choice);
    await waitForState(client, session, "done");
    const timeline = await items();
    expect(timeline[1]).toMatchObject({ kind: "tool", status: "done" });
    if (script === "approval") expect(lastAgentText(timeline)).toBe(approvalAllowedText);
  });

  test("a declined edit shows the file and no command output", async () => {
    const { client, session, send, answer, items } = await setup();
    const [prompt] = await send("ask-edit");
    expect(prompt?.details).toMatchObject({
      title: "Edit files",
      subject: { kind: "edit", changes: [{ path: "example.txt" }] },
    });
    await answer(prompt!.request, "deny");
    await waitForState(client, session, "done");
    const tool = (await items())[1];
    expect(tool).toMatchObject({ status: "declined", tool: { kind: "edit" } });
    expect(tool).not.toHaveProperty("tool.output");
  });

  test("two commands can be answered in reverse order", async () => {
    const { client, session, send, answer, items } = await setup();
    const [one, two] = await send("ask-twice", 2);
    await answer(two!.request, "allow-once");
    await vi.waitFor(
      async () =>
        expect((await items()).filter((i) => i.kind === "tool").map((i) => i.status)).toEqual([
          "running",
          "done",
        ]),
      { timeout: 10000 },
    );
    await answer(one!.request, "deny");
    await waitForState(client, session, "done");
    expect((await items()).filter((i) => i.kind === "tool").map((i) => i.status)).toEqual([
      "declined",
      "done",
    ]);
  });

  test("early duplicate and same-item requests keep numeric and string ids separate", async () => {
    const { client, session, send, answer, items } = await setup();
    const [one, two] = await send("early-ask", 2);
    await answer(two!.request, "allow-once");
    await answer(one!.request, "deny");
    await waitForState(client, session, "done");
    expect(JSON.parse(lastAgentText(await items()))).toEqual([
      { result: { decision: "decline" } },
      { result: { decision: "accept" } },
    ]);
    expect((await items()).filter((i) => i.kind === "request")).toHaveLength(2);
  });

  test("the seventeenth early call ends the process without any grant", async () => {
    const { client, session, items, server } = await setup();
    expect(await turn(client, session, "overflow-ask")).toBe("error");
    expect((await items()).at(-1)).toMatchObject({ error: expect.stringContaining("16") });
    await waitUntilGone(agentPids(server, session)[0]!);
  });

  test.each(["ask-session", "ask-permissions"])(
    "%s grants only the session scope",
    async (script) => {
      const { client, session, send, answer, items } = await setup();
      const [prompt] = await send(script);
      await answer(prompt!.request, "allow-session");
      await waitForState(client, session, "done");
      const text = lastAgentText(await items());
      if (script === "ask-session") expect(text).toBe("acceptForSession");
      else
        expect(JSON.parse(text)).toEqual({
          permissions: { network: { enabled: true }, fileSystem: { write: [folder] } },
          scope: "session",
        });
    },
  );

  test("non-blocking questions carry chosen and written answers", async () => {
    const { client, session, send, items } = await setup();
    const [prompt] = await send("question");
    await client.client.call("sessions.answer", {
      session,
      request: prompt!.request,
      answer: {
        kind: "question",
        answers: [
          { chosen: ["Blue"], written: null },
          { chosen: [], written: "Here" },
        ],
      },
    });
    await waitForState(client, session, "done");
    expect(JSON.parse(lastAgentText(await items()))).toEqual({
      answers: { colour: { answers: ["Blue"] }, note: { answers: ["Here"] } },
    });
  });
  test.each(["withdraw", "question-timeout"])(
    "%s closes the request without a reply",
    async (script) => {
      const { client, session, send, items } = await setup();
      await send(script);
      writeFileSync(join(standInFolder(), releaseFileName), "");
      await waitForState(client, session, "done");
      expect((await items()).find((i) => i.kind === "request")).toMatchObject({
        outcome: "cancelled",
      });
      expect(sentRequests(session).some((m) => m.id === "withdrawn")).toBe(false);
    },
  );
  test("only an active child asks on its parent", async () => {
    const { client, session, send, answer, items } = await setup("auto");
    const [prompt] = await send("subagent-ask");
    const starts = readFileSync(join(standInFolder(), "child-starts"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(starts).toContainEqual(
      expect.objectContaining({
        method: "thread/started",
        params: expect.objectContaining({
          thread: expect.objectContaining({
            id: "child",
            cliVersion: expect.any(String),
            createdAt: expect.any(Number),
            updatedAt: expect.any(Number),
            modelProvider: "openai",
            projectId: null,
            cwd: folder,
            sessionId: expect.any(String),
            preview: "",
            ephemeral: false,
            parentThreadId: expect.any(String),
            source: {
              subAgent: {
                thread_spawn: {
                  parent_thread_id: expect.any(String),
                  depth: 1,
                  agent_role: "explorer",
                  agent_nickname: null,
                  agent_path: null,
                },
              },
            },
            status: expect.anything(),
            turns: [],
          }),
        }),
      }),
    );
    expect(starts).toContainEqual(
      expect.objectContaining({
        method: "turn/started",
        params: expect.objectContaining({
          threadId: "child",
          turn: expect.objectContaining({ id: "active", status: "inProgress", items: [] }),
        }),
      }),
    );
    const messages = rawEntries(session)
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line));
    expect(messages).toContainEqual({ method: "thread/started" });
    expect(messages).toContainEqual({ method: "turn/started" });
    expect(JSON.stringify(messages)).not.toContain('"child"');
    expect(prompt?.details).toMatchObject({ reason: "From a subagent." });
    await answer(prompt!.request, "deny");
    await waitForState(client, session, "done");
    expect(JSON.parse(lastAgentText(await items()))).toMatchObject([
      { result: { decision: "decline" } },
      { error: { code: -32602 } },
      { error: { code: -32602 } },
    ]);
    expect((await items()).filter((i) => i.kind === "request")).toHaveLength(1);
  });
  test("elicitation is cancelled, and secret questions are absent from history and logs", async () => {
    const { server, client, session, items } = await setup();
    expect(await turn(client, session, "elicit")).toBe("done");
    expect(JSON.parse(lastAgentText(await items()))).toEqual({
      action: "cancel",
      content: null,
      _meta: null,
    });
    expect((await items()).find((i) => i.kind === "notice")).toMatchObject({
      text: expect.stringContaining("example"),
    });
    expect(server.stderr().match(/cannot show an MCP elicitation/gu)).toHaveLength(1);
    expect(await turn(client, session, "secret-ask")).toBe("done");
    expect(JSON.parse(lastAgentText(await items()))).toMatchObject({ code: -32602 });
    expect((await items()).filter((i) => i.kind === "request")).toEqual([]);
    expect(server.stderr()).not.toContain("private-stand-in-value");
    for (const file of readdirSync(dataDir, { recursive: true, withFileTypes: true }))
      if (file.isFile())
        expect(
          readFileSync(join(file.parentPath, file.name)).includes("private-stand-in-value"),
        ).toBe(false);
  });
});

describe("prompt suggestions", () => {
  test("a completed turn is sampled once, and its text becomes the session's suggestion", async () => {
    await start("codex");
    const client = await connect();
    const session = await codex(client);
    expect(await turn(client, session, "default")).toBe("done");
    await waitForSuggestion(client, session);
    const samples = sentRequests(session).filter((request) => request.method === "thread/sample");
    expect(samples).toHaveLength(1);
    expect(samples[0]?.params).toMatchObject({ effort: "low", prompt: expect.any(String) });
  });

  test("with suggestions off nothing is sampled", async () => {
    await start("codex");
    const client = await connect();
    await client.client.call("settings.update", { promptSuggestions: false });
    const session = await codex(client);
    expect(await turn(client, session, "default")).toBe("done");
    expect(await turn(client, session, "default")).toBe("done");
    expect(sentRequests(session).map((request) => request.method)).not.toContain("thread/sample");
    expect((await entityData(client, "session", session)).suggestion).toBeUndefined();
  });
});

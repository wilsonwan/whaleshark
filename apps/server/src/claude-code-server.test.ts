import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import {
  maxItemBytes,
  permissionModes,
  type Answer,
  type KnownItem,
  type PermissionMode,
  type TimelineItem,
} from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import {
  claudeCodeId,
  claudeCodeName,
  notInstalledText,
  tooOldText,
  unreadableVersionText,
} from "./claude-code.ts";
import {
  askAllowedText,
  askDeniedText,
  askEditText,
  askMcpText,
  askSessionText,
  askTwiceText,
  bashStderr,
  bashStdout,
  cancelQueuedCapabilities,
  contextTokensBeforeCompaction,
  closingText,
  crashText,
  defaultText,
  defaultThinking,
  editPatchLines,
  exitText,
  failedText,
  failureError,
  floodBytes,
  floodOutput,
  globFiles,
  grepContent,
  init,
  loginText,
  malformedText,
  mcpDescription,
  mcpInput,
  mcpReason,
  mcpText,
  mcpTitle,
  modeRefusedText,
  ruleDeniedClosingText,
  ruleDeniedText,
  slowStart,
  standInModel,
  standInScripts,
  startupError,
  subagentAskText,
  subagentClosingText,
  subagentIntroText,
  subagentReportText,
  subagentSecretText,
  todoText,
  webFetchText,
  webSearchText,
  withdrawText,
  type StandInPlayer,
} from "./claude-code-stand-in-scripts.ts";
import { maxRawLogBytes } from "./raw-log.ts";
import {
  addProject,
  agentPids,
  checkOrder,
  connect,
  dataDir,
  entityData,
  folder,
  isRunning,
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
  waitForAgentItem,
  waitForOpenRequests,
  waitForState,
  waitUntilGone,
  type RequestItem,
} from "./test-session-server.ts";
import { oldStandInVersion, programChangedFile, standInVersion } from "./test-setups.ts";
import { residentBytes, withTimeout } from "./test-support.ts";

vi.setConfig({ testTimeout: 60_000 });

useSessionServers();

/**
 * Measured: a server that streams the text on stays alive down to a heap limit of 48 MiB, and over
 * 9 runs at 80 MiB its resident memory grew by 70 to 113 MiB. A server that keeps every line it
 * reads runs out of heap at any limit up to 120 MiB.
 */
const floodHeapLimitMiB = 80;
const floodMemoryBound = 160 * 1024 * 1024;

const claude = (
  client: Awaited<ReturnType<typeof connect>>,
  project?: string,
  mode?: PermissionMode,
) => startSession(client, claudeCodeId, project, mode);

function withoutRunFields(items: TimelineItem[]): unknown[] {
  return items.map(({ id: _id, seq: _seq, rev: _rev, time: _time, ...rest }) =>
    rest.kind === "tool" ? { ...rest, duration: null } : rest,
  );
}

async function recorded(
  name: string,
  conversation: string,
  consumed: readonly string[],
): Promise<unknown[]> {
  const written: unknown[] = [];
  let counter = 0;
  const player: StandInPlayer = {
    write: async (message) => {
      written.push(JSON.parse(JSON.stringify(message)));
    },
    writeLine: async () => {},
    sleep: async () => {},
    exit: () => Promise.reject(new Error("The script exited")),
    next: (prefix) => `${prefix}_${++counter}`,
    uuid: () => `00000000-0000-4000-8000-${String(++counter).padStart(12, "0")}`,
    version: standInVersion,
    folder,
    conversation,
    resumed: undefined,
    environmentNames: [],
    mcpServers: [{ name: "whaleshark", source: "dynamic", status: "connected" }],
    tools: () => Promise.reject(new Error("The script used Whaleshark tools")),
    signal: new AbortController().signal,
    started: {
      mode: "bypassPermissions",
      settingSources: ["user", "project", "local"],
      allowDangerouslySkipPermissions: true,
      permissionPromptTool: "stdio",
      permissionPrompts: "host",
      askWhenAutoModeCannotCheck: true,
      capabilities: cancelQueuedCapabilities,
    },
    mode: () => "bypassPermissions",
    ask: () => Promise.reject(new Error("The script asked")),
    cancel: async () => {},
    prompts: () => [],
    consumed: () => consumed,
    takeSteers: () => [],
    startSteeredTurn: () => [],
    stamped: new Set(),
    waitForTaskStop: async () => {},
    waitForSteer: async () => {},
    content: name,
    model: () => "default",
    effort: () => undefined,
    compactsAfterInit: false,
    contextTokens: () => contextTokensBeforeCompaction,
    compacted: () => {},
  };
  await player.write(init(player, name));
  await standInScripts[name]?.(player);
  return written;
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

function commandOf(item: KnownItem | undefined) {
  if (item?.kind !== "tool" || item.tool.kind !== "command") throw new Error("expected a command");
  return { ...item, tool: item.tool };
}

describe("a turn", () => {
  test("default goes working then done, and the timeline holds every item in its final version", async () => {
    const server = await start();
    const client = await connect();
    const session = await claude(client);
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
      "tool:read",
      "tool:search",
      "tool:search",
      "tool:fetch",
      "tool:search",
      "tool:edit",
      "tool:edit",
      "tool:other",
      "tool:other",
      "agent",
    ]);
    const [
      user,
      thinking,
      message,
      bash,
      read,
      grep,
      glob,
      fetch,
      web,
      edit,
      write,
      mcp,
      todo,
      end,
    ] = known(items);
    expect(user).toMatchObject({ kind: "user", text: "default" });
    expect(thinking).toMatchObject({ text: defaultThinking.join(""), streaming: false });
    expect(message).toMatchObject({
      author: claudeCodeName,
      model: standInModel,
      text: defaultText.join(""),
      streaming: false,
    });
    expect(bash).toMatchObject({
      status: "done",
      tool: {
        command: "pnpm test",
        output: `${bashStdout}\n${bashStderr}`,
        outputTruncated: false,
        exitCode: null,
      },
    });
    expect(read).toMatchObject({
      status: "done",
      tool: { path: "src/names.ts", lines: { first: 10, last: 42 } },
    });
    expect(grep).toMatchObject({
      status: "done",
      tool: { query: "TODO", path: "src", results: 3, output: grepContent },
    });
    expect(glob).toMatchObject({
      status: "done",
      tool: { query: "src/**/*.ts", path: null, results: 3, output: globFiles.join("\n") },
    });
    expect(fetch).toMatchObject({
      status: "done",
      tool: { url: "https://example.com/docs", output: webFetchText },
    });
    expect(web).toMatchObject({
      status: "done",
      tool: { query: "whaleshark", path: null, results: null, output: webSearchText },
    });
    expect(edit).toMatchObject({
      status: "done",
      tool: {
        changes: [
          {
            change: "modified",
            path: "src/names.ts",
            hunks: [
              {
                oldStart: 3,
                newStart: 3,
                lines: [
                  { kind: "context", text: editPatchLines[0]?.slice(1) },
                  { kind: "removed", text: editPatchLines[1]?.slice(1) },
                  { kind: "added", text: editPatchLines[2]?.slice(1) },
                  { kind: "context", text: editPatchLines[3]?.slice(1) },
                ],
              },
            ],
          },
        ],
      },
    });
    expect(write).toMatchObject({
      status: "done",
      tool: { changes: [{ change: "added", path: "src/new.ts", hunks: [] }] },
    });
    expect(mcp).toMatchObject({
      status: "done",
      tool: {
        name: "mcp__notes__lookup",
        summary: "stand-in",
        input: '{"query":"stand-in"}',
        output: mcpText,
      },
    });
    expect(todo).toMatchObject({
      status: "done",
      tool: { name: "TodoWrite", summary: null, output: todoText },
    });
    expect(end).toMatchObject({ text: closingText, streaming: false });

    expect(server.stderr()).toMatch(
      new RegExp(
        `^Started the session ${session} in the project \\S+ with the agent ${claudeCodeId}$`,
        "m",
      ),
    );
    expect(server.stderr()).toMatch(
      new RegExp(
        `^Starting Claude Code ${standInVersion} at \\S+ for session ${session} in the mode full-access, with the setting sources user, project, local$`,
        "m",
      ),
    );
    await server.waitForLog(
      new RegExp(`^Claude Code in session ${session} reports version "${standInVersion}"$`, "m"),
    );
    expect(server.stderr()).not.toContain("Here is the plan");
    expect(server.stderr()).not.toContain(`Dropped an event of session ${session}`);

    expect(await turn(client, session, "default")).toBe("done");
    const again = (await timeline(client, session)).slice(items.length);
    expect(withoutRunFields(again)).toEqual(withoutRunFields(items));
    expect(new Set(agentPids(server, session)).size).toBe(1);
  });

  test("the raw log holds every message of the stream, with the partial messages in fewer entries", async () => {
    await start();
    const client = await connect();
    const session = await claude(client);
    expect(await turn(client, session, "default")).toBe("done");
    const entries = rawEntries(session);
    const messages = entries.flatMap((text) => {
      const parsed = JSON.parse(text) as unknown;
      return Array.isArray(parsed) ? parsed : [parsed];
    });
    const stream = (message: unknown) => (message as { type: string }).type;
    const conversation = (
      messages.find((message) => stream(message) === "system") as { session_id: string }
    ).session_id;
    const echoed = messages.find(
      (message) => (message as { user_message_uuids?: unknown }).user_message_uuids,
    ) as { user_message_uuids: string[] };
    expect(echoed.user_message_uuids).toHaveLength(1);
    const written = await recorded("default", conversation, echoed.user_message_uuids);
    expect(messages.filter((message) => !stream(message).startsWith("control_"))).toEqual(written);
    const batched = entries.filter((text) => text.startsWith("[")).length;
    const partial = written.filter((message) => stream(message) === "stream_event").length;
    expect(partial).toBeGreaterThan(20);
    expect(batched).toBeGreaterThan(0);
    expect(batched).toBeLessThan(partial / 2);
    expect(entries.length).toBeLessThan(messages.length);
    expect(Math.max(...entries.map((text) => Buffer.byteLength(text)))).toBeLessThan(
      maxRawLogBytes,
    );
  });

  test("nopartial gives the same items as default, each added once and final", async () => {
    await start();
    const client = await connect();
    const project = await addProject(client);
    const first = await claude(client, project);
    const second = await claude(client, project);
    expect(await turn(client, first, "default")).toBe("done");
    expect(await turn(client, second, "nopartial")).toBe("done");
    const items = await timeline(client, second);
    expect(items).toHaveLength(14);
    expect(withoutRunFields(items.slice(1))).toEqual(
      withoutRunFields((await timeline(client, first)).slice(1)),
    );
    for (const item of known(items)) {
      if (item.kind === "tool") expect(item.status).toBe("done");
      if (item.kind === "agent" || item.kind === "thinking") expect(item.streaming).toBe(false);
    }
  });

  test("errors: a failed command and a failed edit are failed, a refused tool is declined, and the turn ends normally", async () => {
    await start();
    const client = await connect();
    const session = await claude(client);
    expect(await turn(client, session, "errors")).toBe("done");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "tool:command", "tool:edit", "tool:command"]);
    expect(items[1]).toMatchObject({
      status: "failed",
      tool: { command: "make", output: expect.stringContaining("No rule to make target") },
    });
    expect(items[2]).toMatchObject({
      status: "failed",
      tool: { changes: [{ change: "modified", path: "src/names.ts", hunks: [] }] },
    });
    expect(items[3]).toMatchObject({
      status: "declined",
      tool: {
        command: "sudo systemctl stop sshd",
        output: "Permission to use Bash has been denied: nobody can approve it.",
      },
    });
  });

  test("subagent: one other tool with its result, and nothing of the subagent's own messages", async () => {
    await start();
    const client = await connect();
    const session = await claude(client);
    expect(await turn(client, session, "subagent")).toBe("done");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "agent", "agent", "tool:other"]);
    expect(items[1]).toMatchObject({ text: subagentIntroText });
    expect(items[3]).toMatchObject({
      status: "done",
      tool: { name: "Agent", summary: "Look around", output: subagentReportText },
    });
    expect(items[2]).toMatchObject({ text: subagentClosingText });
    const text = JSON.stringify(items);
    expect(text).not.toContain(subagentSecretText);
    expect(text).not.toContain("subagent-only-output");
    expect(text).not.toContain("The subagent thinks.");
  });

  test("fail: part of a message, then a failed turn end with Claude Code's text", async () => {
    await start();
    const client = await connect();
    const session = await claude(client);
    expect(await turn(client, session, "fail")).toBe("error");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "agent", "turn-end"]);
    expect(items[1]).toMatchObject({ text: failedText, streaming: false });
    expect(items[2]).toMatchObject({ outcome: "failed", error: failureError });
  });

  test("auth: the turn fails with Claude Code's own text about signing in", async () => {
    await start();
    const client = await connect();
    const session = await claude(client);
    expect(await turn(client, session, "auth")).toBe("error");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "agent", "turn-end"]);
    expect(items[1]).toMatchObject({ text: loginText, model: null, streaming: false });
    expect(items[2]).toMatchObject({ outcome: "failed", error: loginText });
  });

  test("startup: the turn fails with Claude Code's text, nothing else is added, and the next send starts a new process", async () => {
    const server = await start();
    const client = await connect();
    const session = await claude(client);
    expect(await turn(client, session, "startup")).toBe("error");
    const [pid] = agentPids(server, session);
    await waitUntilGone(pid as number);
    expect(kinds(await timeline(client, session))).toEqual(["user", "turn-end"]);
    expect(known(await timeline(client, session))[1]).toMatchObject({
      outcome: "failed",
      error: startupError,
    });
    expect(await client.client.call("ping", {})).toEqual({});
    expect(await turn(client, session, "exit")).toBe("done");
    expect(new Set(agentPids(server, session)).size).toBe(2);
    expect(server.stderr()).not.toContain(`Dropped an event of session ${session}`);
  });

  test("crash: the command is cancelled, the turn failed, the server serves on, and the next send starts a new process", async () => {
    const server = await start();
    const client = await connect();
    const session = await claude(client);
    expect(await turn(client, session, "crash")).toBe("error");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "agent", "tool:command", "turn-end"]);
    expect(items[1]).toMatchObject({ text: crashText, streaming: false });
    expect(items[2]).toMatchObject({ status: "cancelled", tool: { command: "make build" } });
    expect(items[3]).toEqual(
      expect.objectContaining({
        outcome: "failed",
        error: "The agent stopped unexpectedly with exit code 1",
      }),
    );
    expect(await client.client.call("ping", {})).toEqual({});

    expect(await turn(client, session, "nopartial")).toBe("done");
    expect(new Set(agentPids(server, session)).size).toBe(2);
  });

  test("exit: the turn ends normally, the exit adds nothing, and the next send starts a new process", async () => {
    const server = await start();
    const client = await connect();
    const session = await claude(client);
    expect(await turn(client, session, "exit")).toBe("done");
    const [pid] = agentPids(server, session);
    await server.waitForLog(
      new RegExp(`^The agent process ${pid} of session ${session} ended with exit code 0$`, "m"),
    );
    expect(await turn(client, session, "exit")).toBe("done");
    expect(new Set(agentPids(server, session)).size).toBe(2);
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "agent", "user", "agent"]);
    expect(items[1]).toMatchObject({ text: exitText, streaming: false });
    expect(states(client, session)).toEqual(["idle", "working", "done", "working", "done"]);
    expect(server.stderr()).not.toContain(`Dropped an event of session ${session}`);
  });

  test("malformed: the valid text is shown, the turn ends normally, and each broken line is logged once", async () => {
    const server = await start();
    const client = await connect();
    const session = await claude(client);
    expect(await turn(client, session, "malformed")).toBe("done");
    await server.waitForLog(/an assistant message block of an unknown type/);
    const dropped = server
      .stderr()
      .match(new RegExp(`^Dropped an event of session ${session}: .*$`, "gm"));
    expect(dropped).toEqual(
      [
        "a line from Claude Code that is not JSON",
        "a message of an unknown type",
        "an assistant message that does not match its schema",
        "a tool result for a tool call never seen",
        "an assistant message block of an unknown type",
      ].map((reason) => `Dropped an event of session ${session}: ${reason}`),
    );
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "agent"]);
    expect(items[1]).toMatchObject({ text: malformedText, streaming: false });
    expect(await client.client.call("ping", {})).toEqual({});
  });

  test("env: no CLAUDECODE or CLAUDE_CODE_ENTRYPOINT, background work off, no values, and the session's folder", async () => {
    const server = await start("sessions", {
      CLAUDECODE: "1",
      CLAUDE_CODE_ENTRYPOINT: "cli",
      WHALESHARK_CANARY: "canary-value-4711",
    });
    const client = await connect();
    const session = await claude(client);
    expect(await turn(client, session, "env")).toBe("done");
    const [, message] = known(await timeline(client, session));
    if (message?.kind !== "agent") throw new Error("expected a message");
    const [names = "", rest = ""] = message.text.split("\ncwd: ");
    const [working = "", sources = ""] = rest.split("\nsources: ");
    const list = names.split("\n");
    expect(list).toContain("CLAUDE_CODE_DISABLE_BACKGROUND_TASKS");
    expect(list).toContain("WHALESHARK_CANARY");
    expect(list).toContain("HOME");
    for (const removed of ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_AGENT_SDK_VERSION"]) {
      expect(list).not.toContain(removed);
    }
    expect(working).toBe(folder);
    expect(sources).toBe("user, project, local");
    expect(message.text).not.toContain("canary-value-4711");
    expect(server.stderr()).not.toContain("canary-value-4711");
  });

  test("flood: memory stays bounded, another connection is served, the text goes on in new items and the output ends truncated", async () => {
    const server = await start("sessions", {
      NODE_OPTIONS: `--max-old-space-size=${floodHeapLimitMiB}`,
    });
    const pid = server.child.pid as number;
    const client = await connect();
    const other = await connect();
    const session = await claude(client);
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
  test("slow, stopped, ends as stopped within 6 seconds, and the same process serves the next turn", async () => {
    const server = await start();
    const client = await connect();
    const session = await claude(client);
    await client.client.call("sessions.send", { session, text: "slow" });
    await waitForAgentItem(client, session);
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

    expect(await turn(client, session, "nopartial")).toBe("done");
    expect(new Set(agentPids(server, session)).size).toBe(1);
  });

  test("deaf, stopped, is closed after 5 seconds, ends as stopped, its process is gone, and the next send starts a new one", async () => {
    const server = await start();
    const client = await connect();
    const session = await claude(client);
    await client.client.call("sessions.send", { session, text: "deaf" });
    await waitForAgentItem(client, session);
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
    const [pid] = agentPids(server, session);
    await waitUntilGone(pid as number);

    expect(await turn(client, session, "nopartial")).toBe("done");
    expect(new Set(agentPids(server, session)).size).toBe(2);
  });

  test("a stop sent before Claude Code has sent anything ends the turn as stopped, with no agent message", async () => {
    await start();
    const client = await connect();
    const session = await claude(client);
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
    const server = await start();
    const client = await connect();
    const project = await addProject(client);
    const one = await claude(client, project);
    const two = await claude(client, project);
    await client.client.call("sessions.send", { session: one, text: "slow" });
    await client.client.call("sessions.send", { session: two, text: "slow" });
    await waitForAgentItem(client, one);
    await waitForAgentItem(client, two);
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
    const textOf = async () =>
      (known(await timeline(client, two))[1] as KnownItem & { kind: "agent" }).text;
    const atStop = await textOf();
    const stoppedAt = Date.now();
    let grown = atStop;
    while (grown === atStop) {
      if (Date.now() - stoppedAt > 10_000) throw new Error("The other session's message stopped");
      await sleep(50);
      grown = await textOf();
    }
    expect(grown.startsWith(atStop)).toBe(true);
    expect(states(client, two).at(-1)).toBe("working");
    await client.client.call("sessions.stop", { session: two });
    expect(states(client, two).at(-1)).toBe("stopped");
  });
});

describe("restart", () => {
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    test(`${signal} during slow: the process ends, and the next start records the turn as interrupted`, async () => {
      const server = await start();
      const client = await connect();
      const session = await claude(client);
      await client.client.call("sessions.send", { session, text: "slow" });
      await waitForAgentItem(client, session);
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

      const next = await start();
      expect(next.stderr()).toContain(`Recorded the turn of session ${session} as interrupted`);
      const again = await connect();
      const items = known(await timeline(again, session));
      expect(kinds(items)).toEqual(["user", "agent", "turn-end"]);
      expect(items[1]).toMatchObject({ streaming: false });
      expect(items.at(-1)).toEqual(expect.objectContaining({ outcome: "interrupted" }));
      expect(await turn(again, session, "nopartial")).toBe("done");
    });
  }

  test("a stop of the server closes every Claude Code process, even one that ignores an interrupt, within 5 seconds", async () => {
    const server = await start();
    const client = await connect();
    const project = await addProject(client);
    const sessions = [await claude(client, project), await claude(client, project)];
    for (const session of sessions) {
      await client.client.call("sessions.send", { session, text: "deaf" });
      await waitForAgentItem(client, session);
    }
    const asked = Date.now();
    await stop(server);
    expect(Date.now() - asked).toBeLessThan(5000);
    for (const session of sessions) {
      await waitUntilGone(agentPids(server, session)[0] as number, 100);
    }
  });
});

describe("a program that cannot run after the session started", () => {
  test("not installed: the turn fails with the text, nothing is started, and the session is error", async () => {
    const server = await start("claude-code-missing-later");
    const client = await connect();
    const session = await claude(client);
    writeFileSync(programChangedFile(dataDir), "");
    expect(await turn(client, session, "default")).toBe("error");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "turn-end"]);
    expect(items[1]).toMatchObject({ outcome: "failed", error: notInstalledText });
    expect(server.stderr()).not.toContain("Started the agent process");
    expect(server.stderr()).not.toContain("Starting Claude Code");
    expect(await client.client.call("ping", {})).toEqual({});
  });

  test("too old: the turn fails with a text that names both versions", async () => {
    const server = await start("claude-code-old-later");
    const client = await connect();
    const session = await claude(client);
    writeFileSync(programChangedFile(dataDir), "");
    expect(await turn(client, session, "default")).toBe("error");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "turn-end"]);
    expect(items[1]).toMatchObject({
      outcome: "failed",
      error: tooOldText(oldStandInVersion, "2.1.341"),
    });
    expect(items[1]).toMatchObject({
      error: expect.stringMatching(/2\.1\.300.*2\.1\.341.*Update Claude Code/),
    });
    expect(server.stderr()).not.toContain("Started the agent process");
  });

  test("an unreadable version: the turn fails with a text that says so", async () => {
    const server = await start("claude-code-unreadable-later");
    const client = await connect();
    const session = await claude(client);
    writeFileSync(programChangedFile(dataDir), "");
    expect(await turn(client, session, "default")).toBe("error");
    const items = known(await timeline(client, session));
    expect(items[1]).toMatchObject({ outcome: "failed", error: unreadableVersionText });
    expect(server.stderr()).not.toContain("Started the agent process");
  });
});

const modes: readonly PermissionMode[] = permissionModes;

type Client = Awaited<ReturnType<typeof connect>>;

const isRequest = (item: KnownItem): item is RequestItem => item.kind === "request";

async function requests(client: Client, session: string): Promise<RequestItem[]> {
  return known(await timeline(client, session)).filter(isRequest);
}

async function waitForRequests(
  client: Client,
  session: string,
  ready: (items: RequestItem[]) => boolean,
): Promise<RequestItem[]> {
  let found: RequestItem[] = [];
  await vi.waitFor(
    async () => {
      found = await requests(client, session);
      expect(ready(found)).toBe(true);
    },
    { timeout: 30_000 },
  );
  return found;
}

async function answerRequest(
  client: Client,
  session: string,
  item: RequestItem,
  answer: Answer,
): Promise<void> {
  await client.client.call("sessions.answer", { session, request: item.request, answer });
}

const allowOnce: Answer = { kind: "approval", choice: "allow-once" };
const deny: Answer = { kind: "approval", choice: "deny" };

function approvalOf(item: RequestItem | undefined) {
  if (item?.details.kind !== "approval") throw new Error("expected an approval");
  return item.details;
}

function toolsOf(items: KnownItem[]) {
  return items.filter((item) => item.kind === "tool");
}

function lastAgentText(items: KnownItem[]): string {
  const item = items.filter((each) => each.kind === "agent").at(-1);
  if (item?.kind !== "agent") throw new Error("The agent said nothing");
  return item.text;
}

const commandOfApproval = (item: RequestItem | undefined) => {
  const { subject } = approvalOf(item);
  if (subject.kind !== "command") throw new Error("expected a command");
  return subject.command;
};

describe("approvals", () => {
  test("ask: a request with the command, answered Allow once, runs it", async () => {
    await start();
    const client = await connect();
    const session = await claude(client, undefined, "ask");
    await client.client.call("sessions.send", { session, text: "ask" });
    const [open] = await waitForOpenRequests(client, session);
    expect(approvalOf(open)).toEqual({
      kind: "approval",
      title: "Run a command",
      reason: null,
      subject: { kind: "command", command: "echo ok" },
      choices: [
        { id: "allow-once", label: "Allow once", allows: true },
        { id: "deny", label: "Deny", allows: false },
      ],
    });
    expect(states(client, session).at(-1)).toBe("needs-you");
    await answerRequest(client, session, open as RequestItem, allowOnce);
    await waitForState(client, session, "done");
    const items = known(await timeline(client, session));
    checkOrder(items);
    expect(kinds(items)).toEqual(["user", "tool:command", "request", "agent"]);
    expect(items[1]).toMatchObject({
      status: "done",
      tool: { command: "echo ok", output: "ok\n" },
    });
    expect(items[2]).toMatchObject({
      outcome: "answered",
      choice: { label: "Allow once", allows: true },
    });
    expect(lastAgentText(items)).toBe(askAllowedText);
  });

  test("ask: Deny declines the tool with Claude Code's text, and the turn goes on", async () => {
    await start();
    const client = await connect();
    const session = await claude(client, undefined, "ask");
    await client.client.call("sessions.send", { session, text: "ask" });
    const [open] = await waitForOpenRequests(client, session);
    await answerRequest(client, session, open as RequestItem, deny);
    await waitForState(client, session, "done");
    const items = known(await timeline(client, session));
    expect(items[1]).toMatchObject({
      status: "declined",
      tool: { command: "echo ok", output: "The user denied this action." },
    });
    expect(items[2]).toMatchObject({
      outcome: "answered",
      choice: { label: "Deny", allows: false },
    });
    expect(lastAgentText(items)).toBe(askDeniedText);
  });

  test("ask in full access asks nothing, and the tool runs", async () => {
    await start();
    const client = await connect();
    const session = await claude(client, undefined, "full-access");
    expect(await turn(client, session, "ask")).toBe("done");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "tool:command", "agent"]);
    expect(items[1]).toMatchObject({ status: "done" });
  });

  test("ask in accept-edits still asks about a command", async () => {
    await start();
    const client = await connect();
    const session = await claude(client, undefined, "accept-edits");
    await client.client.call("sessions.send", { session, text: "ask" });
    const [open] = await waitForOpenRequests(client, session);
    expect(commandOfApproval(open)).toBe("echo ok");
  });

  test("ask-edit: an edit and a write of a new file, each asked, with their subjects", async () => {
    await start();
    const client = await connect();
    const session = await claude(client, undefined, "ask");
    await client.client.call("sessions.send", { session, text: "ask-edit" });
    const [edit] = await waitForOpenRequests(client, session);
    expect(approvalOf(edit)).toMatchObject({
      title: "Edit a file",
      subject: {
        kind: "edit",
        changesOmitted: 0,
        changes: [
          {
            change: "modified",
            path: "src/names.ts",
            binary: false,
            linesOmitted: 0,
            hunks: [
              {
                oldStart: 0,
                newStart: 0,
                lines: [
                  { kind: "removed", text: "return listing;" },
                  { kind: "added", text: "return listing.map(trim);" },
                ],
              },
            ],
          },
        ],
      },
    });
    await answerRequest(client, session, edit as RequestItem, allowOnce);
    const [write] = await waitForRequests(client, session, (items) =>
      items.some((item) => item.outcome === "open" && item.request !== edit?.request),
    ).then((items) => items.filter((item) => item.outcome === "open"));
    expect(approvalOf(write)).toMatchObject({
      title: "Write a file",
      subject: {
        kind: "edit",
        changes: [
          {
            change: "added",
            path: "src/new.ts",
            hunks: [
              {
                oldStart: 0,
                newStart: 0,
                lines: [{ kind: "added", text: "export const created = true;" }],
              },
            ],
          },
        ],
      },
    });
    await answerRequest(client, session, write as RequestItem, allowOnce);
    await waitForState(client, session, "done");
    expect(lastAgentText(known(await timeline(client, session)))).toBe(askEditText);
  });

  test("ask-edit: a write of a file that exists is a modified change", async () => {
    await start();
    mkdirSync(join(folder, "src"));
    writeFileSync(join(folder, "src", "new.ts"), "old\n");
    const client = await connect();
    const session = await claude(client, undefined, "ask");
    await client.client.call("sessions.send", { session, text: "ask-edit" });
    const [edit] = await waitForOpenRequests(client, session);
    await answerRequest(client, session, edit as RequestItem, deny);
    const open = await waitForRequests(client, session, (items) =>
      items.some((item) => item.outcome === "open"),
    );
    const write = open.find((item) => item.outcome === "open");
    expect(approvalOf(write).subject).toMatchObject({
      kind: "edit",
      changes: [{ change: "modified", path: "src/new.ts" }],
    });
    await answerRequest(client, session, write as RequestItem, deny);
    await waitForState(client, session, "done");
  });

  test("ask-edit in accept-edits and in full access asks nothing", async () => {
    await start();
    const client = await connect();
    const project = await addProject(client);
    for (const mode of ["accept-edits", "full-access"] as const) {
      const session = await claude(client, project, mode);
      expect(await turn(client, session, "ask-edit")).toBe("done");
      const items = known(await timeline(client, session));
      expect(kinds(items)).toEqual(["user", "tool:edit", "tool:edit", "agent"]);
      expect(lastAgentText(items)).toBe(askEditText);
    }
  });

  test("ask-mcp: the prompt's sentence and reasons, and the tool's input as JSON", async () => {
    await start();
    const client = await connect();
    const session = await claude(client, undefined, "ask");
    await client.client.call("sessions.send", { session, text: "ask-mcp" });
    const [open] = await waitForOpenRequests(client, session);
    expect(approvalOf(open)).toMatchObject({
      title: mcpTitle,
      reason: `${mcpDescription}\n\n${mcpReason}`,
      subject: { kind: "tool", name: "mcp__notes__lookup", input: JSON.stringify(mcpInput) },
    });
    await answerRequest(client, session, open as RequestItem, allowOnce);
    await waitForState(client, session, "done");
    const items = known(await timeline(client, session));
    expect(toolsOf(items)[0]).toMatchObject({ status: "done", tool: { output: mcpText } });
    expect(lastAgentText(items)).toBe(askMcpText);
  });

  test("ask-twice: two requests are open at once, and answering the second first runs its tool first", async () => {
    await start();
    const client = await connect();
    const session = await claude(client, undefined, "ask");
    await client.client.call("sessions.send", { session, text: "ask-twice" });
    const open = await waitForOpenRequests(client, session, 2);
    const one = open.find((item) => commandOfApproval(item) === "echo one");
    const two = open.find((item) => commandOfApproval(item) === "echo two");
    expect(one).toBeDefined();
    expect(two).toBeDefined();
    await answerRequest(client, session, two as RequestItem, allowOnce);
    await vi.waitFor(async () => {
      const items = known(await timeline(client, session));
      const commands = new Map(
        toolsOf(items).map((item) => [item.tool.kind === "command" ? item.tool.command : "", item]),
      );
      expect(commands.get("echo two")).toMatchObject({ status: "done" });
      expect(commands.get("echo one")).toMatchObject({ status: "running" });
    });
    expect(states(client, session).at(-1)).toBe("needs-you");
    await answerRequest(client, session, one as RequestItem, allowOnce);
    await waitForState(client, session, "done");
    expect(lastAgentText(known(await timeline(client, session)))).toBe(askTwiceText);
  });

  test("ask-session: Allow for this session hands Claude Code the suggestions with the session as every destination", async () => {
    await start();
    const client = await connect();
    const session = await claude(client, undefined, "ask");
    await client.client.call("sessions.send", { session, text: "ask-session" });
    const [open] = await waitForOpenRequests(client, session);
    expect(approvalOf(open).choices.map((choice) => choice.id)).toEqual([
      "allow-once",
      "allow-session",
      "deny",
    ]);
    await answerRequest(client, session, open as RequestItem, {
      kind: "approval",
      choice: "allow-session",
    });
    await waitForState(client, session, "done");
    const text = lastAgentText(known(await timeline(client, session)));
    expect(text.startsWith(`${askSessionText}\nUpdates: `)).toBe(true);
    const updates = JSON.parse(text.slice(text.indexOf("Updates: ") + 9)) as {
      destination: string;
      rules: unknown[];
    }[];
    expect(updates).toHaveLength(2);
    expect(updates.map((update) => update.destination)).toEqual(["session", "session"]);
    expect(text).not.toMatch(/Settings|cliArg/);
  });

  test("ask-session answered Allow once hands Claude Code no update", async () => {
    await start();
    const client = await connect();
    const session = await claude(client, undefined, "ask");
    await client.client.call("sessions.send", { session, text: "ask-session" });
    const [open] = await waitForOpenRequests(client, session);
    await answerRequest(client, session, open as RequestItem, allowOnce);
    await waitForState(client, session, "done");
    expect(lastAgentText(known(await timeline(client, session)))).toBe(
      `${askSessionText}\nUpdates: []`,
    );
  });

  test("ask-session-mode: Allow for this session keeps the mode, and the next turn starts in it", async () => {
    await start();
    const client = await connect();
    const session = await claude(client, undefined, "ask");
    await client.client.call("sessions.send", { session, text: "ask-session-mode" });
    const [open] = await waitForOpenRequests(client, session);
    expect(approvalOf(open).choices.map((choice) => choice.id)).toEqual([
      "allow-once",
      "allow-session",
      "deny",
    ]);
    await answerRequest(client, session, open as RequestItem, {
      kind: "approval",
      choice: "allow-session",
    });
    await waitForState(client, session, "done");
    expect(await turn(client, session, "mode")).toBe("done");
    const lines = lastAgentText(known(await timeline(client, session))).split("\n");
    expect(lines).toContain("started: default");
    expect(lines).toContain("now: default");
  });

  test("a prompt auto mode could not check starts its reason with that, and offers no session choice", async () => {
    await start();
    const client = await connect();
    const session = await claude(client, undefined, "auto");
    await client.client.call("sessions.send", { session, text: "ask-session" });
    const [open] = await waitForOpenRequests(client, session);
    expect(approvalOf(open).reason).toBe("Auto mode could not check this action.");
    expect(approvalOf(open).choices.map((choice) => choice.id)).toEqual(["allow-once", "deny"]);
    await answerRequest(client, session, open as RequestItem, allowOnce);
    await waitForState(client, session, "done");
  });

  test("subagent-ask: the subagent stays running throughout its approval", async () => {
    await start();
    const client = await connect();
    const session = await claude(client, undefined, "ask");
    await client.client.call("sessions.send", { session, text: "subagent-ask" });
    const open = await waitForOpenRequests(client, session);
    expect(open).toHaveLength(1);
    expect(approvalOf(open[0]).reason).toBe("From a subagent.");
    expect((await timeline(client, session))[2]).toMatchObject({
      kind: "subagent",
      status: "running",
    });
    await answerRequest(client, session, open[0] as RequestItem, allowOnce);
    await waitForState(client, session, "done");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "agent", "subagent", "request", "agent"]);
    expect(items[2]).toMatchObject({ status: "done", result: subagentReportText });
    expect(lastAgentText(items)).toBe(subagentAskText);
  });

  test("rule-denied: the tool is declined with Claude Code's message, and no request is made", async () => {
    await start();
    const client = await connect();
    const session = await claude(client, undefined, "ask");
    expect(await turn(client, session, "rule-denied")).toBe("done");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "tool:command", "agent"]);
    expect(items[1]).toMatchObject({
      status: "declined",
      tool: { command: "rm -rf build", output: ruleDeniedText },
    });
    expect(lastAgentText(items)).toBe(ruleDeniedClosingText);
  });

  test("auto mode without the fallback would refuse the call, so the request proves the adapter asks for it", async () => {
    await start();
    const client = await connect();
    const session = await claude(client, undefined, "auto");
    await client.client.call("sessions.send", { session, text: "ask" });
    const open = await waitForOpenRequests(client, session);
    expect(open).toHaveLength(1);
    expect(toolsOf(known(await timeline(client, session)))[0]).toMatchObject({ status: "running" });
  });

  test("withdraw: Claude Code cancels the prompt, the request is cancelled, and the turn ends normally", async () => {
    await start();
    const client = await connect();
    const session = await claude(client, undefined, "ask");
    await client.client.call("sessions.send", { session, text: "withdraw" });
    await waitForOpenRequests(client, session);
    await waitForState(client, session, "done");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "tool:command", "request", "agent"]);
    expect(items[2]).toMatchObject({ outcome: "cancelled" });
    expect(lastAgentText(items)).toBe(withdrawText);
  });

  test("a stop with a request open cancels it, ends as stopped, and Claude Code gets no answer", async () => {
    await start();
    const client = await connect();
    const session = await claude(client, undefined, "ask");
    await client.client.call("sessions.send", { session, text: "ask" });
    await waitForOpenRequests(client, session);
    await client.client.call("sessions.stop", { session });
    expect(states(client, session).at(-1)).toBe("stopped");
    const items = known(await timeline(client, session));
    expect(items.find(isRequest)).toMatchObject({ outcome: "cancelled" });
    expect(items.at(-1)).toMatchObject({ kind: "turn-end", outcome: "stopped" });
    expect(await turn(client, session, "history")).toBe("done");
    expect(lastAgentText(known(await timeline(client, session)))).toBe("Bash: cancelled");
  });
});

describe("questions", () => {
  test("question: two labels and a written answer reach Claude Code as one answer for each question", async () => {
    await start();
    const client = await connect();
    const session = await claude(client, undefined, "ask");
    await client.client.call("sessions.send", { session, text: "question" });
    const [open] = await waitForOpenRequests(client, session);
    expect(open?.details).toEqual({
      kind: "question",
      questions: [
        {
          text: "Which colour?",
          header: "Colour",
          multiple: false,
          written: true,
          options: [
            { label: "Red", description: "A warm colour" },
            { label: "Blue", description: null },
          ],
        },
        {
          text: "Which sizes?",
          header: "Size",
          multiple: true,
          written: true,
          options: [
            { label: "Small", description: "Fits in a pocket" },
            { label: "Large", description: "Fits in a bag" },
            { label: "Huge", description: "Fits in a van" },
          ],
        },
      ],
    });
    await answerRequest(client, session, open as RequestItem, {
      kind: "question",
      answers: [
        { chosen: [], written: "Green" },
        { chosen: ["Large", "Small"], written: "Medium" },
      ],
    });
    await waitForState(client, session, "done");
    const items = known(await timeline(client, session));
    expect(JSON.parse(lastAgentText(items).replace("Answers: ", ""))).toEqual({
      "Which colour?": "Green",
      "Which sizes?": "Large, Small, Medium",
    });
    expect(items.find(isRequest)).toMatchObject({ outcome: "answered" });
  });

  test("question dismissed: Claude Code gets a denial with the dismissal message, and the tool is declined", async () => {
    await start();
    const client = await connect();
    const session = await claude(client, undefined, "ask");
    await client.client.call("sessions.send", { session, text: "question" });
    const [open] = await waitForOpenRequests(client, session);
    await answerRequest(client, session, open as RequestItem, { kind: "question", answers: null });
    await waitForState(client, session, "done");
    const items = known(await timeline(client, session));
    expect(items.find(isRequest)).toMatchObject({ outcome: "dismissed" });
    expect(lastAgentText(items)).toBe(
      "Denied: The user dismissed the questions and did not answer them.",
    );
    expect(toolsOf(items)[0]).toMatchObject({ status: "declined" });
  });

  test("question in full access is still asked", async () => {
    await start();
    const client = await connect();
    const session = await claude(client, undefined, "full-access");
    await client.client.call("sessions.send", { session, text: "question" });
    const [open] = await waitForOpenRequests(client, session);
    expect(open?.details.kind).toBe("question");
  });
});

describe("modes", () => {
  test("offers the four modes, each enforced by the agent, and starts a session in each", async () => {
    await start();
    const client = await connect();
    const { agents } = await client.client.call("agents.list", {});
    expect(agents.find((agent) => agent.id === claudeCodeId)?.permissionModes).toEqual(
      modes.map((mode) => ({ mode, enforcedBy: "agent" })),
    );
    const project = await addProject(client);
    for (const mode of modes) {
      const session = await claude(client, project, mode);
      expect((await entityData(client, "session", session)).mode).toBe(mode);
    }
  });

  test.each([
    ["ask", "default"],
    ["accept-edits", "acceptEdits"],
    ["auto", "auto"],
    ["full-access", "bypassPermissions"],
  ] as const)(
    "mode: a session in %s runs Claude Code in %s, and the stand-in reports its options",
    async (mode, started) => {
      const server = await start();
      const client = await connect();
      const session = await claude(client, undefined, mode);
      expect(await turn(client, session, "mode")).toBe("done");
      const text = lastAgentText(known(await timeline(client, session)));
      expect(text).toContain(`started: ${started}\nsources: user, project, local\n`);
      expect(text).toContain(
        "options: allowDangerouslySkipPermissions=true permissionPrompts=host permissionPromptTool=stdio askWhenAutoModeCannotCheck=true",
      );
      expect(server.stderr()).toContain(
        `for session ${session} in the mode ${mode}, with the setting sources user, project, local`,
      );
    },
  );

  test("a switch to accept-edits during slow is taken, the turn goes on, and the stand-in reports the new mode", async () => {
    await start();
    const client = await connect();
    const session = await claude(client, undefined, "ask");
    await client.client.call("sessions.send", { session, text: "slow" });
    await waitForAgentItem(client, session);
    expect(await client.client.call("sessions.setMode", { session, mode: "accept-edits" })).toEqual(
      {},
    );
    expect((await entityData(client, "session", session)).mode).toBe("accept-edits");
    expect(states(client, session).at(-1)).toBe("working");
    await client.client.call("sessions.stop", { session });
    expect(await turn(client, session, "mode")).toBe("done");
    expect(lastAgentText(known(await timeline(client, session)))).toContain("started: default\n");
    expect(lastAgentText(known(await timeline(client, session)))).toContain("now: acceptEdits");
  });

  test("a switch from full access back to ask makes Claude Code ask again", async () => {
    await start();
    const client = await connect();
    const session = await claude(client, undefined, "full-access");
    expect(await turn(client, session, "ask")).toBe("done");
    expect(kinds(known(await timeline(client, session)))).not.toContain("request");
    expect(await client.client.call("sessions.setMode", { session, mode: "ask" })).toEqual({});
    await client.client.call("sessions.send", { session, text: "ask" });
    const [open] = await waitForOpenRequests(client, session);
    expect(commandOfApproval(open)).toBe("echo ok");
    await answerRequest(client, session, open as RequestItem, allowOnce);
    await waitForState(client, session, "done");
  });

  test("a switch while no process runs is stored, and the next open starts in it", async () => {
    const server = await start();
    const client = await connect();
    const session = await claude(client, undefined, "ask");
    expect(await client.client.call("sessions.setMode", { session, mode: "auto" })).toEqual({});
    expect(agentPids(server, session)).toEqual([]);
    expect(await turn(client, session, "mode")).toBe("done");
    expect(lastAgentText(known(await timeline(client, session)))).toContain("started: auto\n");
  });

  test("mode-refused: asked for auto, the turn fails with the text, and agents.list no longer offers auto", async () => {
    const server = await start();
    const client = await connect();
    const session = await claude(client, undefined, "auto");
    expect(await turn(client, session, "mode-refused")).toBe("error");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "turn-end"]);
    expect(items[1]).toMatchObject({
      outcome: "failed",
      error:
        'Claude Code would not run in the mode auto: it started in its mode "default" instead.',
    });
    expect(JSON.stringify(items)).not.toContain(modeRefusedText);
    const { agents } = await client.client.call("agents.list", {});
    expect(
      agents
        .find((agent) => agent.id === claudeCodeId)
        ?.permissionModes?.map((offer) => offer.mode),
    ).toEqual(["ask", "accept-edits", "full-access"]);
    expect(server.stderr()).toContain(
      `Stopped offering the mode auto of the agent ${claudeCodeId}`,
    );
    expect(
      await refusal(client.client.call("sessions.setMode", { session, mode: "auto" })),
    ).toMatchObject({ code: "mode_unavailable" });
  });

  test("a root that refuses bypassing fails the turn with Claude Code's text and narrows full access", async () => {
    await start();
    const client = await connect();
    const session = await claude(client, undefined, "full-access");
    expect(await turn(client, session, "startup")).toBe("error");
    expect(known(await timeline(client, session)).at(-1)).toMatchObject({
      outcome: "failed",
      error: startupError,
    });
    const { agents } = await client.client.call("agents.list", {});
    expect(
      agents
        .find((agent) => agent.id === claudeCodeId)
        ?.permissionModes?.map((offer) => offer.mode),
    ).toEqual(["ask", "accept-edits", "auto"]);
  });

  const scripts: [string, string][] = [
    ["default", "done"],
    ["nopartial", "done"],
    ["errors", "done"],
    ["subagent", "done"],
    ["fail", "error"],
    ["auth", "error"],
    ["malformed", "done"],
    ["exit", "done"],
    ["crash", "error"],
    ["recall", "done"],
    ["env", "done"],
    ["startup", "error"],
  ];

  test.each(modes)("every script of the first adapter issue still plays in %s", async (mode) => {
    const server = await start();
    const client = await connect();
    const session = await claude(client, undefined, mode);
    for (const [script, state] of scripts) {
      const from = (await timeline(client, session)).length;
      expect(await turn(client, session, script), script).toBe(state);
      if (["exit", "crash", "startup"].includes(script)) {
        const pid = agentPids(server, session).at(-1);
        await server.waitForLog(
          new RegExp(`^The agent process ${pid} of session ${session} ended with`, "m"),
        );
      }
      const items = known((await timeline(client, session)).slice(from));
      if (script === "default") {
        expect(kinds(items)).toHaveLength(14);
        for (const item of items) if (item.kind === "tool") expect(item.status).toBe("done");
      }
      if (script === "errors") {
        expect(
          items
            .filter((item) => item.kind === "tool")
            .map((item) => (item as { status: string }).status),
        ).toEqual(["failed", "failed", "declined"]);
      }
    }
    for (const script of ["slow", "deaf"]) {
      await client.client.call("sessions.send", { session, text: script });
      await waitForAgentItem(client, session);
      await client.client.call("sessions.stop", { session });
      expect(states(client, session).at(-1)).toBe("stopped");
      expect(await turn(client, session, "nopartial")).toBe("done");
    }
  });
});

describe("trust", () => {
  test("in a project that is not trusted Claude Code runs with the user's setting source only", async () => {
    const server = await start();
    const client = await connect();
    const project = await addProject(client, "untrusted");
    const session = await claude(client, project, "ask");
    expect(await turn(client, session, "mode")).toBe("done");
    expect(lastAgentText(known(await timeline(client, session)))).toContain("sources: user\n");
    expect(server.stderr()).toContain(`in the mode ask, with the setting sources user\n`);
    expect(await turn(client, session, "env")).toBe("done");
    expect(lastAgentText(known(await timeline(client, session)))).toMatch(/\nsources: user$/);
  });

  test("a project answered not trusted runs the turn with the user's setting source, and stays untrusted", async () => {
    const server = await start();
    const client = await connect();
    const project = await addProject(client, "ask");
    const session = await claude(client, project, "ask");
    await client.client.call("sessions.send", { session, text: "mode" });
    const [request] = await waitForOpenRequests(client, session);
    expect(request?.details.kind).toBe("trust");
    await client.client.call("sessions.answer", {
      session,
      request: request?.request as string,
      answer: { kind: "trust", trusted: false },
    });
    await waitForState(client, session, "done");
    expect(lastAgentText(known(await timeline(client, session)))).toContain("sources: user\n");
    expect((await entityData(client, "project", project)).trust).toBe("untrusted");
    expect(agentPids(server, session)).toHaveLength(1);
  });

  test("a trust change between turns closes the process, and the next send resumes the conversation with the new sources", async () => {
    const server = await start();
    const client = await connect();
    const project = await addProject(client, "trusted");
    const session = await claude(client, project, "ask");
    expect(await turn(client, session, "mode")).toBe("done");
    expect(lastAgentText(known(await timeline(client, session)))).toContain(
      "sources: user, project, local\n",
    );
    const [pid] = agentPids(server, session);
    await client.client.call("projects.setTrust", { project, trust: "untrusted" });
    await waitUntilGone(pid as number);
    expect(isRunning(pid as number)).toBe(false);
    expect(await turn(client, session, "mode")).toBe("done");
    const text = lastAgentText(known(await timeline(client, session)));
    expect(text).toContain("sources: user\n");
    expect(text).toMatch(/resumed: [0-9a-f-]{36}$/);
    expect(agentPids(server, session)).toHaveLength(2);
  });
});

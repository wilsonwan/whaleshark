import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { maxItemBytes, type KnownItem, type TimelineItem } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import {
  claudeCodeId,
  claudeCodeName,
  notInstalledText,
  tooOldText,
  unreadableVersionText,
  untrustedText,
} from "./claude-code.ts";
import {
  bashStderr,
  bashStdout,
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
  mcpText,
  slowStart,
  standInModel,
  standInScripts,
  startupError,
  subagentClosingText,
  subagentIntroText,
  subagentReportText,
  subagentSecretText,
  todoText,
  webFetchText,
  webSearchText,
  type StandInPlayer,
} from "./claude-code-stand-in-scripts.ts";
import { maxRawLogBytes } from "./raw-log.ts";
import {
  addProject,
  agentPids,
  checkOrder,
  connect,
  dataDir,
  folder,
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
  waitUntilGone,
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

const claude = (client: Awaited<ReturnType<typeof connect>>, project?: string) =>
  startSession(client, claudeCodeId, project);

function withoutRunFields(items: TimelineItem[]): unknown[] {
  return items.map(({ id: _id, seq: _seq, rev: _rev, time: _time, ...rest }) =>
    rest.kind === "tool" ? { ...rest, duration: null } : rest,
  );
}

async function recorded(name: string, conversation: string): Promise<unknown[]> {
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
    started: {
      mode: "bypassPermissions",
      settingSources: ["user", "project", "local"],
      allowDangerouslySkipPermissions: true,
      permissionPromptTool: "stdio",
      permissionPrompts: "host",
      askWhenAutoModeCannotCheck: true,
    },
    mode: () => "bypassPermissions",
    ask: () => Promise.reject(new Error("The script asked")),
    cancel: async () => {},
    prompts: () => [],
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
      new RegExp(`^Starting Claude Code ${standInVersion} at \\S+ for session ${session}$`, "m"),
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
    const written = await recorded("default", conversation);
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
    expect(kinds(items)).toEqual(["user", "agent", "tool:other", "agent"]);
    expect(items[1]).toMatchObject({ text: subagentIntroText });
    expect(items[2]).toMatchObject({
      status: "done",
      tool: { name: "Agent", summary: "Look around", output: subagentReportText },
    });
    expect(items[3]).toMatchObject({ text: subagentClosingText });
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

describe("modes and trust", () => {
  test("offers one mode, full-access, and refuses a start in another", async () => {
    await start();
    const client = await connect();
    const { agents } = await client.client.call("agents.list", {});
    expect(agents.find((agent) => agent.id === claudeCodeId)?.permissionModes).toEqual([
      { mode: "full-access", enforcedBy: "agent" },
    ]);
    const project = await addProject(client);
    expect(
      await refusal(
        client.client.call("sessions.start", { project, agent: claudeCodeId, mode: "ask" }),
      ),
    ).toMatchObject({ code: "mode_unavailable" });
    const { entities } = await client.client.call("directory.subscribe", {});
    expect(entities.filter((entity) => entity.kind === "session")).toEqual([]);
  });

  test("in a project answered not trusted the turn fails and nothing starts, and after trusting the next send runs", async () => {
    const server = await start();
    const client = await connect();
    const project = await addProject(client, "ask");
    const session = await startSession(client, claudeCodeId, project);
    await client.client.call("sessions.send", { session, text: "default" });
    const [request] = await waitForOpenRequests(client, session);
    await client.client.call("sessions.answer", {
      session,
      request: request?.request as string,
      answer: { kind: "trust", trusted: false },
    });
    await vi.waitFor(() => expect(states(client, session).at(-1)).toBe("error"), {
      timeout: 30_000,
    });
    expect(known(await timeline(client, session)).at(-1)).toMatchObject({
      kind: "turn-end",
      outcome: "failed",
      error: untrustedText,
    });
    expect(untrustedText).toBe(
      "Claude Code cannot run in a project that is not trusted yet. Trust the project, then send the message again.",
    );
    expect(agentPids(server, session)).toEqual([]);
    expect(server.stderr()).not.toContain("Started the agent process");

    await client.client.call("projects.setTrust", { project, trust: "trusted" });
    expect(await turn(client, session, "default")).toBe("done");
    expect(agentPids(server, session)).toHaveLength(1);
  });
});

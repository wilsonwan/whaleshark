import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  maxItemBytes,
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
  askTwiceText,
  cancelQueuedCapabilities,
  contextTokensBeforeCompaction,
  closingText,
  defaultText,
  defaultThinking,
  floodBytes,
  floodOutput,
  init,
  malformedText,
  standInModel,
  standInScripts,
  subagentAskText,
  subagentReportText,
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
  isRunning,
  kinds,
  known,
  sleep,
  start,
  startSession,
  states,
  timeline,
  turn,
  useSessionServers,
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
    ultracode: () => false,
    fastMode: () => false,
    promptSuggestions: () => false,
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
    expect(states(client, session)).toEqual(["idle", "working", "working", "done"]);
    const plans = client.events.flatMap((event) =>
      event.name === "directory.changed"
        ? event.data.entities.flatMap((entity) =>
            entity.kind === "session" && entity.id === session && entity.data.plan
              ? [entity.data.plan]
              : [],
          )
        : [],
    );
    expect(plans.at(-1)).toEqual([{ text: "Read", state: "done" }]);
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
    const [user, thinking, message] = known(items);
    expect(user).toMatchObject({ kind: "user", text: "default" });
    expect(thinking).toMatchObject({ text: defaultThinking.join(""), streaming: false });
    expect(message).toMatchObject({
      author: claudeCodeName,
      model: standInModel,
      text: defaultText.join(""),
      streaming: false,
    });
    const end = known(items).at(-1);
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
      CLAUDE_CODE_RESUME_INTERRUPTED_TURN: "1",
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
    for (const removed of [
      "CLAUDECODE",
      "CLAUDE_CODE_ENTRYPOINT",
      "CLAUDE_AGENT_SDK_VERSION",
      "CLAUDE_CODE_RESUME_INTERRUPTED_TURN",
    ]) {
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
});

test.each([
  ["claude-code-missing-later", notInstalledText],
  ["claude-code-old-later", tooOldText(oldStandInVersion, "2.1.341")],
  ["claude-code-unreadable-later", unreadableVersionText],
])(
  "a program changed to %s after the session started fails the next turn with its text, and nothing starts",
  async (setup, error) => {
    const server = await start(setup);
    const client = await connect();
    const session = await claude(client);
    writeFileSync(programChangedFile(dataDir), "");
    expect(await turn(client, session, "default")).toBe("error");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "turn-end"]);
    expect(items[1]).toMatchObject({ outcome: "failed", error });
    expect(server.stderr()).not.toContain("Started the agent process");
  },
);

type Client = Awaited<ReturnType<typeof connect>>;

async function answerRequest(
  client: Client,
  session: string,
  item: RequestItem,
  answer: Answer,
): Promise<void> {
  await client.client.call("sessions.answer", { session, request: item.request, answer });
}

const allowOnce: Answer = { kind: "approval", choice: "allow-once" };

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
});

describe("trust", () => {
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

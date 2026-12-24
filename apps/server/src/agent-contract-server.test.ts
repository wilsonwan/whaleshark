import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Answer, KnownItem, PermissionMode } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { recordFolderName } from "./record/files.ts";
import { readEvents, readSpans } from "./record/test-reading.ts";
import {
  addProject,
  agentPids,
  connect,
  dataDir,
  entityData,
  known,
  start,
  startSession,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForAgentItem,
  waitForOpenRequests,
  waitForSession,
  waitUntilGone,
  waitForState,
  type RequestItem,
} from "./test-session-server.ts";
import type { ProtocolClient, ServerProcess } from "./test-support.ts";
import {
  acpOldStandInVersion,
  acpStandInVersion,
  codexStandInVersion,
  copilotStandInVersion,
  oldCodexVersion,
  oldStandInVersion,
  standInVersion,
} from "./test-setups.ts";

vi.setConfig({ testTimeout: 60_000 });

interface Check {
  readonly version?: string;
}

interface Approval {
  readonly mode: PermissionMode;
  readonly send: string;
  /** What the last item of the turn matches once the person allowed, and once they denied. */
  readonly allowed: object;
  readonly denied: object;
}

const says = (text: string) => ({ kind: "agent", text });

/**
 * What every agent adapter must do, seen from a client of the server, and how one adapter's
 * stand-in is made to do it. A behaviour an agent does not have is left out.
 */
interface AgentCase {
  readonly agent: string;
  readonly name: string;
  readonly mode?: PermissionMode;
  readonly reply: { readonly send: string; readonly text: string | RegExp };
  readonly tool: { readonly send: string; readonly kind: string };
  readonly failure: { readonly send: string; readonly error: string | RegExp };
  readonly slow: string;
  readonly resume: {
    readonly exit: string;
    readonly history: string;
    readonly resumed: string | RegExp;
  };
  readonly approval?: Approval;
  readonly context?: { readonly send: string; readonly used: number; readonly limit: number };
  readonly models?: readonly string[];
  readonly ready: Check;
  readonly outdated?: Check;
  readonly missing?: Check;
  readonly unknown?: Check;
  readonly signedOut?: Check;
}

const standInEndings = new URL("./stand-in-endings.ts", import.meta.url).href;
const detached = {
  WHALESHARK_TERMINAL_HOST: "detached",
  NODE_OPTIONS: `--import ${standInEndings}`,
};

const cases: readonly AgentCase[] = [
  {
    agent: "codex",
    name: "Codex",
    reply: { send: "history", text: "Earlier turns: 0" },
    tool: { send: "default", kind: "command" },
    failure: { send: "fail", error: "The stand-in failed on purpose\nIt was told to fail." },
    slow: "slow",
    resume: { exit: "exit", history: "history", resumed: "Earlier turns: 1" },
    approval: {
      mode: "ask",
      send: "approval",
      allowed: says("The request was answered with a result"),
      denied: says("The command was declined"),
    },
    context: { send: "usage", used: 50, limit: 4096 },
    models: ["codex-stand-in", "small", "large"],
    ready: { version: codexStandInVersion },
    outdated: { version: oldCodexVersion },
    missing: {},
    unknown: {},
    signedOut: {},
  },
  {
    agent: "opencode",
    name: "OpenCode",
    mode: "full-access",
    reply: { send: "hello", text: "Hello" },
    tool: { send: "default", kind: "command" },
    failure: { send: "fail", error: "No provider available." },
    slow: "slow",
    resume: { exit: "exit", history: "history", resumed: /^Resumed ses_/ },
    approval: {
      mode: "ask",
      send: "ask",
      allowed: { kind: "tool", status: "done" },
      denied: { kind: "tool", status: "declined" },
    },
    context: { send: "usage", used: 321, limit: 4096 },
    models: ["test/example", "test/plain"],
    ready: { version: "2.5.1" },
    outdated: { version: "1.9.0" },
    missing: {},
    unknown: {},
  },
  {
    agent: "antigravity",
    name: "Antigravity",
    reply: { send: "history", text: "Earlier turns in this session: 0." },
    tool: { send: "default", kind: "command" },
    failure: { send: "prompt-error", error: "The stand-in failed on purpose" },
    slow: "slow",
    resume: { exit: "exit", history: "history", resumed: "Earlier turns in this session: 1." },
    approval: {
      mode: "accept-edits",
      send: "ask",
      allowed: says("The permission was answered with allow_once."),
      denied: says("The permission was answered with reject_once."),
    },
    ready: { version: acpStandInVersion },
    outdated: { version: acpOldStandInVersion },
    missing: {},
    unknown: {},
    signedOut: {},
  },
  {
    agent: "acptest",
    name: "ACP",
    reply: { send: "history", text: "Earlier turns in this session: 0." },
    tool: { send: "default", kind: "command" },
    failure: { send: "prompt-error", error: "The stand-in failed on purpose" },
    slow: "slow",
    resume: { exit: "exit", history: "history", resumed: "Earlier turns in this session: 1." },
    approval: {
      mode: "ask",
      send: "ask",
      allowed: says("The permission was answered with allow_once."),
      denied: says("The permission was answered with reject_once."),
    },
    context: { send: "usage", used: 3, limit: 2 },
    models: ["one", "two", "three", "four"],
    ready: {},
  },
  {
    agent: "copilot",
    name: "GitHub Copilot",
    reply: { send: "history", text: "Earlier turns in this session: 0." },
    tool: { send: "default", kind: "command" },
    failure: { send: "prompt-error", error: "The stand-in failed on purpose" },
    slow: "slow",
    resume: { exit: "exit", history: "history", resumed: "Earlier turns in this session: 1." },
    approval: {
      mode: "ask",
      send: "ask",
      allowed: says("The permission was answered with allow_once."),
      denied: says("The permission was answered with reject_once."),
    },
    models: ["one", "two", "three", "four", "auto"],
    ready: { version: copilotStandInVersion },
    outdated: { version: acpOldStandInVersion },
    missing: {},
  },
  {
    agent: "grok",
    name: "Grok Build",
    mode: "full-access",
    reply: { send: "history", text: "Earlier turns in this session: 0." },
    tool: { send: "default", kind: "command" },
    failure: { send: "prompt-error", error: "The stand-in failed on purpose" },
    slow: "slow",
    resume: { exit: "exit", history: "history", resumed: "Earlier turns in this session: 1." },
    approval: {
      mode: "auto",
      send: "ask",
      allowed: says("The permission was answered with allow_once."),
      denied: says("The permission was answered with reject_once."),
    },
    ready: {},
  },
  {
    agent: "claudecode",
    name: "Claude Code",
    reply: { send: "recall", text: "Asked to resume none" },
    tool: { send: "default", kind: "command" },
    failure: { send: "fail", error: "The stand-in failed on purpose" },
    slow: "slow",
    resume: { exit: "exit", history: "recall", resumed: /^Asked to resume (?!none)/ },
    approval: {
      mode: "ask",
      send: "ask",
      allowed: says("The command ran."),
      denied: says("The command did not run."),
    },
    context: { send: "models", used: 50_000, limit: 200_000 },
    models: ["stand-in-large", "stand-in-small", "stand-in-refused"],
    ready: { version: standInVersion },
    outdated: { version: oldStandInVersion },
    missing: {},
    unknown: {},
    signedOut: {},
  },
  {
    agent: "pi",
    name: "Pi",
    reply: { send: "Reply", text: "ok" },
    tool: { send: "Run", kind: "command" },
    failure: { send: "fail", error: "Provider has no credentials" },
    slow: "slow",
    resume: { exit: "exit", history: "history", resumed: /^[1-9]/ },
    context: { send: "context", used: 300, limit: 2000 },
    models: ["example/vision", "other/reason/v2", "example/plain"],
    ready: { version: "1.10.0" },
    outdated: { version: "1.8.0" },
    missing: {},
  },
];

function lastOf<K extends KnownItem["kind"]>(items: KnownItem[], kind: K) {
  return items.filter((item): item is Extract<KnownItem, { kind: K }> => item.kind === kind).at(-1);
}

function choose(item: RequestItem, allows: boolean): Answer {
  if (item.details.kind !== "approval") throw new Error("Expected an approval");
  const choice = item.details.choices.find((option) => option.allows === allows);
  if (!choice) throw new Error(`The approval has no choice that ${allows ? "allows" : "denies"}`);
  return { kind: "approval", choice: choice.id };
}

function expectOneTurnOnANewProcess(session: string, pids: number[]) {
  const folder = join(dataDir, recordFolderName);
  const ofSession = <T extends { name: string; attributes: object }>(entries: T[], name: string) =>
    entries.filter(
      (entry) =>
        entry.name.split(" ")[0] === name &&
        (entry.attributes as Record<string, unknown>)["gen_ai.conversation.id"] === session,
    );
  const spans = readSpans(folder);
  const events = readEvents(folder);
  expect(ofSession(events, "invoke_agent.started")).toHaveLength(2);
  const turns = ofSession(spans, "invoke_agent");
  expect(turns).toHaveLength(2);
  const answered = turns.at(-1)!;
  expect(answered.failed).toBe(false);
  expect(answered.attributes).toMatchObject({
    "whaleshark.outcome": "done",
    "whaleshark.turn.new_process": true,
  });
  expect(answered.attributes).not.toHaveProperty(["error.type"]);
  const started = ofSession(events, "agent_process.started");
  expect(started.map(({ attributes }) => attributes["process.pid"])).toEqual(pids);
  expect(started[1]!.time).toBeGreaterThanOrEqual(answered.start);
  expect(started[1]!.time).toBeLessThanOrEqual(answered.end);
  expect(ofSession(spans, "agent_process")).toEqual([
    expect.objectContaining({
      attributes: expect.objectContaining({
        "process.pid": pids[0],
        "process.exit.signal": "SIGKILL",
      }) as unknown,
    }),
  ]);
}

describe("every agent", () => {
  useSessionServers("all");

  let server: ServerProcess | undefined;
  let client: ProtocolClient;
  let project: string;

  async function serve(): Promise<void> {
    if (server) return;
    server = await start("every-agent", detached);
    client = await connect();
    project = await addProject(client);
  }

  async function items(session: string) {
    return known(await timeline(client, session));
  }

  describe.each(cases)("$name", (agent) => {
    async function open(mode = agent.mode): Promise<string> {
      await serve();
      return startSession(client, agent.agent, project, mode);
    }

    test("the agent's check is ready", async () => {
      await serve();
      const { agents } = await client.client.call("agents.list", {});
      const row = agents.find((each) => each.id === agent.agent);
      expect(row).toMatchObject({ state: "ready" });
      if (agent.ready.version) expect(row).toMatchObject({ version: agent.ready.version });
    });

    test("a turn streams the agent's reply and ends done", async () => {
      const session = await open();
      expect(await turn(client, session, agent.reply.send)).toBe("done");
      const reply = lastOf(await items(session), "agent");
      expect(reply).toMatchObject({ streaming: false });
      expect(reply?.text).toMatch(agent.reply.text);
    });

    test("a tool the agent calls is shown and finishes", async () => {
      const session = await open();
      expect(await turn(client, session, agent.tool.send)).toBe("done");
      const tools = (await items(session)).filter((item) => item.kind === "tool");
      expect(tools).toContainEqual(
        expect.objectContaining({
          status: "done",
          tool: expect.objectContaining({ kind: agent.tool.kind }),
        }),
      );
    });

    test("an error the agent reports fails the turn with its text", async () => {
      const session = await open();
      expect(await turn(client, session, agent.failure.send)).toBe("error");
      const end = lastOf(await items(session), "turn-end");
      expect(end).toMatchObject({ outcome: "failed" });
      expect(end?.error).toMatch(agent.failure.error);
    });

    test("a stop during a turn ends it as stopped, and the next turn is served", async () => {
      const session = await open();
      const from = client.events.length;
      await client.client.call("sessions.send", { session, text: agent.slow });
      await waitForAgentItem(client, session);
      expect(await client.client.call("sessions.stop", { session })).toEqual({});
      await waitForState(client, session, "stopped", from);
      expect(lastOf(await items(session), "turn-end")).toMatchObject({ outcome: "stopped" });
      expect(await turn(client, session, agent.reply.send)).toBe("done");
    });

    test("after the agent's process exits, the next turn resumes the conversation", async () => {
      const session = await open();
      expect(await turn(client, session, agent.resume.exit)).toBe("done");
      await server?.waitForLog(
        new RegExp(`^The agent process \\d+ of session ${session} ended`, "m"),
      );
      expect(await turn(client, session, agent.resume.history)).toBe("done");
      expect(lastOf(await items(session), "agent")?.text).toMatch(agent.resume.resumed);
    });

    test.each([
      ["just before the message", "SIGKILL"],
      ["with the message unread", "SIGSTOP"],
      ["but a program it started keeps its error output open", "SIGUSR2"],
      ["but a program it started keeps its output open", "SIGIO"],
    ] as const)(
      "a message is answered by a new agent when the process ended %s",
      async (_, signal) => {
        const session = await open();
        expect(await turn(client, session, agent.reply.send)).toBe("done");
        const [pid] = agentPids(server as ServerProcess, session) as [number];
        const unread = signal === "SIGSTOP";
        const outputKeptOpen = signal === "SIGUSR2" || signal === "SIGIO";
        process.kill(outputKeptOpen ? pid : -pid, signal);
        if (outputKeptOpen) await waitUntilGone(pid);
        const from = client.events.length;
        const answered = turn(client, session, agent.resume.history);
        if (unread) {
          await waitForState(client, session, "working", from);
          await sleep(200);
          process.kill(-pid, "SIGKILL");
        }
        const state = await answered;
        const all = await items(session);
        expect(all.filter((item) => item.kind === "turn-end")).toEqual([]);
        expect(state).toBe("done");
        expect(all.filter((item) => item.kind === "user")).toHaveLength(2);
        expect(lastOf(all, "agent")?.text).toMatch(agent.resume.resumed);
        const pids = agentPids(server as ServerProcess, session);
        expect(pids).toHaveLength(2);
        await vi.waitFor(() => expectOneTurnOnANewProcess(session, pids), 10_000);
      },
    );

    test.runIf(agent.approval)(
      "an approval the person allows lets the call run, and one they deny does not",
      async () => {
        const approval = agent.approval!;
        const session = await open(approval.mode);
        for (const allows of [true, false]) {
          const from = client.events.length;
          await client.client.call("sessions.send", { session, text: approval.send });
          const [request] = await waitForOpenRequests(client, session);
          await client.client.call("sessions.answer", {
            session,
            request: request!.request,
            answer: choose(request!, allows),
          });
          await waitForState(client, session, "done", from);
          const answered = (await items(session)).find(
            (item) => item.kind === "request" && item.request === request!.request,
          );
          expect(answered).toMatchObject({ outcome: "answered", choice: { allows } });
          expect((await items(session)).at(-1)).toMatchObject(
            allows ? approval.allowed : approval.denied,
          );
        }
      },
    );

    test.runIf(agent.context)("the context the agent reports is the session's", async () => {
      const context = agent.context!;
      const session = await open();
      expect(await turn(client, session, context.send)).toBe("done");
      await waitForSession(client, session, (data) => data.context !== null, "the context");
      expect((await entityData(client, "session", session)).context).toEqual({
        used: context.used,
        limit: context.limit,
      });
    });

    test.runIf(agent.models)("the agent's models are listed", async () => {
      await open();
      const { models } = await client.client.call("agents.models", { agent: agent.agent });
      expect(models.map((model) => model.id)).toEqual(agent.models);
    });
  });

  test("a server that stops ends every agent, and after its restart each next turn resumes the conversation", async () => {
    await serve();
    const sessions = new Map<AgentCase, string>();
    for (const agent of cases) {
      const session = await startSession(client, agent.agent, project, agent.mode);
      expect(await turn(client, session, agent.reply.send), agent.name).toBe("done");
      sessions.set(agent, session);
    }
    const pids = [...sessions.values()].flatMap((session) => agentPids(server!, session));
    expect(pids.length).toBeGreaterThanOrEqual(cases.length);
    await stop(server!);
    for (const pid of pids) await waitUntilGone(pid);
    server = await start("every-agent", detached);
    client = await connect();
    for (const [agent, session] of sessions) {
      expect(await turn(client, session, agent.resume.history), agent.name).toBe("done");
      expect(lastOf(await items(session), "agent")?.text, agent.name).toMatch(agent.resume.resumed);
    }
  });
});

const checkStates = ["outdated", "missing", "unknown", "signed-out"] as const;

const checkOf = (agent: AgentCase, state: (typeof checkStates)[number]) =>
  state === "signed-out" ? agent.signedOut : agent[state];

describe.each(checkStates)("an agent whose check is %s", (state) => {
  useSessionServers("all");

  const checked = cases.flatMap((agent) => {
    const check = checkOf(agent, state);
    return check ? [{ ...agent, check }] : [];
  });

  async function listAgents() {
    await start(`agents-${state}`, detached);
    const client = await connect();
    return (await client.client.call("agents.list", {})).agents;
  }

  let listing: ReturnType<typeof listAgents> | undefined;

  test.each(checked)("is listed so for $name", async ({ agent, check }) => {
    const row = (await (listing ??= listAgents())).find((each) => each.id === agent);
    expect(row).toMatchObject({ state });
    if (check.version) expect(row).toMatchObject({ version: check.version });
  });
});

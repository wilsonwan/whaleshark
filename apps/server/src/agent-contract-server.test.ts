import type { Answer, KnownItem, PermissionMode } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import {
  addProject,
  agentPids,
  connect,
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
  readonly setup: string;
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
  readonly setup: string;
  readonly env?: Readonly<Record<string, string>>;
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

const detached = { WHALESHARK_TERMINAL_HOST: "detached" };

const cases: readonly AgentCase[] = [
  {
    agent: "codex",
    name: "Codex",
    setup: "codex",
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
    ready: { setup: "codex", version: codexStandInVersion },
    outdated: { setup: "codex-old", version: oldCodexVersion },
    missing: { setup: "codex-missing" },
    unknown: { setup: "codex-unreadable" },
    signedOut: { setup: "codex-signed-out" },
  },
  {
    agent: "opencode",
    name: "OpenCode",
    setup: "opencode",
    env: detached,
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
    ready: { setup: "opencode", version: "2.5.1" },
    outdated: { setup: "opencode-old", version: "1.9.0" },
    missing: { setup: "opencode-missing" },
    unknown: { setup: "opencode-unknown" },
  },
  {
    agent: "antigravity",
    name: "Antigravity",
    setup: "acp",
    env: detached,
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
    ready: { setup: "acp", version: acpStandInVersion },
    outdated: { setup: "acp-old", version: acpOldStandInVersion },
    missing: { setup: "acp-missing" },
    unknown: { setup: "acp-unreadable" },
    signedOut: { setup: "acp-signed-out" },
  },
  {
    agent: "acptest",
    name: "ACP",
    setup: "acp-conversation",
    env: detached,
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
    ready: { setup: "acp-conversation" },
  },
  {
    agent: "copilot",
    name: "GitHub Copilot",
    setup: "copilot-conversation",
    env: detached,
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
    ready: { setup: "acp", version: copilotStandInVersion },
    outdated: { setup: "acp-old", version: acpOldStandInVersion },
    missing: { setup: "acp-missing" },
  },
  {
    agent: "grok",
    name: "Grok Build",
    setup: "grok",
    env: detached,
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
    ready: { setup: "grok" },
  },
  {
    agent: "claudecode",
    name: "Claude Code",
    setup: "sessions",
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
    ready: { setup: "sessions", version: standInVersion },
    outdated: { setup: "claude-code-old", version: oldStandInVersion },
    missing: { setup: "claude-code-missing" },
    unknown: { setup: "claude-code-unreadable" },
    signedOut: { setup: "claude-code-signed-out" },
  },
  {
    agent: "pi",
    name: "Pi",
    setup: "pi",
    reply: { send: "Reply", text: "ok" },
    tool: { send: "Run", kind: "command" },
    failure: { send: "fail", error: "Provider has no credentials" },
    slow: "slow",
    resume: { exit: "exit", history: "history", resumed: /^[1-9]/ },
    context: { send: "context", used: 300, limit: 2000 },
    models: ["example/vision", "other/reason/v2", "example/plain"],
    ready: { setup: "pi", version: "1.10.0" },
    outdated: { setup: "pi-old", version: "1.8.0" },
    missing: { setup: "pi-missing" },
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

describe.each(cases)("$name", (agent) => {
  useSessionServers("all");

  let server: ServerProcess | undefined;
  let client: ProtocolClient;
  let project: string;

  async function open(mode = agent.mode): Promise<string> {
    if (!server) {
      server = await start(agent.setup, { ...agent.env });
      client = await connect();
      project = await addProject(client);
    }
    return startSession(client, agent.agent, project, mode);
  }

  async function items(session: string) {
    return known(await timeline(client, session));
  }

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

  test("a server that stops ends its agents, and after its restart the next turn resumes the conversation", async () => {
    const session = await open();
    expect(await turn(client, session, agent.reply.send)).toBe("done");
    const pids = agentPids(server!, session);
    expect(pids).not.toHaveLength(0);
    await stop(server!);
    for (const pid of pids) await waitUntilGone(pid);
    server = await start(agent.setup, { ...agent.env });
    client = await connect();
    expect(await turn(client, session, agent.resume.history)).toBe("done");
    expect(lastOf(await items(session), "agent")?.text).toMatch(agent.resume.resumed);
  });
});

describe.each(cases)("the check of $name", (agent) => {
  useSessionServers();

  const states = [
    ["ready", agent.ready],
    ["outdated", agent.outdated],
    ["missing", agent.missing],
    ["unknown", agent.unknown],
    ["signed-out", agent.signedOut],
  ] as const;

  test.each(states.filter(([, check]) => check !== undefined))("is %s", async (state, check) => {
    await start(check!.setup, { ...agent.env });
    const client = await connect();
    const { agents } = await client.client.call("agents.list", {});
    const row = agents.find((each) => each.id === agent.agent);
    expect(row).toMatchObject({ state });
    if (check!.version) expect(row).toMatchObject({ version: check!.version });
  });
});

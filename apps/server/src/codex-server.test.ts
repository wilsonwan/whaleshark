import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  errorCode,
  type KnownItem,
  type PermissionMode,
  type TimelineItem,
} from "@whaleshark/protocol";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { codexId, untrustedText } from "./codex.ts";
import {
  addedContent,
  addedPath,
  approvalCommand,
  closingText,
  commandPieces,
  commandText,
  defaultText,
  imagePath,
  loginStatusText,
  markExamples,
  mcpText,
  modifiedPath,
  reasoningParts,
  releaseFileName,
  searchQuery,
  slowStart,
  standInModel,
  standInStderrLine,
  startupError,
  turnRefusedText,
  type StartMode,
} from "./codex-stand-in-scripts.ts";
import { catalogueOf } from "./tools/find-tools.ts";
import { firstTools } from "./tools/first-tools.ts";
import { conversationGoneText } from "./sessions.ts";
import { maxRawLogBytes } from "./raw-log.ts";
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
  root,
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
import { codexStandInVersion } from "./test-setups.ts";
import { storedFiles, type ProtocolClient, type ServerProcess } from "./test-support.ts";

vi.setConfig({ testTimeout: 60_000 });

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

const canary = { WHALESHARK_CANARY: "canary-value-4711" };

function sharedCodex() {
  useSessionServers("all");
  let server: ServerProcess | undefined;
  let project = "";
  beforeEach(() => {
    for (const file of ["start", "steers", "step-1", "step-2", "child-starts", releaseFileName])
      rmSync(join(standInFolder(), file), { force: true });
  });
  const connected = async () => {
    if (!server) {
      server = await start("codex", canary);
      project ||= await addProject(await connect());
    }
    return { server, client: await connect(), project };
  };
  return {
    connected,
    async open(mode?: PermissionMode) {
      const opened = await connected();
      return { ...opened, session: await startSession(opened.client, codexId, project, mode) };
    },
    async stop() {
      await stop(server!);
      server = undefined;
    },
    async restart() {
      await stop(server!);
      server = await start("codex", canary);
      return connect();
    },
  };
}

describe("a turn", () => {
  const shared = sharedCodex();

  test("marks leave only browser steps and examples stay exactly as written", async () => {
    const { server, client, session } = await shared.open();
    await client.client.call("timeline.subscribe", { session });
    expect(await turn(client, session, "marks")).toBe("done");
    expect(states(client, session)).toEqual(["idle", "working", "done"]);
    const steps = await timeline(client, session);
    checkOrder(steps);
    expect(kinds(steps)).toEqual(["user", "tool:other", "tool:other", "tool:other"]);
    expect(JSON.stringify([steps, client.events])).not.toContain("::browser-complete");
    expect(await turn(client, session, "mark-examples")).toBe("done");
    const examples = known(await timeline(client, session)).slice(steps.length + 1);
    expect(examples).toMatchObject(
      markExamples.map((text) => ({ kind: "agent", text, streaming: false })),
    );
    expect(server.stderr()).not.toContain(`Dropped an event of session ${session}`);
  });

  test("an unknown completion status ends the turn without a stop", async () => {
    const { client, session } = await shared.open();
    expect(await turn(client, session, "unknown-status")).toBe("error");
    expect(states(client, session)).toEqual(["idle", "working", "error"]);
    expect(known(await timeline(client, session)).at(-1)).toMatchObject({
      kind: "turn-end",
      outcome: "failed",
      error: "Whaleshark could not tell how the Codex turn ended.",
    });
  });

  test("default goes working then done, and the timeline holds every item in its final version", async () => {
    const { server, client, session } = await shared.open();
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
      developerInstructions: "[instructions]",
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

    expect(await turn(client, session, "default")).toBe("done");
    const again = (await timeline(client, session)).slice(items.length);
    expect(withoutRunFields(again)).toEqual(withoutRunFields(items));
    expect(new Set(agentPids(server, session)).size).toBe(1);
  });

  test("startup: the turn fails with Codex's text, nothing else is added, and the next send starts a new process", async () => {
    const { server, client, session } = await shared.open();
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

  test("a missing thread clears its context across restarts", async () => {
    const { client, session } = await shared.open();
    expect(await turn(client, session, "usage")).toBe("done");
    expect((await entityData(client, "session", session)).context).toMatchObject({ used: 50 });
    await shared.stop();
    rmSync(join(standInFolder(), "threads", storedReference(session) as string));

    const resumed = (await shared.connected()).client;
    expect(await turn(resumed, session, "env")).toBe("error");
    expect(known(await timeline(resumed, session)).at(-1)).toMatchObject({
      error: conversationGoneText,
    });
    expect((await entityData(resumed, "session", session)).context).toBeNull();

    const again = await shared.restart();
    expect((await entityData(again, "session", session)).context).toBeNull();
    expect((await environment(again, session)).get("request")).toBe("thread/start");
  });

  test("env: the session's folder, app-server --listen stdio:// only, full access asked for, and no cwd named, on start and on resume", async () => {
    const opened = await shared.open();
    const { session } = opened;
    let { client } = opened;
    const started = await environment(client, session);
    expect(started.get("cwd")).toBe(folder);
    expect(started.get("arguments")).toBe("app-server --listen stdio://");
    expect(started.get("request")).toBe("thread/start");
    expect(started.get("fields")).toBe(
      "approvalPolicy, approvalsReviewer, config, developerInstructions, sandbox",
    );
    expect(started.get("instructions")).toBe(
      "Your own browser control may be unavailable in this session, so check it once before promising to use it. " +
        "If it reports that the browser access host is unavailable, do not try workarounds. " +
        "Instead, tell the person at once that opening the ChatGPT app on that computer may help " +
        "and offer Whaleshark's browser tools meanwhile if available.",
    );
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
    expect(opened.server.stderr()).not.toContain("canary-value-4711");

    client = await shared.restart();
    const again = await environment(client, session);
    expect(again.get("request")).toBe("thread/resume");
    expect(again.get("fields")).toBe(
      "approvalPolicy, approvalsReviewer, config, developerInstructions, excludeTurns, model, sandbox, threadId",
    );
    expect(again.get("instructions")).toBe(started.get("instructions"));
    expect(again.get("cwd")).toBe(folder);
    expect(again.get("arguments")).toBe("app-server --listen stdio://");
    expect(again.get("cwd named")).toBe("false");
    expect(again.get("config named")).toBe("true");
    expect(again.get("approvalPolicy")).toBe("never");
    expect(again.get("sandbox")).toBe("danger-full-access");
    expect((await shared.connected()).server.stderr()).not.toContain("canary-value-4711");
  });

  test("stop: slow, stopped, ends as stopped, sends one interrupt with the turn's id, and the same process serves the next turn", async () => {
    const { server, client, session } = await shared.open();
    await slow(client, session);
    const switchMode = () =>
      client.client.call("sessions.setMode", { session, mode: "accept-edits" });
    expect(await refusal(switchMode())).toMatchObject({ code: errorCode.agentUnavailable });
    const from = client.events.length;
    expect(await client.client.call("sessions.stop", { session })).toEqual({});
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

  test("stop: a stop asked before turn/start has returned sends one interrupt once the id arrives, and the turn ends as stopped", async () => {
    const { client, session } = await shared.open();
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

  test("trust: a project answered not trusted fails the turn the same way, and starts no process", async () => {
    const { server, client } = await shared.connected();
    const path = join(root, "asked");
    mkdirSync(path);
    writeFileSync(join(path, "AGENTS.md"), "Whistle while you work.");
    const { id: project } = (await client.client.call("projects.add", { path })).project;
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
      untrusted: true,
    });
    expect(agentPids(server, session)).toEqual([]);
  });

  test("what login status prints is in no reply and no log", async () => {
    const { server, client, session } = await shared.open();
    const reply = JSON.stringify(await client.client.call("agents.list", {}));
    expect(await turn(client, session, "default")).toBe("done");
    const logged = [
      server.stderr(),
      server.stdout(),
      readFileSync(join(dataDir, "logs", "agents.log"), "utf8"),
    ];
    for (const secret of [loginStatusText, "stand-in-secret@example.com"]) {
      expect(reply).not.toContain(secret);
      for (const text of logged) expect(text).not.toContain(secret);
    }
  });
});

describe("the mode Codex would run in", () => {
  useSessionServers();

  test.each([["other-policy", ['"on-request"', '"dangerFullAccess"']]] as const)(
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

describe("Codex conversations", () => {
  const shared = sharedCodex();
  const ready = () => shared.open();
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
  test("Codex exits after accepting the second message and never gets it twice", async () => {
    const { client, session } = await ready();
    expect(await turn(client, session, "history")).toBe("done");
    expect(await turn(client, session, "accepted-exit")).toBe("error");
    const starts = sentRequests(session).filter(({ method }) => method === "turn/start");
    expect(starts).toHaveLength(2);
  });

  test("turn-error: Codex answers turn/start with an error, the turn fails with its text, and the process serves the next turn", async () => {
    const { server, client, session } = await ready();
    expect(await turn(client, session, "turn-error")).toBe("error");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "turn-end"]);
    expect(items[1]).toMatchObject({ outcome: "failed", error: turnRefusedText });
    expect(await turn(client, session, "history")).toBe("done");
    expect(lastAgentText(await timeline(client, session))).toBe("Earlier turns: 0");
    expect(new Set(agentPids(server, session)).size).toBe(1);
  });
  test("withdrawing trust hides skills immediately and keeps the running turn's steer", async () => {
    const { client, session, project } = await ready();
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
  test("a steer without a receipt waits for Send now across a successful turn", async () => {
    const { client, session } = await ready();
    await client.client.call("sessions.send", { session, text: "steer-drop" });
    await client.client.call("sessions.send", { session, text: "models", delivery: "steer" });
    await waitForSteers(1);
    step(1);
    step(2);
    await waitForState(client, session, "error");
    const entry = (await queue(client, session))[0]!.id;
    expect(await turn(client, session, "continue")).toBe("done");
    expect(await queue(client, session)).toMatchObject([{ id: entry, held: true }]);
    const from = client.events.length;
    await client.client.call("sessions.sendQueued", { session, entry });
    await waitForState(client, session, "done", from);
    expect(lastAgentText(await timeline(client, session))).toBe(standInModel + " medium");
    expect(await queue(client, session)).toEqual([]);
  });
  test.each(["stop", "restart"])(
    "%s with a steer still pending leaves a follow-up without starting it",
    async (mode) => {
      const { client, session } = await ready();
      await client.client.call("sessions.send", { session, text: "steer-drop" });
      await client.client.call("sessions.send", { session, text: "pending", delivery: "steer" });
      await waitForSteers(1);
      let current = client;
      if (mode === "restart") current = await shared.restart();
      else await client.client.call("sessions.stop", { session });
      expect((await entityData(current, "session", session)).state).toBe(
        mode === "restart" ? "working" : "stopped",
      );
      expect(await queue(current, session)).toEqual([
        expect.objectContaining({ kind: "follow-up", text: "pending", held: true }),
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
  test("starts high, switches to no levels, resets the default on resume and limits a reroute to one turn", async () => {
    let { client, project } = await shared.connected();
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
    client = await shared.restart();
    await models(standInModel + " medium", standInModel);
    expect(
      sentRequests(session).find((call) => call.method === "thread/resume")?.params,
    ).toMatchObject({ model: standInModel, excludeTurns: true });
  });
  test("a switch that Codex refuses during a turn leaves the model of this turn and the next", async () => {
    const { client, session } = await ready();
    chooseStart("refuse-model");
    await client.client.call("sessions.send", { session, text: "steer" });
    await client.client.call("sessions.send", { session, text: "reply", delivery: "steer" });
    await waitForSteers(1);
    const change = client.client.call("sessions.setModel", {
      session,
      model: "large",
      thinkingLevel: "high",
    });
    expect(await refusal(change)).toMatchObject({ code: errorCode.modelUnavailable });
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
    ).toMatchObject({ model: standInModel });
    expect(await turn(client, session, "models")).toBe("done");
    expect(lastAgentText(await timeline(client, session))).toBe(standInModel + " medium");
  });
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
  test.each(["normal", "fail-compact", "stop-compact"] as const)(
    "manual compaction (%s) runs without a user turn",
    async (mode) => {
      const { client, session } = await ready();
      if (mode !== "normal") chooseStart(mode);
      expect(await turn(client, session, "usage")).toBe("done");
      const from = client.events.length;
      const previous = (await timeline(client, session)).length;
      const sent = sentRequests(session).length;
      await client.client.call("sessions.compact", { session });
      const failed = mode === "fail-compact";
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
  test("Send now holds an unavailable skill and explains why before the turn ends", async () => {
    const { client, session } = await ready();
    await client.client.call("sessions.send", { session, text: "steer" });
    await client.client.call("sessions.send", { session, text: "/changed", delivery: "steer" });
    await client.client.call("sessions.send", { session, text: "continue", delivery: "steer" });
    await waitForSteers(1);
    const waiting = await queue(client, session);
    const items = known(await timeline(client, session));
    step(1);
    step(2);
    await waitForState(client, session, "done");
    expect(waiting).toMatchObject([{ text: "/changed", held: true }, { text: "continue" }]);
    expect(items).toContainEqual(
      expect.objectContaining({
        kind: "notice",
        text: "The skill /changed is unavailable in Codex.",
      }),
    );
    expect(await queue(client, session)).toMatchObject([{ text: "/changed", held: true }]);
    expect(sentRequests(session).filter(({ method }) => method === "turn/start")).toHaveLength(1);
  });

  test("reopening Codex remembers a removed skill from the session list", async () => {
    const { client, session, server } = await ready();
    const directory = join(folder, ".agents/skills/temporary");
    mkdirSync(directory, { recursive: true });
    const path = join(directory, "SKILL.md");
    writeFileSync(path, "---\nname: temporary\n---\n");
    await turn(client, session, "exit");
    await waitUntilGone(agentPids(server, session)[0]!);
    rmSync(path);
    const listed = await client.client.call("sessions.commands", { session });
    expect(listed.commands.map((skill) => skill.name)).toContain("temporary");
    expect(await turn(client, session, "/temporary")).toBe("error");
    expect(sentRequests(session).filter(({ method }) => method === "turn/start")).toHaveLength(1);
  });

  test("idle Send now keeps a rejected skill and its file held for editing", async () => {
    const { client, session } = await ready();
    const file = (await client.client.upload({ name: "kept.txt", bytes: Buffer.from("notes") }))
      .attachment;
    await client.client.call("sessions.send", { session, text: "steer" });
    await client.client.call("sessions.send", {
      session,
      text: "/changed",
      delivery: "steer",
      attachments: [file.id],
    });
    await vi.waitFor(async () => expect((await queue(client, session))[0]?.held).toBe(true), {
      timeout: 10000,
    });
    step(1);
    step(2);
    await waitForState(client, session, "done");
    const [entry] = await queue(client, session);
    await client.client.call("sessions.sendQueued", { session, entry: entry!.id });
    await waitForState(client, session, "error");
    expect(await queue(client, session)).toMatchObject([
      { text: "/changed", held: true, attachments: [{ id: file.id }] },
    ]);
  });

  test("a removed skill in a draft cannot turn into ordinary text", async () => {
    const { client, session } = await ready();
    const names = async () =>
      (await client.client.call("sessions.commands", { session })).commands.map((c) => c.name);
    await turn(client, session, "skills");
    await vi.waitFor(async () => expect(await names()).toEqual(["example", "changed"]));
    await turn(client, session, "skills");
    await vi.waitFor(async () => expect(await names()).toEqual(["changed"]));
    expect(await turn(client, session, "Use /example")).toBe("error");
    expect(known(await timeline(client, session)).at(-1)).toMatchObject({
      error: "The skill /example is unavailable in Codex.",
    });
  });

  test("Codex skills on disk must be enabled even on the first turn", async () => {
    const { client, session } = await ready();
    for (const name of ["changed", "unlisted"]) {
      const directory = join(folder, ".agents/skills", name);
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, "SKILL.md"), `---\nname: ${name}\n---\n`);
    }
    const names = async () =>
      (await client.client.call("skills.list", { agent: codexId, target: { session } })).skills.map(
        (skill) => skill.name,
      );
    expect(await names()).toContain("changed");
    expect(await turn(client, session, "Use /changed")).toBe("error");
    expect(known(await timeline(client, session)).at(-1)).toMatchObject({
      outcome: "failed",
      error: "The skill /changed is unavailable in Codex.",
    });
    expect(await names()).toEqual(["example"]);
    expect(await turn(client, session, "/unlisted")).toBe("error");
    expect(sentRequests(session).some(({ method }) => method === "turn/start")).toBe(false);
    await turn(client, session, "skills");
    await vi.waitFor(async () => expect(await names()).toEqual(["changed", "example"]));
    await turn(client, session, "/changed");
    expect(lastAgentText(await timeline(client, session))).toBe(
      `$changed\nskill changed ${join(folder, ".agents/skills/changed", "SKILL.md")}`,
    );
  });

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
      `$changed @notes\nskill changed ${join(folder, ".agents/skills/changed", "SKILL.md")}`,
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
  const shared = sharedCodex();
  async function setup(
    mode: "ask" | "auto" | "accept-edits" | "full-access" = "ask",
    startup?: StartMode,
  ) {
    const { server, client, session, project } = await shared.open(mode);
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

  test("switching after a resume keeps the setup and every user's configuration byte", async () => {
    const { client, session } = await setup("ask");
    const config = join(home, ".codex");
    mkdirSync(config, { recursive: true });
    writeFileSync(join(config, "config.toml"), "sentinel");
    await turn(client, session, "mode");
    const next = await shared.restart();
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

  test("a stop interrupts without a decision, and shutdown cancels a second request before resume", async () => {
    const { client, session, send, items } = await setup();
    await send("ask");
    await client.client.call("sessions.stop", { session });
    await waitForState(client, session, "stopped");
    expect((await items()).find((i) => i.kind === "request")).toMatchObject({
      outcome: "cancelled",
    });
    expect(sentRequests(session).some((m) => m.method === "turn/interrupt")).toBe(true);
    await send("ask");
    const reference = storedReference(session);
    const next = await shared.restart();
    expect(
      known(await timeline(next, session))
        .filter((i) => i.kind === "request")
        .map((i) => i.outcome),
    ).toEqual(["cancelled", "cancelled"]);
    expect(sentRequests(session).filter((m) => String(m.id).startsWith("ask-"))).toEqual([]);
    await next.client.call("sessions.setMode", { session, mode: "auto" });
    expect(await turn(next, session, "hello")).toBe("done");
    await next.client.call("sessions.send", { session, text: "reviewed" });
    await waitForState(next, session, "needs-you");
    const resumed = known(await timeline(next, session));
    expect(resumed.at(-3)).toMatchObject({ kind: "tool", status: "declined" });
    expect(resumed.at(-1)).toMatchObject({
      kind: "request",
      outcome: "open",
      details: {
        questions: [
          {
            text: "Auto did not allow this step: Running pwd. What should the agent do now?",
          },
        ],
      },
    });
    expect(lastAgentText(resumed)).toContain("Automatic review");
    expect(sentRequests(session).find((m) => m.method === "thread/resume")?.params).toMatchObject({
      threadId: reference,
      approvalsReviewer: "auto_review",
      excludeTurns: true,
    });
  });

  test("a step that the person refused in Auto leaves the session done", async () => {
    const { client, session, send, answer, items } = await setup();
    await client.client.call("sessions.setMode", { session, mode: "auto" });
    const [prompt] = await send("ask");
    await answer(prompt!.request, "deny");
    await waitForState(client, session, "done");
    const all = await items();
    expect(all.find((item) => item.kind === "tool")).toMatchObject({ status: "declined" });
    expect(all.filter((item) => item.kind === "request")).toHaveLength(1);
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

  test.each(["withdraw"])("%s closes the request without a reply", async (script) => {
    const { client, session, send, items } = await setup();
    await send(script);
    writeFileSync(join(standInFolder(), releaseFileName), "");
    await waitForState(client, session, "done");
    expect((await items()).find((i) => i.kind === "request")).toMatchObject({
      outcome: "cancelled",
    });
    expect(sentRequests(session).some((m) => m.id === "withdrawn")).toBe(false);
  });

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
    const running = storedFiles(dataDir);
    await shared.stop();
    const files = [...running, ...storedFiles(dataDir)];
    const kept = files.filter(({ bytes }) => bytes.includes("private-stand-in-value"));
    expect(kept.map(({ path }) => path)).toEqual([]);
    expect(server.stderr()).not.toContain("private-stand-in-value");
  });
});

describe("a fresh Codex", () => {
  useSessionServers();

  test("Codex treats skills in a handover as quoted history", async () => {
    await start("every-agent");
    const client = await connect();
    const session = await startSession(client, "opencode", await addProject(client));
    const history = "Please use /changed and /example for this change.";
    expect(await turn(client, session, history)).toBe("done");
    await client.client.call("sessions.switchAgent", { session, agent: codexId });

    expect(await turn(client, session, "Continue")).toBe("done");
    expect(lastAgentText(await timeline(client, session))).toBe(closingText);
    expect(await turn(client, session, "Go on")).toBe("done");
    expect(
      sentRequests(session).findLast(({ method }) => method === "turn/start")?.params,
    ).toMatchObject({ input: [{ type: "text", text: "Go on" }] });
  });

  async function fresh() {
    await start("codex");
    const client = await connect();
    const project = await addProject(client);
    const open = async (mode: PermissionMode, startup?: StartMode) => {
      const session = await startSession(client, codexId, project, mode);
      if (startup) chooseStart(startup);
      return session;
    };
    const items = async (session: string) => known(await timeline(client, session));
    const modes = async () =>
      (await client.client.call("agents.list", {})).agents[0]?.permissionModes?.map((m) => m.mode);
    return { client, open, items, modes };
  }

  test("one listing process for two calls, two pages and no thread", async () => {
    await start("codex");
    const client = await connect();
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

  test("a refused mode narrows ask before input", async () => {
    const { client, open, modes } = await fresh();
    const session = await open("ask", "mode-refused");
    expect(await turn(client, session, "ask")).toBe("error");
    expect(sentRequests(session).some((m) => m.method === "turn/start")).toBe(false);
    expect(await modes()).toEqual(["accept-edits", "auto", "full-access"]);
    expect(
      await refusal(client.client.call("sessions.setMode", { session, mode: "ask" })),
    ).toMatchObject({ code: errorCode.modeUnavailable });
  });

  test("a switch Codex refuses narrows the modes, one it exits on does not, and both leave the stored choice alone", async () => {
    const { client, open, modes } = await fresh();
    for (const [startup, code, kept] of [
      ["switch-exit", errorCode.agentUnavailable, true],
      ["switch-refused", errorCode.modeUnavailable, false],
    ] as const) {
      const session = await open("ask", startup);
      expect(await turn(client, session, "mode")).toBe("done");
      expect(
        await refusal(client.client.call("sessions.setMode", { session, mode: "auto" })),
      ).toMatchObject({ code });
      expect((await entityData(client, "session", session)).mode).toBe("ask");
      expect((await modes())?.includes("auto")).toBe(kept);
    }
  });

  test("a sandbox error only narrows a sandboxed mode", async () => {
    const { client, open, items, modes } = await fresh();
    for (const [mode, kept] of [
      ["full-access", true],
      ["accept-edits", false],
    ] as const) {
      const session = await open(mode);
      expect(await turn(client, session, "sandbox-fail")).toBe("error");
      expect((await items(session)).at(-1)).toMatchObject({ error: "The sandbox failed" });
      expect((await modes())?.includes(mode)).toBe(kept);
    }
  });
});

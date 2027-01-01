import type { Entity, Message, OfferedMode, ProjectTrust } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import type { AgentAdapter } from "./adapter.ts";
import { commandApproval } from "./sessions-test-support.ts";
import { Directory } from "./directory.ts";
import { ExitError } from "./exit.ts";
import { modesAdapter } from "./test-adapters.ts";
import { memoryDatabase, setupConnection, setupHandlers } from "./test-connection.ts";
import { everyMode, testAdapter } from "./test-sessions.ts";

const projectId = "3b9e1f4a-62c8-4d0e-a7b5-8c1d2e3f4a5b";

const tick = () => new Promise((resolve) => setImmediate(resolve));

function connected(options: { trust?: ProjectTrust; offered?: readonly OfferedMode[] } = {}) {
  const db = memoryDatabase();
  db.prepare("INSERT INTO projects (id, name, path, trust) VALUES (?, ?, ?, ?)").run(
    projectId,
    "api",
    "/srv/api",
    options.trust ?? "trusted",
  );
  const agent = testAdapter("test", options.offered ?? everyMode);
  const checks = { count: 0 };
  const adapter: AgentAdapter = {
    ...agent.adapter,
    check: async () => {
      checks.count++;
      return { state: "ready", version: null };
    },
  };
  const directory = new Directory();
  const logs: string[] = [];
  const client = setupConnection({
    directory,
    handlers: setupHandlers({
      virtualFolders: ["/srv/api"],
      db,
      directory,
      adapters: [adapter],
      home: "/",
      dataDir: "/nonexistent",
      log: (line) => logs.push(line),
    }),
  });
  client.hello();
  let id = 1;
  const call = async (method: string, params?: unknown): Promise<Message> => {
    const request = id++;
    client.request(request, method, params);
    for (;;) {
      await tick();
      const reply = client.sent.find(
        (message) => message.type === "reply" && message.id === request,
      );
      if (reply) return reply;
    }
  };
  const start = async (mode?: string) => {
    const reply = await call("sessions.start", {
      project: projectId,
      agent: "test",
      ...(mode ? { mode } : {}),
    });
    return reply.type === "reply" ? (reply.result as { session: { id: string } })?.session.id : "";
  };
  return { call, start, directory, agent, checks, logs, db, client };
}

test("a client without session-servers cannot stop a listener and respects discovery being off", async () => {
  const { call, start } = connected();
  const session = await start();
  expect(await call("ports.stop", { session, stopToken: "unknown" })).toMatchObject({
    error: { code: "unsupported" },
  });
  expect(await call("ports.stop", { session, stopToken: "unknown", pid: 42 })).toMatchObject({
    error: { code: "invalid_params" },
  });
  expect(await call("settings.update", { discoverSessionPorts: false })).toMatchObject({
    result: {},
  });
  expect(await call("ports.list", { session })).toMatchObject({ result: { ports: [] } });
});

test("a folder can enable a computer-disabled agent but cannot bring back a removed one", async () => {
  const { call, start } = connected();
  const choose = (enabled: boolean | null) =>
    call("projects.setChoices", { project: projectId, agentOverride: { agent: "test", enabled } });
  const blocked = async () => {
    expect(await call("sessions.start", { project: projectId, agent: "test" })).toMatchObject({
      error: { code: "agent_unavailable" },
    });
  };
  await call("settings.update", { agentPreferences: { test: { off: true } } });
  await blocked();
  await choose(true);
  expect(await start()).toBeTruthy();
  await choose(null);
  await blocked();
  await choose(true);
  await call("settings.update", { agentDetails: { test: { removed: true } } });
  await blocked();
});

test("turning an agent off on the computer still lets an existing session continue", async () => {
  const { call, start, agent } = connected();
  const session = await start();
  await call("settings.update", { agentPreferences: { test: { off: true } } });
  expect(await call("sessions.send", { session, text: "continue" })).toMatchObject({ result: {} });
  expect(await call("sessions.send", { session, text: "next", delivery: "queue" })).toMatchObject({
    result: {},
  });
  agent.report({ type: "turn-ended", outcome: "done" });
  await tick();
  expect(agent.opened[0]?.turns).toEqual(["continue", "next"]);
});

test.each([false, true])(
  "a folder block holds instructions from a denial once (denial ends the turn %s)",
  async (denyStops) => {
    const { call, start, agent, directory } = connected();
    const session = await start("ask");
    await call("sessions.send", { session, text: "work" });
    const choose = (enabled: boolean) =>
      call("projects.setChoices", {
        project: projectId,
        agentOverride: { agent: "test", enabled },
      });
    const instructions = ["Only read the instructions", "Keep the tests"];
    for (const key of instructions)
      agent.report({
        type: "request",
        key,
        ...(denyStops && { denyStops }),
        details: commandApproval,
      });
    await choose(false);
    for (const instead of instructions)
      expect(
        await call("sessions.answer", {
          session,
          request: directory.get("session", session)!.data.request!.id,
          answer: { kind: "approval", choice: "no", instead },
        }),
      ).toMatchObject({ result: {} });
    expect(agent.opened[0]?.answers).toHaveLength(2);
    agent.report({ type: "turn-ended", outcome: denyStops ? "interrupted" : "done" });
    await tick();
    const queue = { result: { entries: instructions.map((text) => ({ held: true, text })) } };
    expect(await call("sessions.queue", { session })).toMatchObject(queue);
    await choose(true);
    await call("sessions.send", { session, text: "resume" });
    expect(agent.opened[0]?.turns).toEqual(["work", "resume"]);
    expect(await call("sessions.queue", { session })).toMatchObject(queue);
  },
);

test("a folder blocks waiting messages and worktree starts before they run", async () => {
  const { call, start, agent, checks } = connected();
  const session = await start();
  await call("sessions.send", { session, text: "working" });
  await tick();
  expect(await call("sessions.send", { session, text: "next", delivery: "queue" })).toMatchObject({
    result: {},
  });
  const set = (enabled: boolean | null) =>
    call("projects.setChoices", { project: projectId, agentOverride: { agent: "test", enabled } });
  expect(await set(false)).toMatchObject({ result: {} });
  const before = checks.count;
  const blocked = {
    error: { code: "agent_unavailable", message: expect.stringContaining("folder") },
  };
  expect(
    await call("sessions.start", {
      project: projectId,
      agent: "test",
      worktree: { base: { kind: "current" } },
    }),
  ).toMatchObject(blocked);
  expect(checks.count).toBe(before);
  expect(await call("sessions.send", { session, text: "more", delivery: "steer" })).toMatchObject(
    blocked,
  );
  agent.report({ type: "turn-ended", outcome: "done" });
  await tick();
  const queue = { result: { entries: [{ text: "next", held: true }] } };
  expect(await call("sessions.queue", { session })).toMatchObject(queue);
  await set(null);
  expect(await call("sessions.queue", { session })).toMatchObject(queue);
  expect(agent.opened[0]?.turns).toHaveLength(1);
});

describe("sessions.start with a mode", () => {
  test("a mode the agent does not offer is refused before the agent is checked", async () => {
    const { call, checks } = connected({ offered: [{ mode: "ask", enforcedBy: "agent" }] });
    expect(
      await call("sessions.start", { project: projectId, agent: "test", mode: "full-access" }),
    ).toMatchObject({ error: { code: "mode_unavailable" } });
    expect(checks.count).toBe(0);
    expect(
      await call("sessions.start", { project: projectId, agent: "test", mode: "ask" }),
    ).toMatchObject({ result: { session: { data: { mode: "ask" } } } });
    expect(checks.count).toBe(1);
  });

  test("a mode off the ladder is refused by the schema", async () => {
    const { call, directory } = connected();
    const seq = directory.seq;
    expect(
      await call("sessions.start", { project: projectId, agent: "test", mode: "plan" }),
    ).toMatchObject({ error: { code: "invalid_params" } });
    expect(directory.seq).toBe(seq);
  });
});

describe("agents.list", () => {
  test("each agent lists its modes, and a mode its agent refused is gone", async () => {
    const { call, start, agent } = connected();
    const listed = async () => {
      const reply = await call("agents.list");
      return reply.type === "reply"
        ? (
            reply.result as { agents: { permissionModes: OfferedMode[] }[] }
          ).agents[0]?.permissionModes.map((offer) => offer.mode)
        : undefined;
    };
    expect(await listed()).toEqual(["ask", "accept-edits", "auto", "full-access"]);
    const session = await start();
    await call("sessions.send", { session, text: "go" });
    await tick();
    agent.manual.switches = true;
    const refused = call("sessions.setMode", { session, mode: "auto" });
    await tick();
    agent.pending[0]?.settle({ outcome: "refused", text: "Auto needs another plan." });
    expect(await refused).toMatchObject({
      error: { code: "mode_unavailable", message: "Auto needs another plan." },
    });
    expect(await listed()).toEqual(["ask", "accept-edits", "full-access"]);
  });
});

test("automatic archive previews leave the directory alone and exemptions reach subscribers", async () => {
  const { call, start, directory } = connected();
  const session = await start();
  const seq = directory.seq;
  const proposal = { archiveInactive: true, archiveIdleDays: 1, archiveKeepPullRequests: false };
  expect(await call("sessions.previewArchive", proposal)).toMatchObject({ result: { count: 0 } });
  expect(
    await call("sessions.previewArchive", { ...proposal, archiveIdleDays: 1.5 }),
  ).toMatchObject({ error: { code: "invalid_params" } });
  expect(directory.seq).toBe(seq);
  for (const neverAutoArchive of [true, false]) {
    const before = directory.seq;
    expect(await call("sessions.setAutoArchive", { session, neverAutoArchive })).toMatchObject({
      result: {},
    });
    expect(directory.seq).toBeGreaterThan(before);
    expect(directory.get("session", session)?.data.neverAutoArchive ?? false).toBe(
      neverAutoArchive,
    );
  }
});

describe("settings.update", () => {
  const settingsData = (directory: Directory) => directory.get("settings", "machine")?.data;

  test("title instructions reach subscribers and unrelated updates leave both choices intact", async () => {
    const { call, directory, logs } = connected();
    const published: Entity[] = [];
    directory.subscribe(undefined, ({ entities }) => published.push(...entities));
    const computer = "Use uppercase.";
    const folder = "🌊".repeat(500);
    const project = { project: projectId };
    const edit = (titleInstructions: string) =>
      call("projects.setChoices", { ...project, titleInstructions });
    expect(await call("settings.update", { titleInstructions: computer })).toMatchObject({
      result: {},
    });
    expect(await edit(folder)).toMatchObject({ result: {} });
    expect(published).toContainEqual(
      expect.objectContaining({
        kind: "project",
        id: projectId,
        data: expect.objectContaining({ titleInstructions: folder }),
      }),
    );
    expect(published).toContainEqual(
      expect.objectContaining({
        kind: "settings",
        data: expect.objectContaining({ titleInstructions: computer }),
      }),
    );
    const before = published.length;
    for (const invalid of [folder + "!", "private draft\r"]) {
      const reply = await edit(invalid);
      expect(reply).toMatchObject({ error: { code: "invalid_params" } });
      expect(JSON.stringify(reply)).not.toContain(invalid.slice(0, 8));
    }
    expect(published).toHaveLength(before);
    await call("settings.update", { keepAwake: false });
    await call("projects.setChoices", { ...project, startMode: "ask" });
    expect(settingsData(directory)).toMatchObject({
      titleInstructions: computer,
      keepAwake: false,
    });
    expect(directory.get("project", projectId)?.data).toMatchObject({
      titleInstructions: folder,
      startMode: "ask",
    });
    expect(await edit(" \t\n")).toMatchObject({ result: {} });
    expect(published.at(-1)).toMatchObject({ kind: "project", id: projectId });
    expect(published.at(-1)?.data).not.toHaveProperty("titleInstructions");
    for (const text of [computer, folder, "private draft"])
      expect(logs.join("\n")).not.toContain(text);
  });

  test("it changes the settings entity, with one directory change, and logs each setting", async () => {
    const { call, directory, logs } = connected();
    expect(settingsData(directory)).toEqual({
      defaultPermissionMode: "full-access",
      defaultProjectTrust: "ask",
      newSessionAgent: null,
      titleWriter: null,
      titleInstructions: "",
      worktreeFolder: null,
      projectsFolder: null,
      branchPrefix: "whaleshark/",
      branchNaming: "prefix",
      branchInstructions: "",
      gitTextStyle: "repository",
      gitTextRules: "",
      pullRequestTemplate: true,
      dropAgentCredit: false,
      gitAutoPull: false,
      subagentDepth: 4,
      subagentsRunning: 4,
      subagentFailures: 3,
      continueAfterLimit: false,
      snoozeUntilLimit: false,
      archiveAfterMerge: "off",
      archiveInactive: false,
      archiveIdleDays: 7,
      archiveKeepPullRequests: false,
      archiveOnClose: false,
      worktreeSweep: false,
      worktreeIdleDays: 14,
      agentBrowserAccess: true,
      allowPortForwardStreams: true,
      discoverSessionPorts: true,
      agentSettingsAccess: "default",
      agentAnswerScope: "started",
      agentPreferences: {},
      onlyModels: {},
      agentDetails: {},
      onlyHere: [],
      quickReplies: {},
      usageSources: {},
      promptSuggestions: true,
      keepAwake: true,
      keepRecord: true,
      updateByItself: true,
      updateAgents: false,
      checkAgentUpdates: true,
    });
    const seq = directory.seq;
    expect(await call("settings.update", { defaultPermissionMode: "accept-edits" })).toMatchObject({
      result: {},
    });
    expect(settingsData(directory)).toEqual({
      defaultPermissionMode: "accept-edits",
      defaultProjectTrust: "ask",
      newSessionAgent: null,
      titleWriter: null,
      titleInstructions: "",
      worktreeFolder: null,
      projectsFolder: null,
      branchPrefix: "whaleshark/",
      branchNaming: "prefix",
      branchInstructions: "",
      gitTextStyle: "repository",
      gitTextRules: "",
      pullRequestTemplate: true,
      dropAgentCredit: false,
      gitAutoPull: false,
      subagentDepth: 4,
      subagentsRunning: 4,
      subagentFailures: 3,
      continueAfterLimit: false,
      snoozeUntilLimit: false,
      archiveAfterMerge: "off",
      archiveInactive: false,
      archiveIdleDays: 7,
      archiveKeepPullRequests: false,
      archiveOnClose: false,
      worktreeSweep: false,
      worktreeIdleDays: 14,
      agentBrowserAccess: true,
      allowPortForwardStreams: true,
      discoverSessionPorts: true,
      agentSettingsAccess: "default",
      agentAnswerScope: "started",
      agentPreferences: {},
      onlyModels: {},
      agentDetails: {},
      onlyHere: [],
      quickReplies: {},
      usageSources: {},
      promptSuggestions: true,
      keepAwake: true,
      keepRecord: true,
      updateByItself: true,
      updateAgents: false,
      checkAgentUpdates: true,
    });
    expect(directory.seq).toBe(seq + 1);
    expect(logs).toContain("Set the setting defaultPermissionMode to accept-edits");
  });

  test.each([
    ["a mode off the ladder", { defaultPermissionMode: "plan" }],
    ["an unknown name", { defaultColour: "blue" }],
    [
      "an unknown name beside a good value",
      { defaultPermissionMode: "ask", defaultColour: "blue" },
    ],
    [
      "a good value beside a bad one",
      { defaultPermissionMode: "ask", defaultProjectTrust: "never" },
    ],
    ["an excessive subagent depth", { subagentDepth: 9 }],
    ["a fractional child limit", { subagentsRunning: 1.5 }],
    ["an excessive archive threshold", { archiveIdleDays: 366 }],
    ["a zero failure streak", { subagentFailures: 0 }],
    ["nothing", {}],
  ])("%s gives invalid_params, and nothing changes", async (_, params) => {
    const { call, directory, db } = connected();
    const seq = directory.seq;
    expect(await call("settings.update", params)).toMatchObject({
      error: { code: "invalid_params" },
    });
    expect(directory.seq).toBe(seq);
    expect(db.prepare("SELECT count(*) AS n FROM settings").get()).toEqual({ n: 0 });
  });

  test("a new project and a new session take the defaults as they are then", async () => {
    const first = connected();
    expect(await first.call("projects.add", { path: "/" })).toMatchObject({
      result: { project: { trust: "ask" } },
    });
    const before = await first.start();
    expect(first.directory.get("session", before)?.data.mode).toBe("full-access");

    const { call, start, directory } = connected();
    await call("settings.update", {
      defaultPermissionMode: "accept-edits",
      defaultProjectTrust: "untrusted",
    });
    const added = await call("projects.add", { path: "/" });
    expect(added).toMatchObject({ result: { project: { trust: "untrusted" } } });
    const session = await start();
    expect(directory.get("session", session)?.data.mode).toBe("accept-edits");
  });

  test("changing the default mode leaves the sessions that exist in their modes", async () => {
    const { call, start, directory } = connected();
    const session = await start();
    await call("settings.update", { defaultPermissionMode: "ask" });
    expect(directory.get("session", session)?.data.mode).toBe("full-access");
  });
});

describe("projects.setTrust", () => {
  const trustOf = (directory: Directory) => directory.get("project", projectId)?.data.trust;

  test("it changes the project's trust as one directory change", async () => {
    const { call, directory } = connected({ trust: "ask" });
    const seq = directory.seq;
    expect(await call("projects.setTrust", { project: projectId, trust: "trusted" })).toMatchObject(
      {
        result: {},
      },
    );
    expect(trustOf(directory)).toBe("trusted");
    expect(directory.seq).toBe(seq + 1);
  });

  test("a project that does not exist is not_found, and a value off the list is invalid_params", async () => {
    const { call } = connected();
    expect(await call("projects.setTrust", { project: "nope", trust: "trusted" })).toMatchObject({
      error: { code: "not_found" },
    });
    expect(await call("projects.setTrust", { project: projectId, trust: "maybe" })).toMatchObject({
      error: { code: "invalid_params" },
    });
  });

  test("a new trust closes the idle agents of the project, and the same trust closes nothing", async () => {
    const { call, start, agent, directory } = connected({ trust: "trusted" });
    const session = await start();
    await call("sessions.send", { session, text: "go" });
    await tick();
    agent.report({ type: "turn-ended", outcome: "done" });
    const seq = directory.seq;
    await call("projects.setTrust", { project: projectId, trust: "trusted" });
    expect(directory.seq).toBe(seq);
    expect(agent.opened[0]?.closes).toBe(0);
    await call("projects.setTrust", { project: projectId, trust: "untrusted" });
    expect(agent.opened[0]?.closes).toBe(1);
  });
});

describe("building the handlers", () => {
  test("the settings come after the machine and before the projects and the sessions", () => {
    const db = memoryDatabase();
    db.prepare("INSERT INTO projects (id, name, path) VALUES (?, ?, ?)").run(
      projectId,
      "api",
      "/srv/api",
    );
    db.prepare(
      "INSERT INTO sessions (id, project_id, agent, title, state, created, last_activity, seq) VALUES (?, ?, 'test', '', 'idle', 1, 1, 0)",
    ).run("session-1", projectId);
    const directory = new Directory();
    directory.put({ kind: "machine", id: "m1", data: { name: "workstation" } });
    setupHandlers({ db, directory, adapters: [testAdapter().adapter] });
    const { result } = directory.subscribe(undefined, () => {});
    expect(result.entities.map((entity) => entity.kind)).toEqual([
      "machine",
      "settings",
      "project",
      "session",
      "mcp",
      "favorites",
    ]);
    expect(result.entities[1]).toMatchObject({ id: "machine" });
    expect(result.entities[3]).toMatchObject({ data: { mode: "full-access" } });
    expect(result.entities[2]).toMatchObject({ data: { trust: "ask" } });
  });

  test("an agent that offers no mode stops the server from starting, and puts nothing in the directory", () => {
    const directory = new Directory();
    expect(() => setupHandlers({ directory, adapters: [modesAdapter("none", [])] })).toThrow(
      ExitError,
    );
    expect(directory.seq).toBe(0);
  });

  test("an agent that offers auto enforced by the app stops the server from starting", () => {
    expect(() =>
      setupHandlers({ adapters: [modesAdapter("app", [{ mode: "auto", enforcedBy: "app" }])] }),
    ).toThrow("The agent app offers the mode auto enforced by the app");
  });
});

test("a bad price list rejects the whole settings change with a bounded message", async () => {
  const { call, directory, db, logs } = connected();
  const row = {
    agent: null,
    model: "some-model",
    input: 1,
    output: 2,
    cacheRead: 0.123456,
    cacheWrite: 10000,
  };
  const hidden = "private".repeat(2000);
  const seq = directory.seq;
  for (const priceOverrides of [
    [row, { ...row, model: "SOME-MODEL" }],
    [row, { ...row, model: "other", input: 0.1234567 }],
    [{ ...row, output: -1 }],
    [{ ...row, cacheWrite: 10000.000001 }],
    [{ ...row, model: hidden }],
    [{ ...row, [hidden]: true }],
    Array.from({ length: 201 }, (_, i) => ({ ...row, model: "m" + i })),
  ]) {
    const response = await call("settings.update", { branchPrefix: "new/", priceOverrides });
    expect(response).toMatchObject({ error: { code: "invalid_params" } });
    expect(JSON.stringify(response).length).toBeLessThan(300);
  }
  expect(directory.seq).toBe(seq);
  expect(directory.get("settings", "machine")?.data.branchPrefix).toBe("whaleshark/");
  expect(db.prepare("SELECT * FROM settings").all()).toEqual([]);
  expect(logs.join("")).not.toContain(hidden);
});

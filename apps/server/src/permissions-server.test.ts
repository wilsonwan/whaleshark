import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { errorCode, type Answer, type PermissionMode } from "@whaleshark/protocol";
import { beforeAll, describe, expect, test, vi } from "vite-plus/test";
import { settingsText } from "./fake-scripts.ts";
import {
  addProject,
  agentPids,
  connect,
  dataDir,
  directoryChanges,
  entityData,
  home,
  known,
  refusal,
  root,
  waitForUpdate,
  start,
  startSession,
  states,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForState,
} from "./test-session-server.ts";
import {
  startTestServer,
  withTimeout,
  type ProtocolClient,
  type ServerProcess,
} from "./test-support.ts";

vi.setConfig({ testTimeout: 60_000 });

const allowOnce: Answer = { kind: "approval", choice: "once" };
const noAnswers: Answer = { kind: "question", answers: null };

function callUnchecked(client: ProtocolClient, method: string, params: object): Promise<unknown> {
  return (
    client.client as unknown as { call(method: string, params: object): Promise<unknown> }
  ).call(method, params);
}

async function lastAgentText(client: ProtocolClient, session: string): Promise<string> {
  const reply = known(await timeline(client, session))
    .filter((item) => item.kind === "agent")
    .at(-1);
  if (reply?.kind !== "agent") throw new Error("The agent said nothing");
  return reply.text;
}

async function play(
  client: ProtocolClient,
  session: string,
  script: string,
): Promise<{ asked: boolean; end: string }> {
  await client.client.call("timeline.subscribe", { session });
  const from = client.events.length;
  await client.client.call("sessions.send", { session, text: script });
  return waitForUpdate(
    client,
    async () => {
      const open = known(await timeline(client, session)).filter(
        (item) => item.kind === "request" && item.outcome === "open",
      );
      const seen = states(client, session, from);
      const last = seen.at(-1);
      if (last !== undefined && last !== "working" && last !== "needs-you" && open.length === 0) {
        return { asked: seen.includes("needs-you"), end: last };
      }
      for (const item of open) {
        if (item.kind !== "request") continue;
        await client.client.call("sessions.answer", {
          session,
          request: item.request,
          answer: item.details.kind === "question" ? noAnswers : allowOnce,
        });
      }
      return undefined;
    },
    30000,
    () => `Timed out playing ${script}`,
  );
}

const defaultSettings = {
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
  agentBrowserAccess: true,
};

const sessionCount = async (client: ProtocolClient) =>
  (await client.client.call("directory.subscribe", {})).entities.filter(
    (entity) => entity.kind === "session",
  ).length;

describe("on one server", () => {
  useSessionServers("all");

  let server: ServerProcess;
  let client: ProtocolClient;
  let project: string;

  beforeAll(async () => {
    server = await start();
    client = await connect();
    project = await addProject(client);
  });

  const open = (mode?: PermissionMode) => startSession(client, "fake", project, mode);

  async function addFolder(name: string): Promise<{ id: string; path: string }> {
    const path = join(root, name);
    mkdirSync(path);
    const { id } = (await client.client.call("projects.add", { path })).project;
    return { id, path };
  }

  test("in each mode, the fake's approval, edit and question scripts ask as the mode says", async () => {
    const cases: [PermissionMode, string, boolean][] = [
      ["full-access", "approval", false],
      ["full-access", "edit", false],
      ["full-access", "question", true],
      ["accept-edits", "approval", true],
      ["accept-edits", "edit", false],
      ["accept-edits", "question", true],
      ["ask", "approval", true],
      ["ask", "edit", true],
      ["ask", "question", true],
    ];
    const outcomes = [];
    for (const [mode, script] of cases) {
      const session = await open(mode);
      outcomes.push([mode, script, await play(client, session, script)]);
    }
    expect(outcomes).toEqual(
      cases.map(([mode, script, asked]) => [mode, script, { asked, end: "done" }]),
    );
  });

  test("settings reports the mode the fake opened in and the mode it is in after a start", async () => {
    const session = await open("ask");
    expect((await entityData(client, "session", session)).mode).toBe("ask");
    expect(await turn(client, session, "settings")).toBe("done");
    expect(await lastAgentText(client, session)).toBe(
      settingsText({ mode: "ask", trusted: true }, "ask"),
    );
  });

  test("a switch during slow reaches the running fake, and the directory shows it", async () => {
    const session = await open();
    expect((await entityData(client, "session", session)).mode).toBe("full-access");
    const from = client.events.length;
    await client.client.call("sessions.send", { session, text: "slow" });
    await waitForState(client, session, "working", from);
    expect(await client.client.call("sessions.setMode", { session, mode: "ask" })).toEqual({});
    expect((await entityData(client, "session", session)).mode).toBe("ask");
    expect(server.stderr()).toContain(`Set the mode of session ${session} to ask`);
    await client.client.call("sessions.stop", { session });
    expect(await turn(client, session, "settings")).toBe("done");
    expect(await lastAgentText(client, session)).toBe(
      settingsText({ mode: "full-access", trusted: true }, "ask"),
    );
    expect(new Set(agentPids(server, session)).size).toBe(1);
  });

  test("a switch between turns reaches the open fake", async () => {
    const session = await open("ask");
    expect(await turn(client, session, "silent")).toBe("done");
    await client.client.call("sessions.setMode", { session, mode: "accept-edits" });
    expect(await turn(client, session, "settings")).toBe("done");
    expect(await lastAgentText(client, session)).toBe(
      settingsText({ mode: "ask", trusted: true }, "accept-edits"),
    );
    expect(new Set(agentPids(server, session)).size).toBe(1);
  });

  test("a mode the fake does not offer is mode_unavailable at a start, which makes no session, and at a switch, which keeps the stored mode", async () => {
    const before = await sessionCount(client);
    expect(
      await refusal(client.client.call("sessions.start", { project, agent: "fake", mode: "auto" })),
    ).toMatchObject({ code: errorCode.modeUnavailable });
    expect(await sessionCount(client)).toBe(before);

    const session = await open("ask");
    expect(
      await refusal(client.client.call("sessions.setMode", { session, mode: "auto" })),
    ).toMatchObject({ code: errorCode.modeUnavailable });
    expect(
      await refusal(callUnchecked(client, "sessions.setMode", { session, mode: "plan" })),
    ).toMatchObject({ code: errorCode.invalidParams });
    expect((await entityData(client, "session", session)).mode).toBe("ask");
  });

  test("a switch of an idle session with no agent open is stored at once, and the fake opens in it", async () => {
    const session = await open();
    await client.client.call("sessions.setMode", { session, mode: "accept-edits" });
    expect((await entityData(client, "session", session)).mode).toBe("accept-edits");
    expect(agentPids(server, session)).toEqual([]);
    expect(await turn(client, session, "settings")).toBe("done");
    expect(await lastAgentText(client, session)).toBe(
      settingsText({ mode: "accept-edits", trusted: true }, "accept-edits"),
    );
  });

  test("a fake that exits during a switch fails it with agent_unavailable, stores nothing, and agents.list still shows its three modes in the ladder's order", async () => {
    const session = await open();
    const from = client.events.length;
    await client.client.call("sessions.send", { session, text: "switch-exit" });
    await waitForState(client, session, "working", from);
    expect(
      await refusal(client.client.call("sessions.setMode", { session, mode: "ask" })),
    ).toMatchObject({ code: errorCode.agentUnavailable });
    expect((await entityData(client, "session", session)).mode).toBe("full-access");
    expect(server.stderr()).toContain(`Could not switch session ${session} to the mode ask`);
    expect(server.stderr()).not.toContain("Stopped offering");
    const { agents } = await client.client.call("agents.list", {});
    expect(agents.find((agent) => agent.id === "fake")?.permissionModes).toEqual([
      { mode: "ask", enforcedBy: "agent" },
      { mode: "accept-edits", enforcedBy: "agent" },
      { mode: "full-access", enforcedBy: "agent" },
    ]);
  });

  test("a settings update with an unknown name, a bad value, a good setting beside a bad one, or nothing is invalid_params, and nothing changes", async () => {
    const before = await entityData(client, "settings", "machine");
    const from = client.events.length;
    const logFrom = server.stderr().length;
    for (const params of [
      { somethingElse: true },
      { defaultPermissionMode: "plan" },
      { defaultProjectTrust: "maybe" },
      {},
      { defaultProjectTrust: "trusted", defaultPermissionMode: "plan" },
    ]) {
      expect(
        await refusal(callUnchecked(client, "settings.update", params)),
        JSON.stringify(params),
      ).toMatchObject({ code: errorCode.invalidParams });
    }
    expect(await entityData(client, "settings", "machine")).toEqual(before);
    expect(directoryChanges(client, from)).toEqual([]);
    expect(server.stderr().slice(logFrom)).not.toContain("Set the setting");
  });

  test("a new project and a new session take the new defaults, auto falling back to accept-edits", async () => {
    await client.client.call("settings.update", {
      defaultPermissionMode: "auto",
      defaultProjectTrust: "untrusted",
    });
    const other = await addFolder("defaults");
    expect((await entityData(client, "project", other.id)).trust).toBe("untrusted");
    const session = await startSession(client, "fake", other.id);
    expect((await entityData(client, "session", session)).mode).toBe("accept-edits");
  });

  test("one line for each mode, trust and setting change, and no message text or folder next to a trust", async () => {
    const logFrom = server.stderr().length;
    const outFrom = server.stdout().length;
    const other = await addFolder("logging");
    const session = await startSession(client, "fake", other.id, "full-access");
    await client.client.call("projects.setTrust", { project: other.id, trust: "trusted" });
    await client.client.call("sessions.setMode", { session, mode: "ask" });
    await client.client.call("projects.setTrust", { project: other.id, trust: "untrusted" });
    await client.client.call("settings.update", {
      defaultPermissionMode: "full-access",
      defaultProjectTrust: "trusted",
    });
    const secret = "confidential-note-7731";
    expect(await turn(client, session, secret)).toBe("done");

    const log = server.stderr().slice(logFrom) + server.stdout().slice(outFrom);
    const lines = log.split("\n");
    const count = (line: string) => lines.filter((each) => each === line).length;
    expect(count(`Set the mode of session ${session} to ask`)).toBe(1);
    expect(count(`Set the trust of the project ${other.id} to untrusted`)).toBe(1);
    expect(count("Set the setting defaultPermissionMode to full-access")).toBe(1);
    expect(count("Set the setting defaultProjectTrust to trusted")).toBe(1);
    expect(log).not.toContain(secret);
    expect(lines.filter((line) => /trust/i.test(line) && line.includes(other.path))).toEqual([]);
  });
});

describe("on a server of its own", () => {
  useSessionServers();

  test("a project's own mode counts for its new sessions until it is taken back, also after a restart", async () => {
    const first = await start();
    const one = await connect();
    const project = await addProject(one);
    const modeIn = async (client: ProtocolClient) =>
      (await entityData(client, "session", await startSession(client, "fake", project))).mode;
    expect(await modeIn(one)).toBe("full-access");
    await one.client.call("projects.setChoices", { project, startMode: "ask" });
    expect(await entityData(one, "project", project)).toMatchObject({ startMode: "ask" });
    expect(await modeIn(one)).toBe("ask");
    await stop(first);

    await start();
    const later = await connect();
    expect(await modeIn(later)).toBe("ask");
    await later.client.call("projects.setChoices", { project, startMode: null });
    expect(await modeIn(later)).toBe("full-access");
  });

  test("a settings update changes the settings entity for every subscriber, and a restart keeps it", async () => {
    const first = await start();
    const one = await connect();
    const two = await connect();
    expect(await entityData(one, "settings", "machine")).toEqual(defaultSettings);
    const fromOne = one.events.length;
    const fromTwo = two.events.length;
    expect(
      await one.client.call("settings.update", {
        defaultPermissionMode: "ask",
        archiveAfterMerge: "week",
      }),
    ).toEqual({});
    const changed = { ...defaultSettings, defaultPermissionMode: "ask", archiveAfterMerge: "week" };
    for (const [client, from] of [
      [one, fromOne],
      [two, fromTwo],
    ] as const) {
      await vi.waitFor(() => expect(directoryChanges(client, from)).toEqual(["settings"]), {
        timeout: 10_000,
      });
      const change = client.events
        .slice(from)
        .flatMap((event) => (event.name === "directory.changed" ? event.data.entities : []));
      expect(change).toEqual([
        expect.objectContaining({ kind: "settings", id: "machine", data: changed }),
      ]);
    }
    expect(first.stderr()).toContain("Set the setting defaultPermissionMode to ask");
    await stop(first);

    await start();
    const later = await connect();
    expect(await entityData(later, "settings", "machine")).toEqual(changed);
  });

  test("the no-modes and app-enforced-auto setups do not start, and say why", async () => {
    const checks = [
      ["no-modes", /The agent no-modes offers no permission mode/],
      ["app-enforced-auto", /The agent app-auto offers the mode auto enforced by the app/],
    ] as const;
    await Promise.all(
      checks.map(async ([setup, message]) => {
        const server = startTestServer(setup, ["run", "--data-dir", join(dataDir, setup)], {
          env: { HOME: home },
        });
        const { code } = await withTimeout(server.exited, 20_000, "the server to exit");
        expect(code, setup).not.toBe(0);
        expect(server.stderr()).toMatch(message);
        expect(server.stderr()).not.toContain("Listening on ");
      }),
    );
  });
});

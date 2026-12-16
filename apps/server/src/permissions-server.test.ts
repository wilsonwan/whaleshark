import { readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { errorCode, type Answer, type PermissionMode } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { latestVersion, migrations } from "./migrations.ts";
import { settingsText } from "./fake-scripts.ts";
import {
  addProject,
  agentPids,
  connect,
  dataDir,
  directoryChanges,
  entityData,
  folder,
  home,
  known,
  refusal,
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
import { startTestServer, withTimeout, type ProtocolClient } from "./test-support.ts";

vi.setConfig({ testTimeout: 60_000 });

useSessionServers();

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

describe("modes", () => {
  test.each<[PermissionMode, string, boolean]>([
    ["full-access", "approval", false],
    ["full-access", "edit", false],
    ["full-access", "question", true],
    ["accept-edits", "approval", true],
    ["accept-edits", "edit", false],
    ["accept-edits", "question", true],
    ["ask", "approval", true],
    ["ask", "edit", true],
    ["ask", "question", true],
  ])("in %s the fake's %s script asks: %s", async (mode, script, asks) => {
    await start();
    const client = await connect();
    const session = await startSession(client, "fake", undefined, mode);
    expect(await play(client, session, script)).toEqual({ asked: asks, end: "done" });
  });

  test("settings reports the mode the fake opened in and the mode it is in after a start", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client, "fake", undefined, "ask");
    expect((await entityData(client, "session", session)).mode).toBe("ask");
    expect(await turn(client, session, "settings")).toBe("done");
    expect(await lastAgentText(client, session)).toBe(
      settingsText({ mode: "ask", trusted: true }, "ask"),
    );
  });

  test("a switch during slow reaches the running fake, and the directory shows it", async () => {
    const server = await start();
    const client = await connect();
    const session = await startSession(client);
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
    const server = await start();
    const client = await connect();
    const session = await startSession(client, "fake", undefined, "ask");
    expect(await turn(client, session, "silent")).toBe("done");
    await client.client.call("sessions.setMode", { session, mode: "accept-edits" });
    expect(await turn(client, session, "settings")).toBe("done");
    expect(await lastAgentText(client, session)).toBe(
      settingsText({ mode: "ask", trusted: true }, "accept-edits"),
    );
    expect(new Set(agentPids(server, session)).size).toBe(1);
  });

  test("a start with auto, which the fake does not offer, is mode_unavailable and makes no session", async () => {
    await start();
    const client = await connect();
    const project = await addProject(client);
    expect(
      await refusal(client.client.call("sessions.start", { project, agent: "fake", mode: "auto" })),
    ).toMatchObject({ code: errorCode.modeUnavailable });
    const { entities } = await client.client.call("directory.subscribe", {});
    expect(entities.filter((entity) => entity.kind === "session")).toEqual([]);
  });

  test("a start with no mode, the default set to auto, gets accept-edits", async () => {
    await start();
    const client = await connect();
    await client.client.call("settings.update", { defaultPermissionMode: "auto" });
    const session = await startSession(client);
    expect((await entityData(client, "session", session)).mode).toBe("accept-edits");
  });

  test("a switch to a mode the fake does not offer is mode_unavailable, and the stored mode stays", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client, "fake", undefined, "ask");
    expect(
      await refusal(client.client.call("sessions.setMode", { session, mode: "auto" })),
    ).toMatchObject({ code: errorCode.modeUnavailable });
    expect(
      await refusal(callUnchecked(client, "sessions.setMode", { session, mode: "plan" })),
    ).toMatchObject({ code: errorCode.invalidParams });
    expect((await entityData(client, "session", session)).mode).toBe("ask");
  });

  test("a switch of an idle session with no agent open is stored at once, and the fake opens in it", async () => {
    const server = await start();
    const client = await connect();
    const session = await startSession(client);
    await client.client.call("sessions.setMode", { session, mode: "accept-edits" });
    expect((await entityData(client, "session", session)).mode).toBe("accept-edits");
    expect(agentPids(server, session)).toEqual([]);
    expect(await turn(client, session, "settings")).toBe("done");
    expect(await lastAgentText(client, session)).toBe(
      settingsText({ mode: "accept-edits", trusted: true }, "accept-edits"),
    );
  });

  test("a fake that exits during a switch fails it with agent_unavailable, stores nothing and narrows nothing", async () => {
    const server = await start();
    const client = await connect();
    const session = await startSession(client);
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
    expect(
      (agents.find((agent) => agent.id === "fake")?.permissionModes ?? []).map(
        (offer) => offer.mode,
      ),
    ).toContain("ask");
  });

  test("agents.list shows the fake's three modes, in the ladder's order", async () => {
    await start();
    const client = await connect();
    const { agents } = await client.client.call("agents.list", {});
    expect(agents.find((agent) => agent.id === "fake")?.permissionModes).toEqual([
      { mode: "ask", enforcedBy: "agent" },
      { mode: "accept-edits", enforcedBy: "agent" },
      { mode: "full-access", enforcedBy: "agent" },
    ]);
  });
});

describe("settings", () => {
  test("an update changes the settings entity for every subscriber, and a restart keeps it", async () => {
    const first = await start();
    const one = await connect();
    const two = await connect();
    expect(await entityData(one, "settings", "machine")).toEqual({
      defaultPermissionMode: "full-access",
      defaultProjectTrust: "ask",
      newSessionAgent: null,
      worktreeFolder: null,
      branchPrefix: "ws/",
      branchNaming: "prefix",
      branchInstructions: "",
      subagentDepth: 4,
      subagentsRunning: 4,
      subagentFailures: 3,
      continueAfterLimit: false,
      snoozeUntilLimit: false,
      worktreeSweep: false,
      worktreeIdleDays: 14,
      allowPortForwardStreams: true,
      agentSettingsAccess: "default",
      agentAnswerScope: "started",
      agentPreferences: {},
      promptSuggestions: true,
    });
    const fromOne = one.events.length;
    const fromTwo = two.events.length;
    expect(await one.client.call("settings.update", { defaultPermissionMode: "ask" })).toEqual({});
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
        expect.objectContaining({
          kind: "settings",
          id: "machine",
          data: {
            defaultPermissionMode: "ask",
            defaultProjectTrust: "ask",
            newSessionAgent: null,
            worktreeFolder: null,
            branchPrefix: "ws/",
            branchNaming: "prefix",
            branchInstructions: "",
            subagentDepth: 4,
            subagentsRunning: 4,
            subagentFailures: 3,
            continueAfterLimit: false,
            snoozeUntilLimit: false,
            worktreeSweep: false,
            worktreeIdleDays: 14,
            allowPortForwardStreams: true,
            agentSettingsAccess: "default",
            agentAnswerScope: "started",
            agentPreferences: {},
            promptSuggestions: true,
          },
        }),
      ]);
    }
    expect(first.stderr()).toContain("Set the setting defaultPermissionMode to ask");
    await stop(first);

    await start();
    const later = await connect();
    expect(await entityData(later, "settings", "machine")).toEqual({
      defaultPermissionMode: "ask",
      defaultProjectTrust: "ask",
      newSessionAgent: null,
      worktreeFolder: null,
      branchPrefix: "ws/",
      branchNaming: "prefix",
      branchInstructions: "",
      subagentDepth: 4,
      subagentsRunning: 4,
      subagentFailures: 3,
      continueAfterLimit: false,
      snoozeUntilLimit: false,
      worktreeSweep: false,
      worktreeIdleDays: 14,
      allowPortForwardStreams: true,
      agentSettingsAccess: "default",
      agentAnswerScope: "started",
      agentPreferences: {},
      promptSuggestions: true,
    });
  });

  test("a new project and a new session take the new defaults", async () => {
    await start();
    const client = await connect();
    await client.client.call("settings.update", {
      defaultPermissionMode: "accept-edits",
      defaultProjectTrust: "untrusted",
    });
    const project = await addProject(client, "ask");
    expect((await entityData(client, "project", project)).trust).toBe("untrusted");
    const session = await startSession(client, "fake", project);
    expect((await entityData(client, "session", session)).mode).toBe("accept-edits");
  });

  test.each([
    ["an unknown name", { somethingElse: true }],
    ["the mode plan", { defaultPermissionMode: "plan" }],
    ["a trust that is not one", { defaultProjectTrust: "maybe" }],
    ["no setting at all", {}],
    [
      "a good setting beside a bad one",
      { defaultProjectTrust: "trusted", defaultPermissionMode: "plan" },
    ],
  ])("%s is invalid_params, and nothing changes", async (_label, params) => {
    const server = await start();
    const client = await connect();
    const before = await entityData(client, "settings", "machine");
    const from = client.events.length;
    expect(await refusal(callUnchecked(client, "settings.update", params))).toMatchObject({
      code: errorCode.invalidParams,
    });
    expect(await entityData(client, "settings", "machine")).toEqual(before);
    expect(directoryChanges(client, from)).toEqual([]);
    expect(server.stderr()).not.toContain("Set the setting");
  });
});

describe("migration 6", () => {
  test("a database at version 5 is backed up and migrated, every project ask and every session full-access", async () => {
    const old = await start("real-five");
    await stop(old);
    const project = "4c1d2e3f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
    const session = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
    const dbPath = join(dataDir, "server.db");
    const db = new DatabaseSync(dbPath);
    expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(5);
    db.prepare("INSERT INTO projects (id, name, path) VALUES (?, 'project', ?)").run(
      project,
      folder,
    );
    db.prepare(
      "INSERT INTO sessions (id, project_id, agent, title, state, created, last_activity, seq) VALUES (?, ?, 'fake', '', 'idle', 1, 1, 0)",
    ).run(session, project);
    db.close();

    const server = await start();
    expect(server.stderr()).toContain(
      "Running migration 6: add project trust, session modes and the settings table",
    );
    const backups = readdirSync(join(dataDir, "backups"));
    expect(backups).toEqual([expect.stringMatching(/^server-v5-\d{8}T\d{6}Z\.db$/)]);
    const backup = new DatabaseSync(join(dataDir, "backups", backups[0] ?? ""), { readOnly: true });
    expect(backup.prepare("PRAGMA user_version").get()?.user_version).toBe(5);
    backup.close();

    const client = await connect();
    expect((await entityData(client, "project", project)).trust).toBe("ask");
    expect((await entityData(client, "session", session)).mode).toBe("full-access");
    expect(await entityData(client, "settings", "machine")).toEqual({
      defaultPermissionMode: "full-access",
      defaultProjectTrust: "ask",
      newSessionAgent: null,
      worktreeFolder: null,
      branchPrefix: "ws/",
      branchNaming: "prefix",
      branchInstructions: "",
      subagentDepth: 4,
      subagentsRunning: 4,
      subagentFailures: 3,
      continueAfterLimit: false,
      snoozeUntilLimit: false,
      worktreeSweep: false,
      worktreeIdleDays: 14,
      allowPortForwardStreams: true,
      agentSettingsAccess: "default",
      agentAnswerScope: "started",
      agentPreferences: {},
      promptSuggestions: true,
    });
    const migrated = new DatabaseSync(dbPath, { readOnly: true });
    expect(migrated.prepare("PRAGMA user_version").get()?.user_version).toBe(
      latestVersion(migrations),
    );
    expect(migrated.prepare("SELECT trust FROM projects").all()).toEqual([{ trust: "ask" }]);
    expect(migrated.prepare("SELECT mode FROM sessions").all()).toEqual([{ mode: "full-access" }]);
    expect(migrated.prepare("SELECT count(*) AS count FROM settings").get()?.count).toBe(0);
    migrated.close();
  });
});

describe("start checks", () => {
  test.each([
    ["no-modes", /The agent no-modes offers no permission mode/],
    ["app-enforced-auto", /The agent app-auto offers the mode auto enforced by the app/],
  ])("the %s setup does not start, and says why", async (setup, message) => {
    const server = startTestServer(setup, ["run", "--data-dir", dataDir], { env: { HOME: home } });
    const { code } = await withTimeout(server.exited, 20_000, "the server to exit");
    expect(code).not.toBe(0);
    expect(server.stderr()).toMatch(message);
    expect(server.stderr()).not.toContain("Listening on ");
  });
});

describe("logging", () => {
  test("one line for each mode, trust and setting change, and no message text or folder next to a trust", async () => {
    const server = await start();
    const client = await connect();
    const project = await addProject(client, "ask");
    const session = await startSession(client, "fake", project);
    await client.client.call("sessions.setMode", { session, mode: "ask" });
    await client.client.call("projects.setTrust", { project, trust: "untrusted" });
    await client.client.call("settings.update", {
      defaultPermissionMode: "auto",
      defaultProjectTrust: "trusted",
    });
    const secret = "confidential-note-7731";
    expect(await turn(client, session, secret)).toBe("done");

    const log = server.stderr() + server.stdout();
    const lines = log.split("\n");
    const count = (line: string) => lines.filter((each) => each === line).length;
    expect(count(`Set the mode of session ${session} to ask`)).toBe(1);
    expect(count(`Set the trust of the project ${project} to untrusted`)).toBe(1);
    expect(count("Set the setting defaultPermissionMode to auto")).toBe(1);
    expect(count("Set the setting defaultProjectTrust to trusted")).toBe(1);
    expect(log).not.toContain(secret);
    expect(lines.filter((line) => /trust/i.test(line) && line.includes(folder))).toEqual([]);
  });
});

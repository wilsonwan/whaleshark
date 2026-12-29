import { existsSync } from "node:fs";
import { mkdir, realpath } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { maxAgentPreferencesBytes, maxAgentVariables } from "../packages/protocol/src/index";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
} from "vite-plus/test";
import { machineName } from "../apps/server/src/machine";
import {
  killStartedServers,
  removeIsolatedEnvironment,
  startListening,
  startServer,
  temporaryFolder,
  type ServerProcess,
} from "../apps/server/src/test-support";
import { noArchived } from "../apps/web/src/sessions/data";
import { connectDesktop, fastBackoff, live, status, until, type Desktop } from "./desktop-support";

let folder: { path: string; remove: () => Promise<void> };
let dataDir: string;
let socketPath: string;
let desktop: Desktop | undefined;
let server: ServerProcess | undefined;

beforeEach(async () => {
  folder = await temporaryFolder();
  dataDir = join(folder.path, "data");
  socketPath = join(dataDir, "server.sock");
});
afterEach(async () => {
  desktop?.close();
  desktop = undefined;
  killStartedServers();
  server = undefined;
  await folder.remove();
});
afterAll(removeIsolatedEnvironment);

describe("the desktop app and a real server", () => {
  test("connects, keeps its data across a stop and a kill, and catches up after a lost connection", async () => {
    desktop = connectDesktop(socketPath, fastBackoff);
    await until(() => status(desktop!).state.state === "not-running", "not-running");

    server = await startListening(dataDir);
    const first = await live(desktop);
    expect(status(desktop).machine).toBe(machineName(hostname()));
    expect(desktop.source.getState()).toEqual({
      machines: [],
      mcp: { servers: [], switches: [] },
      projects: [],
      sessions: [],
      settings: {
        titleWriter: null,
        defaultPermissionMode: "full-access",
        defaultProjectTrust: "ask",
        newSessionAgent: null,
        worktreeFolder: null,
        projectsFolder: null,
        branchPrefix: "whaleshark/",
        branchNaming: "prefix",
        branchInstructions: "",
        worktreeIdleDays: 14,
        worktreeSweep: false,
        updateAgents: false,
        updateByItself: true,
        continueAfterLimit: false,
        snoozeUntilLimit: false,
        allowPortForwardStreams: true,
        archiveAfterMerge: "off",
        subagentDepth: 4,
        subagentsRunning: 4,
        subagentFailures: 3,
        agentSettingsAccess: "default",
        agentAnswerScope: "started",
        agentPreferences: {},
        onlyModels: {},
        agentDetails: {},
        onlyHere: [],
        promptSuggestions: true,
        keepAwake: true,
        keepRecord: true,
        quickReplies: {},
        usageSources: {},
      },
      archivedCount: 0,
      archived: noArchived,
    });
    const firstEpoch = desktop.source.cursor?.epoch;

    server.child.kill("SIGTERM");
    expect((await server.exited).code).toBe(0);
    await until(() => status(desktop!).state.state === "not-running", "not-running after a stop");
    expect(status(desktop).state).toMatchObject({ connectedBefore: true });
    expect(status(desktop).live).toBe(false);
    expect(status(desktop).machine).toBe(machineName(hostname()));
    expect(desktop.source.getState()).toEqual({
      machines: [],
      mcp: { servers: [], switches: [] },
      projects: [],
      sessions: [],
      settings: {
        titleWriter: null,
        defaultPermissionMode: "full-access",
        defaultProjectTrust: "ask",
        newSessionAgent: null,
        worktreeFolder: null,
        projectsFolder: null,
        branchPrefix: "whaleshark/",
        branchNaming: "prefix",
        branchInstructions: "",
        worktreeIdleDays: 14,
        worktreeSweep: false,
        updateAgents: false,
        updateByItself: true,
        continueAfterLimit: false,
        snoozeUntilLimit: false,
        allowPortForwardStreams: true,
        archiveAfterMerge: "off",
        subagentDepth: 4,
        subagentsRunning: 4,
        subagentFailures: 3,
        agentSettingsAccess: "default",
        agentAnswerScope: "started",
        agentPreferences: {},
        onlyModels: {},
        agentDetails: {},
        onlyHere: [],
        promptSuggestions: true,
        keepAwake: true,
        keepRecord: true,
        quickReplies: {},
        usageSources: {},
      },
      archivedCount: 0,
      archived: noArchived,
    });

    server = await startListening(dataDir);
    const second = await live(desktop, first);
    expect(desktop.outcomesOf("directory.subscribe").at(-1)).toMatchObject({
      outcome: "result",
      connection: second,
      result: { reset: true },
    });
    expect(desktop.source.cursor?.epoch).not.toBe(firstEpoch);

    // SIGKILL leaves the socket file behind: the connection is refused, so not running.
    server.child.kill("SIGKILL");
    await server.exited;
    expect(existsSync(socketPath)).toBe(true);
    await until(() => status(desktop!).state.state === "not-running", "not-running after a kill");
    server = await startListening(dataDir);
    const third = await live(desktop, second);

    const epoch = desktop.source.cursor?.epoch;
    desktop.dropSocket();
    await live(desktop, third);
    expect(desktop.outcomesOf("directory.subscribe").at(-1)).toMatchObject({
      outcome: "result",
      result: { reset: false, epoch },
    });
  }, 60_000);
});

async function twoDesktops() {
  server = await startListening(dataDir);
  desktop = connectDesktop(socketPath);
  const other = connectDesktop(socketPath);
  onTestFinished(() => other.close());
  await Promise.all([live(desktop), live(other)]);
  return [desktop.source, other.source] as const;
}

test("two desktops keep independent agent changes from the same starting settings", async () => {
  const [one, two] = await twoDesktops();
  const hidden = { hidden: ["a"] };
  expect(
    await one.updateSettings({
      agentPreferences: { fake: hidden },
      changed: { agentPreferences: ["fake/hidden"] },
    }),
  ).toMatchObject({ ok: true });
  expect(
    await two.updateSettings({
      agentPreferences: { codex: { off: true } },
      changed: { agentPreferences: ["codex/off"] },
    }),
  ).toMatchObject({ ok: true });
  const preferences = () => one.getState()?.settings?.agentPreferences;
  await until(() => !!preferences()?.codex?.off, "the second agent change");
  expect(preferences()?.fake).toEqual(hidden);
}, 60_000);

test("two desktops keep independent edits to the same list of folder variables", async () => {
  const [one, two] = await twoDesktops();
  const path = join(folder.path, "project");
  await mkdir(path);
  const added = await one.addProject(path);
  if (!added.ok) throw new Error(added.failure.message);
  const { id } = added.value;
  const a = { name: "A", value: "1" };
  const b = { name: "B", value: "1" };
  expect(await one.setProjectVariables(id, [a, b], ["A", "B"])).toMatchObject({ ok: true });
  const env = () => two.getState()?.projects.find((project) => project.id === id)?.env;
  await until(() => env()?.length === 2, "both original variables");
  const nextA = { ...a, value: "2" };
  const nextB = { ...b, value: "2" };
  expect(await one.setProjectVariables(id, [nextA, b], ["A"])).toMatchObject({ ok: true });
  expect(await two.setProjectVariables(id, [a, nextB], ["B"])).toMatchObject({ ok: true });
  await until(
    () => env()?.some((row) => row.name === "B" && "value" in row && row.value === "2") ?? false,
    "the second variable change",
  );
  expect(env()).toEqual([nextA, nextB]);
}, 60_000);

test("a renamed secret fits in a full folder and full agent preferences", async () => {
  server = await startListening(dataDir);
  desktop = connectDesktop(socketPath);
  await live(desktop);
  const { source } = desktop;
  const path = join(folder.path, "project");
  await mkdir(path);
  const added = await source.addProject(path);
  if (!added.ok) throw new Error(added.failure.message);
  const { id } = added.value;
  const full = Array.from({ length: maxAgentVariables }, (_, i) => ({ name: "V" + i, value: "x" }));
  expect(
    await source.setProjectVariables(
      id,
      full,
      full.map((row) => row.name),
    ),
  ).toMatchObject({ ok: true });
  const value = "made-up-secret";
  const secret = { name: "NEW", secret: true };
  const folderSave = await source.setProjectSecret(id, "NEW", value, "V0");
  const env = full.slice(0, 4).map((row) => ({ ...row }));
  const agentPreferences = { fake: { env } };
  const remaining = maxAgentPreferencesBytes - JSON.stringify(agentPreferences).length;
  for (const row of env) row.value += "x".repeat(Math.floor(remaining / env.length));
  expect(await source.updateSettings({ agentPreferences })).toMatchObject({ ok: true });
  const agentSave = await source.setAgentSecret("fake", "NEW", value, "V0");
  for (const save of [folderSave, agentSave]) expect(save).toEqual({ ok: true, value: "replaced" });
  expect(await source.setProjectSecret(id, "NEW", value, "V1")).toMatchObject({ ok: false });
  expect(await source.setAgentSecret("fake", "OTHER", value, "V0")).toMatchObject({ ok: false });
  await until(
    () => source.getState()?.projects[0]?.env?.[0]?.name === "NEW",
    "renamed folder variable",
  );
  expect(source.getState()?.projects[0]?.env).toEqual([secret, ...full.slice(1)]);

  const variables = () => source.getState()?.settings?.agentPreferences?.fake?.env;
  await until(() => variables()?.[0]?.name === "NEW", "renamed agent variable");
  expect(variables()).toEqual([secret, ...env.slice(1)]);
}, 60_000);

describe("projects through a real server", () => {
  async function startWithHome(home: string) {
    const started = startServer(["run", "--data-dir", dataDir], { env: { HOME: home } });
    await started.waitForLog(/^Listening on /m);
    return started;
  }

  test("lists the home folder, adds a folder, renames it, and keeps it across a restart", async () => {
    const home = join(folder.path, "home");
    await mkdir(join(home, "code", "whale"), { recursive: true });
    await mkdir(join(home, "notes"));
    const realHome = await realpath(home);
    server = await startWithHome(home);
    desktop = connectDesktop(socketPath, fastBackoff);
    const first = await live(desktop);
    const { source } = desktop;

    const listed = await source.listFolder({ hidden: false });
    expect(listed).toMatchObject({
      ok: true,
      value: {
        path: realHome,
        home: realHome,
        entries: [
          { name: "code", git: false, link: false, readable: true },
          { name: "notes", git: false, link: false, readable: true },
        ],
        truncated: false,
      },
    });

    const added = await source.addProject("~/code/whale");
    if (!added.ok) throw new Error(added.failure.message);
    expect(added.value).toMatchObject({ name: "whale", path: join(realHome, "code", "whale") });
    await until(
      () => source.getState()?.projects.some((entry) => entry.id === added.value.id) ?? false,
      "the new project in the source",
    );
    const inCode = await source.listFolder({ path: "~/code", hidden: false });
    expect(inCode).toMatchObject({ ok: true, value: { entries: [{ project: added.value.id }] } });
    expect(await source.addProject("~/code/whale")).toMatchObject({
      ok: false,
      failure: { code: "already_added" },
    });

    expect(await source.renameProject(added.value.id, "  Whale app ")).toEqual({
      ok: true,
      value: undefined,
    });
    await until(
      () =>
        source.getState()?.projects.find((entry) => entry.id === added.value.id)?.name ===
        "Whale app",
      "the new name in the source",
    );

    server.child.kill("SIGTERM");
    expect((await server.exited).code).toBe(0);
    await until(() => status(desktop!).state.state === "not-running", "not-running after a stop");
    expect(await source.listFolder({ hidden: false })).toMatchObject({
      ok: false,
      failure: { message: expect.stringMatching(/not connected to the server/) },
    });
    server = await startWithHome(home);
    await live(desktop, first);
    expect(desktop.outcomesOf("directory.subscribe").at(-1)).toMatchObject({
      result: { reset: true },
    });
    expect(source.getState()?.projects).toEqual([
      {
        machine: "local",
        id: added.value.id,
        name: "Whale app",
        path: join(realHome, "code", "whale"),
        trust: "ask",
        sharedKey: "folder:whale",
      },
    ]);
  }, 60_000);
});

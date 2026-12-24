import { existsSync } from "node:fs";
import { mkdir, realpath } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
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
        updateByItself: true,
        continueAfterLimit: false,
        snoozeUntilLimit: false,
        allowPortForwardStreams: true,
        subagentDepth: 4,
        subagentsRunning: 4,
        subagentFailures: 3,
        agentSettingsAccess: "default",
        agentAnswerScope: "started",
        agentPreferences: {},
        onlyModels: {},
        onlyHere: [],
        promptSuggestions: true,
        keepAwake: true,
        keepRecord: true,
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
        updateByItself: true,
        continueAfterLimit: false,
        snoozeUntilLimit: false,
        allowPortForwardStreams: true,
        subagentDepth: 4,
        subagentsRunning: 4,
        subagentFailures: 3,
        agentSettingsAccess: "default",
        agentAnswerScope: "started",
        agentPreferences: {},
        onlyModels: {},
        onlyHere: [],
        promptSuggestions: true,
        keepAwake: true,
        keepRecord: true,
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

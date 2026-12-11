import { existsSync } from "node:fs";
import { mkdir, realpath } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import {
  ServerConnection,
  type Carrier,
  type ServerEvent,
} from "../apps/desktop/src/server-connection";
import type { ConnectionState } from "../apps/desktop/src/server-state";
import { socketCarrier } from "../apps/desktop/src/socket-carrier";
import { machineName } from "../apps/server/src/machine";
import {
  killStartedServers,
  removeIsolatedEnvironment,
  startListening,
  startServer,
  temporaryFolder,
  type ServerProcess,
} from "../apps/server/src/test-support";
import { readServer, type RequestOutcome } from "../apps/web/src/desktop/server";
import { createServerSource } from "../apps/web/src/sessions/server-source";

/*
  The desktop app against a real server, with no Electron: the main process's connection code on
  the real socket, and the web app's server source on it through an in-memory stand-in for the
  bridge that passes the same plain data the preload passes.
*/

const plain = <T>(value: T): T => structuredClone(value);

/** The main process's connection, with the bridge and the page's source on it. */
function connectDesktop(socketPath: string) {
  let carrier: Carrier | undefined;
  const open = socketCarrier(socketPath);
  const connection = new ServerConnection({
    socket: socketPath,
    app: { name: "whaleshark-desktop", version: "0.0.0" },
    openCarrier: (events) => (carrier = open(events)),
  });
  const stateListeners = new Set<(value: unknown) => void>();
  const eventListeners = new Set<(value: unknown) => void>();
  connection.attachPage({
    state: (state: ConnectionState) => {
      for (const listener of stateListeners) listener(plain(state));
    },
    event: (event: ServerEvent) => {
      for (const listener of eventListeners) listener(plain(event));
      connection.acknowledge(1);
    },
  });
  const subscribeResults: RequestOutcome[] = [];
  const listen = (set: Set<(value: unknown) => void>, listener: (value: unknown) => void) => {
    set.add(listener);
    return () => set.delete(listener);
  };
  const server = readServer({
    getState: async () => plain(connection.state),
    request: async (method: unknown, params: unknown) => {
      const outcome = plain(await connection.request(plain(method), plain(params)));
      if (method === "directory.subscribe") subscribeResults.push(outcome as RequestOutcome);
      return outcome;
    },
    retry: () => connection.retry(),
    onStateChange: (listener: (value: unknown) => void) => listen(stateListeners, listener),
    onEvent: (listener: (value: unknown) => void) => listen(eventListeners, listener),
  });
  if (!server) throw new Error("The stand-in for the bridge is not a valid server part");
  connection.start();
  const source = createServerSource(server);
  return {
    connection,
    source,
    subscribeResults,
    /** Drops the socket from the app's side, as a broken carrier would. */
    dropSocket: () => carrier?.close(),
    close: () => {
      source.close();
      connection.close();
    },
  };
}

type Desktop = ReturnType<typeof connectDesktop>;

/** Waits until a condition holds, checking every 20 milliseconds. */
async function until(condition: () => boolean, what: string, timeoutMs = 15_000) {
  const end = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function status(desktop: Desktop) {
  const connection = desktop.source.getConnection();
  if (connection.source !== "server") throw new Error("Not a server source");
  return connection;
}

/** Waits until the source is live on a connection, and returns its number. */
async function live(desktop: Desktop, after = 0): Promise<number> {
  await until(() => {
    const { state, live } = status(desktop);
    return state.state === "connected" && state.connection > after && live;
  }, `a live connection after connection ${after}`);
  const { state } = status(desktop);
  return state.state === "connected" ? state.connection : -1;
}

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
    // The app starts before the server.
    desktop = connectDesktop(socketPath);
    await until(() => status(desktop!).state.state === "not-running", "not-running");

    server = await startListening(dataDir);
    const first = await live(desktop);
    expect(status(desktop).machine).toBe(machineName(hostname()));
    expect(desktop.source.getState()).toEqual({ projects: [], sessions: [] });
    const firstEpoch = desktop.source.cursor?.epoch;

    // The server stops with SIGTERM: not running, with the data kept.
    server.child.kill("SIGTERM");
    expect((await server.exited).code).toBe(0);
    await until(() => status(desktop!).state.state === "not-running", "not-running after a stop");
    expect(status(desktop).state).toMatchObject({ connectedBefore: true });
    expect(status(desktop).live).toBe(false);
    expect(status(desktop).machine).toBe(machineName(hostname()));
    expect(desktop.source.getState()).toEqual({ projects: [], sessions: [] });

    // A new server on the same folder: connected again, with a reset of a new epoch.
    server = await startListening(dataDir);
    const second = await live(desktop, first);
    expect(desktop.subscribeResults.at(-1)).toMatchObject({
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

    // A lost connection to a server that keeps running: a catch-up, not a reset.
    const epoch = desktop.source.cursor?.epoch;
    desktop.dropSocket();
    await live(desktop, third);
    expect(desktop.subscribeResults.at(-1)).toMatchObject({
      outcome: "result",
      result: { reset: false, epoch },
    });
  }, 60_000);
});

describe("projects through a real server", () => {
  /** Starts the server with its own home folder, and waits until it listens. */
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
    desktop = connectDesktop(socketPath);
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

    // A restart keeps the project and its new name, and the source sees it again on a reset.
    server.child.kill("SIGTERM");
    expect((await server.exited).code).toBe(0);
    await until(() => status(desktop!).state.state === "not-running", "not-running after a stop");
    expect(await source.listFolder({ hidden: false })).toMatchObject({
      ok: false,
      failure: { message: expect.stringMatching(/not connected to the server/) },
    });
    server = await startWithHome(home);
    await live(desktop, first);
    expect(desktop.subscribeResults.at(-1)).toMatchObject({ result: { reset: true } });
    expect(source.getState()?.projects).toEqual([
      { id: added.value.id, name: "Whale app", path: join(realHome, "code", "whale") },
    ]);
  }, 60_000);
});

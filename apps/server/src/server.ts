import type { Readable } from "node:stream";
import { watchDesktop } from "./hold.ts";
import { withPrivateFiles } from "./private-files.ts";
import { unlinkSync } from "node:fs";
import type { Socket } from "node:net";
import { homedir } from "node:os";
import {
  endpointPath,
  listenWindows,
  localSystem,
  type LocalSystem,
} from "../../../packages/local-server/src/local-server.ts";
import type { DatabaseSync } from "node:sqlite";
import { serverApp } from "./app.ts";
import { ToolsEndpoint } from "./tools/endpoint.ts";
import { ConnectionPool, type PoolOptions } from "./connections.ts";
import { recoverCommitIndexes } from "./git-commit-index.ts";
import { recoverClones } from "./clone.ts";
import { programsFor } from "./program.ts";
import { AgentRecords, endLeftoverAgents, prepareRecordsFolder } from "./agent-records.ts";
import { removeEmptyTitleFolders } from "./title-queue.ts";
import { prepareDataDir, type DataDirSystem, type DataDir } from "./data-dir.ts";
import { ExitError, exitCode, unusable } from "./exit.ts";
import { freeSpace as diskSpace, refuseWhenFull } from "./full-disk.ts";
import { acquireLock } from "./lock.ts";
import { serverSsh } from "./phones/built-in-ssh.ts";
import { log } from "./log.ts";
import { isDamageError, isStorageError } from "./database.ts";
import { Directory } from "./directory.ts";
import { Machine, type HostNameSetup } from "./machine.ts";
import type { Handlers, ServerParts, StopWork } from "./methods.ts";
import type { Migration } from "./migrations.ts";
import { known, record, type Attributes } from "./record/index.ts";
import { startPulse } from "./record/pulse.ts";
import type { StepName } from "./record/attributes.ts";
import {
  checkSocketPathLength,
  clearStaleSocket,
  listen,
  sameFile,
  socketIdentity,
  type Listener,
} from "./socket.ts";
import {
  damagedDatabaseFailure,
  openStorage,
  stopSeen,
  unwritableDatabaseFailure,
} from "./storage.ts";
import { systemSessionClock, type SessionClock } from "./timeline.ts";

const socketCheckMs = 1000;

const stopWorkMs = 3500;

export interface ServerSetup {
  builtInSsh?: boolean;
  desktopInput?: Readable;
  migrations: readonly Migration[];
  handlers: (parts: ServerParts) => Handlers;
  hostName: HostNameSetup;
  /** Clock for shutdown waits. Defaults to real time. */
  clock?: SessionClock;
  /** Limits on held output, for tests that reach them without the real sizes. */
  outputLimits?: Pick<PoolOptions, "maxHeldBytes" | "maxHeldOutputBytes">;
  /** The free bytes of the disk that holds a folder, for tests that fill it. */
  freeSpace?: (folder: string) => number;
}

const stopSignals = ["SIGTERM", "SIGINT", "SIGHUP"] as const;
type StopSignal = (typeof stopSignals)[number];

export function signalsFor(platform: NodeJS.Platform): readonly StopSignal[] {
  return platform === "win32" ? ["SIGINT"] : stopSignals;
}

/**
 * Runs the server in the foreground until a signal stops it. It never returns: the process exits
 * with code 0 after a clean stop, or with the code of the failure that ended it.
 */
export async function runServer(dataDir: string, setup: ServerSetup): Promise<never> {
  const platform = process.platform;
  if (platform === "win32" && process.env.WHALESHARK_DESKTOP_HOLD === "stdin") {
    delete process.env.WHALESHARK_DESKTOP_HOLD;
    setup = { ...setup, desktopInput: process.stdin };
  }
  let running: Running | undefined;
  let pendingSignal: StopSignal | undefined;
  for (const signal of signalsFor(platform)) {
    process.on(signal, () => {
      if (running) running.stop(signal);
      else pendingSignal ??= signal;
    });
  }
  // Node is started with --disable-sigusr1, so SIGUSR1 cannot open the inspector. This listener
  // keeps the signal harmless even if that flag were left out.
  if (platform !== "win32") process.on("SIGUSR1", () => {});

  record.gather(aboutThisServer(platform));
  const run = record.start("server_run", { "process.pid": process.pid });
  log(`Starting the server, pid ${process.pid}, data folder ${dataDir}`);
  const started = await record
    .run(run, () =>
      record.time("server_start", {}, () => start(dataDir, setup, () => pendingSignal)),
    )
    .catch(fail);
  running = started;
  if (pendingSignal) started.stop(pendingSignal);
  return new Promise<never>(() => {});
}

const step = <T>(name: StepName, work: () => T) =>
  record.time("step", { "whaleshark.step": name }, work);

export function aboutThisServer(platform: NodeJS.Platform): Attributes {
  return {
    "service.name": "whaleshark-server",
    "service.version": serverApp.version,
    "os.type": known("os.type", platform === "win32" ? "windows" : platform),
    "host.arch": known("host.arch", process.arch === "x64" ? "amd64" : process.arch),
    "process.runtime.name": "nodejs",
    "process.runtime.version": process.versions.node,
  };
}

/**
 * Logs a failure and exits with its code: an ExitError's own, 7 for an error that says the
 * database is damaged and 4 for one that says it cannot be written, such as a full disk, wherever
 * it was found, and 1 for anything else.
 */
export function fail(error: unknown): never {
  const failure =
    error instanceof ExitError
      ? error
      : (damagedDatabaseFailure(error) ?? unwritableDatabaseFailure(error));
  if (failure) {
    log(failure.message);
    exitWith(failure.exitCode);
  }
  log(
    `Unexpected error: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
  );
  exitWith(exitCode.failed);
}

function exitWith(code: number): never {
  log(`Exiting with code ${code}`);
  record.closeNow({
    "whaleshark.outcome": "failed",
    "error.type": "server_exited",
    "process.exit.code": code,
  });
  process.exit(code);
}

interface Running {
  stop(signal: StopSignal): void;
}

interface StartupSystem extends DataDirSystem {
  /** Maps the simulated drive to the host's disk when exercising Windows on Unix. */
  diskPath?: (real: string) => string;
}

export async function start(
  dataDir: string,
  setup: ServerSetup,
  pendingSignal: () => StopSignal | undefined,
  system?: StartupSystem,
  local = localSystem(system?.platform ?? process.platform),
  exit?: (code: number) => void,
): Promise<Running> {
  const folder = await step("data_folder", () => prepareDataDir(dataDir, system));
  const disk = system?.diskPath ? { ...folder, path: system.diskPath(folder.path) } : folder;
  return withPrivateFiles(disk, async () => {
    const running = await serve(
      folder,
      local,
      (path, onClose) => openSession(disk, local, path, setup, pendingSignal, onClose),
      exit,
      setup.desktopInput,
      setup.clock,
    );
    return { stop: (signal: StopSignal) => withPrivateFiles(disk, () => running.stop(signal)) };
  });
}

interface Session {
  desktopHeld?: () => boolean;
  pool: Pick<ConnectionPool, "accept" | "stop">;
  canReadFiles?: (session: string) => boolean;
  finish(): Promise<void>;
}

export async function serve(
  { path: realDataDir, identity }: DataDir,
  system: LocalSystem,
  open: (path: string, onClose: (close: () => void) => void) => Promise<Session | undefined>,
  exit: (code: number) => void = (code) =>
    code === exitCode.stopped ? process.exit(code) : exitWith(code),
  desktopInput?: Readable,
  clock = systemSessionClock,
): Promise<Running> {
  const windows = system.platform === "win32";
  if (windows !== (identity.kind === "windows"))
    throw new ExitError(exitCode.unusable, "The folder identity is for another system");
  const path = endpointPath(realDataDir, system.platform);
  if (!windows) checkSocketPathLength(path);
  const lock = await step("lock", () =>
    acquireLock(identity.kind === "posix" ? identity.uid : undefined, realDataDir, system),
  );
  let closeStorage = (): void => {};
  let opened: Session | undefined;
  let listener: { isOurs(): boolean; close(): void };
  try {
    const session = await open(path, (work) => {
      closeStorage = work;
    });
    if (!session) {
      closeStorage();
      await record.close({ "whaleshark.outcome": "stopped" });
      lock.close();
      log("Stopped");
      exit(exitCode.stopped);
      return { stop() {} };
    }
    opened = session;
    const accept = (socket: Socket) => session.pool.accept(socket, undefined, session.canReadFiles);
    listener = await step("socket", async () => {
      if (windows) {
        try {
          return await listenWindows(realDataDir, system, accept);
        } catch (error) {
          throw unusable(`Cannot publish the server endpoint ${path}`, error);
        }
      }
      const bound = await listen(path, accept);
      const isOurs = () => sameFile(socketIdentity(path), bound.identity);
      return { isOurs, close: () => stopListener(bound, path, isOurs) };
    });
  } catch (error) {
    try {
      opened?.pool.stop();
      await opened?.finish();
    } finally {
      closeStorage();
      lock.close();
    }
    throw error;
  }
  const session = opened;
  const stopPulse = startPulse();
  log(`Listening on ${path}`);
  const watch = setInterval(() => {
    try {
      if (listener.isOurs()) return;
    } catch (error) {
      fail(error);
    }
    log(
      `The ${windows ? "discovery" : "socket"} file ${path} was removed or replaced, so the server stops`,
    );
    if (windows) stop();
    else {
      // Closing a Unix listener would unlink the replacement.
      closeStorage();
      exit(exitCode.failed);
    }
  }, socketCheckMs);

  let stopping = false;
  const stopWatching =
    windows && desktopInput
      ? watchDesktop(desktopInput, session.desktopHeld ?? (() => false), () => stop("idle"), clock)
      : undefined;
  function stop(signal?: StopSignal | "idle") {
    if (stopping) return;
    stopping = true;
    stopWatching?.();
    if (signal === "idle") log("Stopping after the desktop closed and work finished");
    else if (signal) log("Stopping after " + signal);
    clearInterval(watch);
    stopPulse();
    session.pool.stop();
    try {
      listener.close();
    } catch (error) {
      log(unusable("Cannot remove the discovery file " + path, error).message);
    }
    void session.finish().then(async () => {
      closeStorage();
      if (!signal) {
        lock.close();
        exit(exitCode.failed);
        return;
      }
      await record.close({
        "whaleshark.outcome": "stopped",
        ...(signal !== "idle" && { "process.exit.signal": signal }),
      });
      lock.close();
      log("Stopped");
      exit(exitCode.stopped);
    });
  }
  return { stop };
}

export function sessionFileAccess(db: DatabaseSync) {
  return (session: string) =>
    db.prepare("SELECT 1 FROM sessions WHERE id = ?").get(session) !== undefined;
}

async function openSession(
  { path: realDataDir, identity }: DataDir,
  system: LocalSystem,
  socketPath: string,
  {
    migrations,
    handlers,
    hostName,
    clock = systemSessionClock,
    outputLimits,
    builtInSsh: enabled,
    freeSpace = diskSpace,
  }: ServerSetup,
  pendingSignal: () => StopSignal | undefined,
  onClose: (close: () => void) => void,
): Promise<Session | undefined> {
  const { platform } = system;
  const programs = programsFor(platform);
  const uid = identity.kind === "posix" ? identity.uid : undefined;
  record.useFolder({ dataDir: realDataDir, identity, log });
  const stopRequested = () => pendingSignal() !== undefined;
  const storage = await step("database", () =>
    openStorage({ dataDir: realDataDir, identity, migrations, stopRequested }),
  );
  const { db } = storage;
  onClose(() => closeDatabase(db, storage.path));
  if (storage.stopped || (await stopSeen(stopRequested))) {
    log(`Stopping after ${pendingSignal() ?? "a signal"}, before listening`);
    return;
  }
  db.watchDisk({ free: () => freeSpace(realDataDir), log, fail });
  const recordsFolder = prepareRecordsFolder(realDataDir, programs);
  await step("leftover_agents", () =>
    endLeftoverAgents({ folder: recordsFolder, log, clock, system: programs }),
  );
  if (!programs.windows) {
    await recoverCommitIndexes(realDataDir, log);
    await step("clones", () =>
      recoverClones(realDataDir).catch((error: unknown) =>
        log(`Could not clean up after unfinished clones: ${String(error)}`),
      ),
    );
    await step("title_folders", () =>
      removeEmptyTitleFolders(realDataDir).catch(() =>
        log("Could not check for empty session title folders"),
      ),
    );
  }
  const processes = new AgentRecords({ folder: recordsFolder, log, system: programs });
  const tools = await step("tools_endpoint", () =>
    ToolsEndpoint.open({ log, version: serverApp.version }),
  );
  const stopWork: StopWork[] = [];
  try {
    if (!programs.windows) await clearStaleSocket(socketPath, realDataDir);
    const directory = new Directory();
    log(`Started the directory, epoch ${directory.epoch}`);
    const machine = new Machine({
      directory,
      readHostName: () => hostName.read(realDataDir, platform),
      detectIcon: () => hostName.detectIcon?.(realDataDir, platform),
      log,
    });
    const builtInSsh = serverSsh({ dataDir: realDataDir, log }, enabled, system);
    if (builtInSsh) {
      stopWork.push(() => builtInSsh.stop());
      await builtInSsh.start();
    }
    const methods = step("sessions", () =>
      refuseWhenFull(
        handlers({
          builtInSsh,
          directory,
          db,
          dataDir: realDataDir,
          home: homedir(),
          uid,
          identity,
          platform,
          log,
          onStop: (close) => stopWork.push(close),
          fail,
          processes,
          tools,
          machine,
        }),
        () => db.isFull(),
      ),
    );
    const pool = new ConnectionPool({
      ...outputLimits,
      app: serverApp,
      log,
      handlers: methods,
      escalate: (error) => {
        if (isDamageError(error) || isStorageError(error)) fail(error);
      },
    });
    const canReadFiles = sessionFileAccess(db);
    if (builtInSsh) builtInSsh.attach = (stream, id) => pool.accept(stream, id, canReadFiles);
    const stopWatchingMachine = machine.watch(hostName.checkIntervalMs);
    return {
      pool,
      canReadFiles,
      desktopHeld: methods.desktopHeld,
      finish() {
        stopWatchingMachine();
        const toolsStopped = tools.stop();
        return finishWork([...stopWork, () => toolsStopped], clock);
      },
    };
  } catch (error) {
    await finishWork([...stopWork, () => tools.stop()], clock);
    throw error;
  }
}

/** Ordinary stop work has a shared deadline. Writes already changing a checkout keep their own deadline. */
export async function finishWork(
  work: readonly StopWork[],
  clock: SessionClock = systemSessionClock,
): Promise<void> {
  let timer: unknown;
  const writes: Promise<unknown>[] = [];
  const all = Promise.all(
    work.map((close) =>
      close((write) => writes.push(write)).catch((error: unknown) => {
        log(`Stopping failed in part: ${error instanceof Error ? error.message : String(error)}`);
      }),
    ),
  );
  const late = new Promise<void>((resolve) => {
    timer = clock.setTimeout(() => {
      log(`The work of the stop did not finish within ${stopWorkMs / 1000} seconds`);
      resolve();
    }, stopWorkMs);
  });
  await Promise.race([all, late]);
  clock.clearTimeout(timer);
  await Promise.allSettled(writes);
}

/**
 * Closes the database, which leaves it consistent: SQLite checkpoints its log into the file and
 * removes the `-wal` and `-shm` files.
 */
function closeDatabase(db: DatabaseSync, path: string): void {
  try {
    if (db.isOpen) db.close();
  } catch (error) {
    log(`Cannot close the database ${path} cleanly: ${String(error)}`);
  }
}

function stopListener(listener: Listener, socketPath: string, isOurs: () => boolean): void {
  let ours = false;
  try {
    ours = isOurs();
  } catch (error) {
    log(`Cannot check the socket file ${socketPath}: ${String(error)}`);
  }
  if (!ours) {
    log(
      `The socket file ${socketPath} is no longer the one this server created, so it is left alone`,
    );
    return;
  }
  // Closing a Unix socket server also unlinks its path.
  listener.server.close();
  try {
    if (isOurs()) unlinkSync(socketPath);
  } catch (error) {
    log(`Cannot remove the socket file ${socketPath}: ${String(error)}`);
  }
}

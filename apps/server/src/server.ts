import { unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { serverApp } from "./app.ts";
import { ToolsEndpoint } from "./tools/endpoint.ts";
import { ConnectionPool } from "./connections.ts";
import { recoverClones } from "./clone.ts";
import { AgentRecords, endLeftoverAgents, prepareRecordsFolder } from "./agent-records.ts";
import { removeEmptyTitleFolders } from "./title-queue.ts";
import { prepareDataDir } from "./data-dir.ts";
import { ExitError, exitCode } from "./exit.ts";
import { acquireLock } from "./lock.ts";
import { log } from "./log.ts";
import { isDamageError, isStorageError } from "./database.ts";
import { Directory } from "./directory.ts";
import { Machine, type HostNameSetup } from "./machine.ts";
import type { Handlers, ServerParts } from "./methods.ts";
import type { Migration } from "./migrations.ts";
import { socketFileName } from "./paths.ts";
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

/** How often the server checks that its socket file is still the one it created. */
const socketCheckMs = 1000;

/**
 * How long a stopping server waits for the work registered to finish when it stops, such as
 * closing agents, so that it stops within its 5 seconds.
 */
const stopWorkMs = 3500;

/**
 * What a server is built from. The production entry gives the real migrations, handlers and host
 * name source; the test entry gives its own, and nothing at run time chooses between them.
 */
export interface ServerSetup {
  migrations: readonly Migration[];
  /** Builds the method handlers on the parts of the running server. */
  handlers: (parts: ServerParts) => Handlers;
  /** Where the machine's host name comes from, and how often it is read. */
  hostName: HostNameSetup;
  /** Clock for shutdown waits. Defaults to real time. */
  clock?: SessionClock;
}

const stopSignals = ["SIGTERM", "SIGINT", "SIGHUP"] as const;
type StopSignal = (typeof stopSignals)[number];

/**
 * Runs the server in the foreground until a signal stops it. It never returns: the process exits
 * with code 0 after a clean stop, or with the code of the failure that ended it.
 */
export async function runServer(dataDir: string, setup: ServerSetup): Promise<never> {
  let running: Running | undefined;
  let pendingSignal: StopSignal | undefined;
  for (const signal of stopSignals) {
    process.on(signal, () => {
      if (running) running.stop(signal);
      else pendingSignal ??= signal;
    });
  }
  // Node is started with --disable-sigusr1, so SIGUSR1 cannot open the inspector. This listener
  // keeps the signal harmless even if that flag were left out.
  process.on("SIGUSR1", () => {});

  log(`Starting the server, pid ${process.pid}, data folder ${dataDir}`);
  const started = await start(dataDir, setup, () => pendingSignal).catch(fail);
  running = started;
  if (pendingSignal) started.stop(pendingSignal);
  return new Promise<never>(() => {});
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
  process.exit(code);
}

interface Running {
  stop(signal: StopSignal): void;
}

async function start(
  dataDir: string,
  { migrations, handlers, hostName, clock = systemSessionClock }: ServerSetup,
  pendingSignal: () => StopSignal | undefined,
): Promise<Running> {
  const realDataDir = prepareDataDir(dataDir);
  const socketPath = join(realDataDir, socketFileName);
  checkSocketPathLength(socketPath);
  const uid = process.getuid?.();
  if (uid === undefined) throw new Error("The server runs only on Linux");
  const lock = await acquireLock(uid, realDataDir);
  const stopRequested = () => pendingSignal() !== undefined;
  const storage = await openStorage({ dataDir: realDataDir, uid, migrations, stopRequested });
  const { db } = storage;
  if (storage.stopped || (await stopSeen(stopRequested))) {
    // A stop before the server listens: the database is at its old version or at the new one,
    // and no socket is made.
    log(`Stopping after ${pendingSignal() ?? "a signal"}, before listening`);
    closeDatabase(db, storage.path);
    lock.close();
    log("Stopped");
    process.exit(exitCode.stopped);
  }
  const recordsFolder = prepareRecordsFolder(realDataDir);
  await endLeftoverAgents({ folder: recordsFolder, log, clock });
  await recoverClones(realDataDir);
  await removeEmptyTitleFolders(realDataDir).catch(() =>
    log("Could not check for empty session title folders"),
  );
  const processes = new AgentRecords({ folder: recordsFolder, log });
  const tools = await ToolsEndpoint.open({ log, version: serverApp.version });
  await clearStaleSocket(socketPath, realDataDir);
  // The directory lives in memory and is built from what the server has, with a fresh epoch.
  const directory = new Directory();
  log(`Started the directory, epoch ${directory.epoch}`);
  const machine = new Machine({
    directory,
    readHostName: () => hostName.read(realDataDir),
    log,
  });
  const stopWork: (() => Promise<void>)[] = [];
  const pool = new ConnectionPool({
    app: serverApp,
    log,
    // Building the handlers starts the machine, settles the turns a stop or crash cut, and puts
    // every stored project and then every stored session in the directory, after the machine.
    handlers: handlers({
      directory,
      db,
      dataDir: realDataDir,
      home: homedir(),
      uid,
      log,
      onStop: (close) => stopWork.push(close),
      fail,
      processes,
      tools,
      machine,
    }),
    // A damaged database ends the server with code 7, and one that cannot be written with code
    // 4, even when a method found it.
    escalate: (error) => {
      if (isDamageError(error) || isStorageError(error)) fail(error);
    },
  });
  const stopWatchingMachine = machine.watch(hostName.checkIntervalMs);
  const listener = await listen(socketPath, (socket) => pool.accept(socket));
  log(`Listening on ${socketPath}`);

  const isOurs = () => sameFile(socketIdentity(socketPath), listener.identity);
  const watch = setInterval(() => {
    let ours: boolean;
    try {
      ours = isOurs();
    } catch (error) {
      fail(error);
    }
    if (ours) return;
    // Exit without closing the listener: closing it would unlink whatever is at the path now.
    log(`The socket file ${socketPath} was removed or replaced, so the server stops`);
    closeDatabase(db, storage.path);
    exitWith(exitCode.failed);
  }, socketCheckMs);

  let stopping = false;
  return {
    stop(signal) {
      if (stopping) return;
      stopping = true;
      log(`Stopping after ${signal}`);
      clearInterval(watch);
      stopWatchingMachine();
      const toolsStopped = tools.stop();
      stopListener(listener, pool, socketPath, isOurs);
      // The lock is kept until the agents are closed, so that no other server starts meanwhile.
      void finishWork([...stopWork, () => toolsStopped], clock).then(() => {
        closeDatabase(db, storage.path);
        lock.close();
        log("Stopped");
        process.exit(exitCode.stopped);
      });
    },
  };
}

/** Runs the work registered for a stop, and waits for it within the time a stop has. */
export async function finishWork(
  work: readonly (() => Promise<void>)[],
  clock: SessionClock = systemSessionClock,
): Promise<void> {
  let timer: unknown;
  const all = Promise.all(
    work.map((close) =>
      close().catch((error: unknown) => {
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

/**
 * Stops accepting connections, says `bye` to every client that can take it, closes every open
 * connection and removes the socket file if it is still the one this server created. It all runs
 * in one turn of the event loop, so no connection is accepted once it begins.
 */
function stopListener(
  listener: Listener,
  pool: ConnectionPool,
  socketPath: string,
  isOurs: () => boolean,
): void {
  let ours = false;
  try {
    ours = isOurs();
  } catch (error) {
    log(`Cannot check the socket file ${socketPath}: ${String(error)}`);
  }
  pool.stop();
  if (!ours) {
    log(
      `The socket file ${socketPath} is no longer the one this server created, so it is left alone`,
    );
    return;
  }
  // Closing a Unix socket server also unlinks its path. Remove it here too, in case it did not.
  listener.server.close();
  try {
    if (isOurs()) unlinkSync(socketPath);
  } catch (error) {
    log(`Cannot remove the socket file ${socketPath}: ${String(error)}`);
  }
}

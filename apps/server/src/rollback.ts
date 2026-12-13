import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import type { Server } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { backupsFolderName, listBackups, timeStamp, type FoundBackup } from "./backup.ts";
import {
  findRunningBundle,
  programFolderProblem,
  readCurrent,
  swapCurrent,
} from "./bundle/install.ts";
import { readManifest, verifyBundle, type BundleManifest } from "./bundle/manifest.ts";
import { compareVersions, parseVersion, type ServerVersion } from "./bundle/version.ts";
import { busyTimeoutMs, databaseFileName, readNumber } from "./database.ts";
import { ExitError, exitCode, isSystemError } from "./exit.ts";
import { acquireLock } from "./lock.ts";
import { defaultDataDir } from "./paths.ts";
import { programDir, ServiceManager, unitPath, type ServiceContext } from "./service.ts";
import { unitName } from "./unit.ts";

export interface RollbackOptions {
  dryRun: boolean;
  json: boolean;
}

/** The changes a rollback makes, in order, once it holds the data folder's lock. */
export const rollbackSteps = [
  "remove-partial",
  "copy",
  "check",
  "checkpoint",
  "keep",
  "remove-log",
  "replace",
  "prune",
  "swap",
] as const;
export type RollbackStep = (typeof rollbackSteps)[number];

export interface RollbackHooks {
  now(): Date;
  beforeStep(step: RollbackStep): void;
}

const realHooks: RollbackHooks = { now: () => new Date(), beforeStep: () => {} };

interface Plan {
  program: string;
  from: string;
  to: string;
  toDatabase: number;
  dataDir: string;
  backup: FoundBackup | undefined;
}

interface Restored {
  time: string;
  kept: string | undefined;
}

type ServiceState = "started" | "not installed" | "stopped";

const keptPattern = /^server\.db\.rolled-back-\d{8}T\d{6}Z$/;
const copyChunkBytes = 1024 * 1024;
// The SQLite file format: a 100-byte header with the read and write format versions at offsets
// 18 and 19 (1 for a rollback journal, 2 for a write-ahead log) and the user version, big-endian,
// at offset 60.
const sqliteHeaderBytes = 100;
const rollbackJournalFormat = 1;

const noEarlierVersion = () =>
  new ExitError(exitCode.unusable, "There is no earlier version to roll back to.");

/**
 * Runs `rollback [--dry-run] [--json]` for the server whose entry is `entry`, and returns the exit
 * code. Its messages hold no path: only versions, a backup's time and the kept database's name.
 */
export async function runRollback(
  entry: string,
  context: ServiceContext,
  options: RollbackOptions,
  hooks: RollbackHooks = realHooks,
): Promise<number> {
  let plan: Plan;
  try {
    plan = planRollback(entry, context);
  } catch (error) {
    return report(context, error);
  }
  if (options.dryRun) {
    if (options.json) {
      context.out(
        JSON.stringify({
          from: plan.from,
          to: plan.to,
          restoresBackupFrom: plan.backup?.time ?? null,
        }),
      );
    } else {
      context.out(`Would roll back from ${plan.from} to ${plan.to}.`);
      if (plan.backup !== undefined) {
        context.out(`Would restore the database backup taken at ${plan.backup.time}.`);
      }
    }
    return 0;
  }
  return apply(plan, context, options, hooks);
}

function report(context: ServiceContext, error: unknown): number {
  if (!(error instanceof ExitError)) throw error;
  context.err(error.message);
  return error.exitCode;
}

function planRollback(entry: string, context: ServiceContext): Plan {
  let bundle;
  try {
    bundle = findRunningBundle(entry);
  } catch {
    throw new ExitError(exitCode.unusable, "The running server's bundle cannot be read.");
  }
  if (bundle === undefined) {
    throw new ExitError(exitCode.usage, "Rollback works only on an installed server.");
  }
  const program = programDir(context);
  const current = readCurrentVersion(program, context.uid);
  const previous = previousVersion(program, current);
  if (current.database === undefined || previous.database === undefined) {
    throw new ExitError(
      exitCode.unusable,
      `Cannot tell whether ${previous.version} can open the database.`,
    );
  }
  const dataDir = realOrGiven(defaultDataDir(context.home));
  let backup: FoundBackup | undefined;
  if (current.database > previous.database) {
    const atVersion = previous.database;
    backup = readBackups(join(dataDir, backupsFolderName)).find(
      (found) => found.version === atVersion,
    );
    if (backup === undefined) {
      throw new ExitError(
        exitCode.noBackup,
        `No backup of the database at version ${atVersion} is kept, so ${previous.version} cannot open it.`,
      );
    }
  }
  return {
    program,
    from: current.version,
    to: previous.version,
    toDatabase: previous.database,
    dataDir,
    backup,
  };
}

function readCurrentVersion(program: string, uid: number): BundleManifest {
  let problem: string | undefined;
  try {
    problem = programFolderProblem(program, uid);
  } catch (error) {
    if (isSystemError(error) && error.code === "ENOENT") throw noEarlierVersion();
    throw new ExitError(exitCode.unusable, "The program folder cannot be read.");
  }
  if (problem !== undefined) {
    throw new ExitError(exitCode.unusable, `The program folder cannot be used: ${problem}.`);
  }
  let manifest: BundleManifest | undefined;
  try {
    manifest = readCurrent(program)?.manifest;
  } catch {
    throw new ExitError(exitCode.unusable, "The current version cannot be read.");
  }
  if (manifest === undefined) throw noEarlierVersion();
  return manifest;
}

function previousVersion(program: string, current: BundleManifest): BundleManifest {
  const currentVersion = parseVersion(current.version) as ServerVersion;
  let names: string[];
  try {
    names = readdirSync(program, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    throw new ExitError(exitCode.unusable, "The program folder cannot be read.");
  }
  const older = names
    .flatMap((name) => {
      const version = parseVersion(name);
      return version === undefined || compareVersions(version, currentVersion) >= 0
        ? []
        : [{ name, version }];
    })
    .sort((a, b) => compareVersions(b.version, a.version));
  for (const { name } of older) {
    const dir = join(program, name);
    let manifest: BundleManifest;
    try {
      manifest = readManifest(dir);
    } catch {
      continue;
    }
    if (manifest.version === name && verifyBundle(dir, manifest) === undefined) return manifest;
  }
  throw noEarlierVersion();
}

function realOrGiven(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

function readBackups(folder: string): FoundBackup[] {
  const unusableFolder = () =>
    new ExitError(exitCode.unusable, "The backups folder cannot be read.");
  try {
    const stats = lstatSync(folder);
    if (!stats.isDirectory()) throw unusableFolder();
    return listBackups(folder);
  } catch (error) {
    if (isSystemError(error) && error.code === "ENOENT") return [];
    if (error instanceof ExitError) throw error;
    throw unusableFolder();
  }
}

async function apply(
  plan: Plan,
  context: ServiceContext,
  options: RollbackOptions,
  hooks: RollbackHooks,
): Promise<number> {
  let manager: ServiceManager | undefined;
  if (isThere(unitPath(context))) {
    manager = new ServiceManager(context);
    if (manager.unreachable() !== undefined) {
      context.err("Cannot reach your user service manager, so nothing was rolled back.");
      return exitCode.failed;
    }
  }

  let restored: Restored | undefined;
  let failure: unknown;
  try {
    if (manager !== undefined && !manager.systemctl("stop", unitName).ok) {
      throw new ExitError(exitCode.failed, "Cannot stop the service, so nothing was rolled back.");
    }
    const lock = await takeLock(context.uid, plan.dataDir);
    try {
      restored = changeOver(plan, context, hooks);
    } finally {
      await new Promise((resolve) => lock.close(resolve));
    }
  } catch (error) {
    failure = error;
  }
  const service: ServiceState =
    manager === undefined
      ? "not installed"
      : manager.systemctl("start", unitName).ok
        ? "started"
        : "stopped";

  if (failure !== undefined) {
    const code = report(context, failure);
    if (service === "stopped") {
      context.err("The service could not be started again, so it is stopped.");
    }
    return code;
  }
  if (options.json) {
    context.out(
      JSON.stringify({
        from: plan.from,
        to: plan.to,
        restoredBackup: restored?.time ?? null,
        keptDatabase: restored?.kept ?? null,
      }),
    );
  } else {
    context.out(`Rolled back from ${plan.from} to ${plan.to}.`);
    if (restored !== undefined) {
      context.out(`Restored the database backup taken at ${restored.time}.`);
      if (restored.kept !== undefined) {
        context.out(`Kept the newer database as ${restored.kept}.`);
      }
    }
    context.out(`Service: ${service}`);
  }
  if (service === "stopped") {
    context.err("The service could not be started again, so it is stopped.");
    return exitCode.failed;
  }
  return 0;
}

async function takeLock(uid: number, dataDir: string): Promise<Server> {
  try {
    return await acquireLock(uid, dataDir);
  } catch (error) {
    if (error instanceof ExitError && error.exitCode === exitCode.locked) {
      throw new ExitError(
        exitCode.locked,
        "Another server is using the database, so nothing was rolled back.",
      );
    }
    throw new ExitError(
      exitCode.unusable,
      "Cannot take the data folder's lock, so nothing was rolled back.",
    );
  }
}

function changeOver(
  plan: Plan,
  context: ServiceContext,
  hooks: RollbackHooks,
): Restored | undefined {
  const dbPath = join(plan.dataDir, databaseFileName);
  const partial = `${dbPath}.partial`;
  hooks.beforeStep("remove-partial");
  try {
    removeIfThere(partial);
  } catch {
    throw new ExitError(
      exitCode.unusable,
      "Cannot remove the partial copy a rollback left, so nothing was rolled back.",
    );
  }
  const restored =
    plan.backup !== undefined && !openableBy(dbPath, plan.toDatabase)
      ? restore(plan, plan.backup, hooks)
      : undefined;
  hooks.beforeStep("prune");
  pruneKept(plan.dataDir, restored?.kept, context);
  hooks.beforeStep("swap");
  try {
    swapCurrent(plan.program, plan.to);
  } catch {
    throw new ExitError(exitCode.unusable, `Cannot point the current version at ${plan.to}.`);
  }
  return restored;
}

function restore(plan: Plan, backup: FoundBackup, hooks: RollbackHooks): Restored {
  const { dataDir } = plan;
  const dbPath = join(dataDir, databaseFileName);
  const partial = `${dbPath}.partial`;
  let kept: string | undefined;
  try {
    hooks.beforeStep("copy");
    copyFile(join(dataDir, backupsFolderName, backup.name), partial);
    hooks.beforeStep("check");
    if (!backupSound(partial, plan.toDatabase)) {
      throw new ExitError(
        exitCode.unusable,
        `The backup taken at ${backup.time} failed its check, so nothing was rolled back.`,
      );
    }
    const existing = statOrUndefined(dbPath);
    if (existing !== undefined && !existing.isFile()) {
      throw new Error("The database is not a regular file");
    }
    hooks.beforeStep("checkpoint");
    if (existing !== undefined) checkpoint(dbPath, backup.time);
    hooks.beforeStep("keep");
    if (existing !== undefined) {
      const name = `${databaseFileName}.rolled-back-${timeStamp(hooks.now())}`;
      linkSync(dbPath, join(dataDir, name));
      kept = name;
    }
    hooks.beforeStep("remove-log");
    removeIfThere(`${dbPath}-wal`);
    removeIfThere(`${dbPath}-shm`);
    hooks.beforeStep("replace");
    renameSync(partial, dbPath);
  } catch (error) {
    removeQuietly(partial);
    if (kept !== undefined) removeQuietly(join(dataDir, kept));
    if (error instanceof ExitError) throw error;
    throw new ExitError(
      exitCode.unusable,
      `Cannot restore the database backup taken at ${backup.time}, so nothing was rolled back.`,
    );
  }
  try {
    syncFolder(dataDir);
  } catch {
    throw new ExitError(
      exitCode.unusable,
      `Restored the database backup taken at ${backup.time}, but cannot flush the data folder, so the current version was not moved.`,
    );
  }
  return { time: backup.time, kept };
}

// A hard link takes the database file without its write-ahead log. SQLite's checkpoint writes
// the log's commits into the file, and SQLite removes the emptied log when the connection closes.
function checkpoint(dbPath: string, backupTime: string): void {
  let db: DatabaseSync | undefined;
  let busy: unknown;
  try {
    db = new DatabaseSync(dbPath, { timeout: busyTimeoutMs });
    busy = db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get()?.busy;
  } catch {
    busy = undefined;
  } finally {
    db?.close();
  }
  if (busy !== 0) {
    throw new ExitError(
      exitCode.unusable,
      `Cannot write the newer database's log into its file, so the backup taken at ${backupTime} was not restored and nothing was rolled back.`,
    );
  }
}

/** In write-ahead-log mode the log may hold a newer header, so the answer is no. */
function openableBy(dbPath: string, version: number): boolean {
  let fd: number;
  try {
    fd = openSync(dbPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return false;
  }
  try {
    if (!fstatSync(fd).isFile()) return false;
    const header = Buffer.alloc(sqliteHeaderBytes);
    if (readSync(fd, header, 0, header.length, 0) !== header.length) return false;
    return (
      header[18] === rollbackJournalFormat &&
      header[19] === rollbackJournalFormat &&
      header.readUInt32BE(60) <= version
    );
  } finally {
    closeSync(fd);
  }
}

function copyFile(source: string, target: string): void {
  const input = openSync(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(input).isFile()) throw new Error("The backup is not a regular file");
    const output = openSync(
      target,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      fchmodSync(output, 0o600);
      const buffer = Buffer.alloc(copyChunkBytes);
      for (;;) {
        const read = readSync(input, buffer, 0, buffer.length, null);
        if (read === 0) break;
        for (let written = 0; written < read;) {
          written += writeSync(output, buffer, written, read - written);
        }
      }
      fsyncSync(output);
    } finally {
      closeSync(output);
    }
  } finally {
    closeSync(input);
  }
}

function backupSound(path: string, version: number): boolean {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    const rows = db.prepare("PRAGMA quick_check").all();
    return (
      rows.length === 1 &&
      rows[0]?.quick_check === "ok" &&
      readNumber(db, "PRAGMA user_version", "user_version") === version
    );
  } catch {
    return false;
  } finally {
    db?.close();
  }
}

function pruneKept(dataDir: string, kept: string | undefined, context: ServiceContext): void {
  let entries: string[];
  try {
    entries = readdirSync(dataDir);
  } catch (error) {
    if (!isSystemError(error) || error.code !== "ENOENT") {
      context.err("Cannot read the data folder to remove older kept databases.");
    }
    return;
  }
  const names = entries
    .filter((name) => keptPattern.test(name) && statOrUndefined(join(dataDir, name))?.isFile())
    .sort()
    .reverse();
  const keep = kept ?? names[0];
  for (const name of names) {
    if (name === keep) continue;
    try {
      for (const suffix of ["", "-wal", "-shm"]) removeIfThere(join(dataDir, `${name}${suffix}`));
    } catch {
      context.err(`Cannot remove the older kept database ${name}.`);
    }
  }
}

function statOrUndefined(path: string) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (isSystemError(error) && error.code === "ENOENT") return undefined;
    throw error;
  }
}

function isThere(path: string): boolean {
  return statOrUndefined(path) !== undefined;
}

function removeIfThere(path: string): void {
  try {
    unlinkSync(path);
  } catch (error) {
    if (!isSystemError(error) || error.code !== "ENOENT") throw error;
  }
}

function removeQuietly(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    return;
  }
}

function syncFolder(path: string): void {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

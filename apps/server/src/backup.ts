import {
  fileMode,
  writePrivateText,
  folderMode,
  openPrivateSync,
  windowsFiles,
  owned,
  tightenFolder,
  tightenFile,
} from "./private-files.ts";
import {
  closeSync,
  constants,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  type Stats,
} from "node:fs";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { busyTimeoutMs, isDamageError, octal, readNumber } from "./database.ts";
import { ExitError, exitCode, isSystemError, osReason, unusable } from "./exit.ts";
import { log } from "./log.ts";

export const backupsFolderName = "backups";

export const keptBackups = 3;

const backupPattern = /^server-v(\d+)-(\d{8}T\d{6}Z)\.db$/;

const unfinishedPattern = /^server-v\d+-\d{8}T\d{6}Z\.db\.partial(?:-journal|-wal|-shm)?$/;

export function backupName(version: number, time: Date): string {
  return `server-v${version}-${timeStamp(time)}.db`;
}

/** A time in UTC to the second, as `YYYYMMDDTHHMMSSZ`. */
export function timeStamp(time: Date): string {
  return time
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z")
    .replace(/[-:]/g, "");
}

export interface FoundBackup {
  name: string;
  version: number;
  time: string;
}

/** The backups in a folder: regular files whose names match the pattern exactly, newest first. */
export function listBackups(folder: string): FoundBackup[] {
  folderMode(folder);
  const found: FoundBackup[] = [];
  for (const name of readdirSync(folder)) {
    const match = backupPattern.exec(name);
    if (!match) continue;
    if (!isRegularFile(join(folder, name))) continue;
    found.push({ name, version: Number(match[1]), time: match[2] as string });
  }
  return found.sort(
    (a, b) => compare(b.time, a.time) || b.version - a.version || compare(b.name, a.name),
  );
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

const migrationRecordName = "last-migration.json";

/** The change of schema that a start of the server began, and the backup it took right before. */
export interface MigrationRecord {
  backup: string;
  from: number;
  to: number;
}

/** Reaches the disk before it returns, so that no migration runs without its record. */
export function recordMigration(dataDir: string, record: MigrationRecord): void {
  const path = join(dataDir, migrationRecordName);
  const partial = `${path}.partial`;
  try {
    fileMode(path);
    writePrivateText(partial, JSON.stringify(record));
    syncFile(partial);
    renameSync(partial, path);
    syncDirectory(dataDir);
  } catch (error) {
    throw unusable(`Cannot write ${path}`, error);
  }
}

export function forgetMigration(dataDir: string): void {
  const path = join(dataDir, migrationRecordName);
  try {
    fileMode(path);
    rmSync(path, { force: true });
  } catch (error) {
    throw unusable(`Cannot remove ${path}`, error);
  }
}

/** Undefined when no start recorded one, or when its backup is gone. */
export function readMigration(dataDir: string): (MigrationRecord & FoundBackup) | undefined {
  let value: Partial<MigrationRecord> | null;
  try {
    value = JSON.parse(
      readFileSync(join(dataDir, migrationRecordName), "utf8"),
    ) as Partial<MigrationRecord> | null;
  } catch {
    return undefined;
  }
  const { backup, from, to } = value ?? {};
  if (typeof from !== "number" || typeof to !== "number") return undefined;
  const found = listBackups(join(dataDir, backupsFolderName)).find(({ name }) => name === backup);
  return found?.version === from ? { ...found, backup: found.name, from, to } : undefined;
}

/** The newest backup in a folder, or undefined when there is none or the folder cannot be read. */
export function newestBackup(folder: string): string | undefined {
  try {
    const [newest] = listBackups(folder);
    return newest && join(folder, newest.name);
  } catch {
    return undefined;
  }
}

/** A sentence that names the newest backup, for a message about a database the server refuses. */
export function describeNewestBackup(folder: string): string {
  const newest = newestBackup(folder);
  return newest === undefined ? "There is no backup." : `The newest backup is ${newest}.`;
}

/**
 * Makes sure the backups folder is usable. A missing one is created with mode 0700. An existing
 * one must be a directory owned by this user, not a symbolic link, and loses any permission for
 * the group or for others.
 */
export function prepareBackupsFolder(folder: string, uid: number | undefined): void {
  preparePrivateFolder(folder, uid, "backups folder");
}

/**
 * Makes sure a folder of the data folder that only this user may use is usable, by the rules of
 * the backups folder. `what` names it in messages, such as "backups folder".
 */
export function preparePrivateFolder(folder: string, uid: number | undefined, what: string): void {
  let created = false;
  try {
    mkdirSync(folder, { mode: folderMode(folder) });
    created = true;
  } catch (error) {
    if (!isSystemError(error) || error.code !== "EEXIST") {
      throw unusable(`Cannot create the ${what} ${folder}`, error);
    }
  }
  let stats: Stats;
  try {
    // The mode given to mkdir passes through the umask, so set it again on what was created.
    if (created) tightenFolder(folder);
    stats = lstatSync(folder);
  } catch (error) {
    throw unusable(`Cannot use the ${what} ${folder}`, error);
  }
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new ExitError(
      exitCode.unusable,
      `The ${what} ${folder} is ${stats.isSymbolicLink() ? "a symbolic link" : "not a folder"}, so the server leaves it alone and does not start`,
    );
  }
  if (!owned(stats, uid)) {
    throw new ExitError(
      exitCode.unusable,
      `The ${what} ${folder} belongs to user id ${stats.uid}, not to this user (${uid})`,
    );
  }
  if (created) {
    log(`Created the ${what} ${folder}`);
    return;
  }
  if (windowsFiles()) return;
  const mode = stats.mode & 0o777;
  if ((mode & 0o077) === 0) return;
  try {
    tightenFolder(folder);
  } catch (error) {
    throw unusable(`Cannot set the mode of the ${what} ${folder}`, error);
  }
  log(`Changed the ${what} ${folder} from mode ${octal(mode)} to 0700`);
}

/** Removes every unfinished backup in the folder, which only a crash can have left. */
export function removeUnfinishedBackups(folder: string): void {
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch (error) {
    throw unusable(`Cannot read the backups folder ${folder}`, error);
  }
  for (const name of names) {
    if (!unfinishedPattern.test(name)) continue;
    const path = join(folder, name);
    if (!isRegularFile(path)) continue;
    try {
      unlinkSync(path);
    } catch (error) {
      throw unusable(`Cannot remove the unfinished backup ${path}`, error);
    }
    log(`Removed the unfinished backup ${path}`);
  }
}

/**
 * Prunes the backups after one is written, in two steps. First every other backup of the same
 * schema version goes, so that a start retried after a failure does not push out the backups of
 * earlier versions. Then all but the newest three, by the time in their names, go. The backup
 * this start wrote is always kept, even when the clock has gone back. Only regular files whose
 * names match the backup pattern exactly are deleted; everything else in the folder is left alone.
 */
export function pruneBackups(folder: string, written: string, version: number): void {
  let found: FoundBackup[];
  try {
    found = listBackups(folder);
  } catch (error) {
    log(`Cannot read the backups folder ${folder} to remove old backups: ${osReason(error)}`);
    return;
  }
  const others = found.filter((backup) => backup.name !== written);
  const sameVersion = others.filter((backup) => backup.version === version);
  const earlier = others.filter((backup) => backup.version !== version);
  for (const backup of [...sameVersion, ...earlier.slice(keptBackups - 1)]) {
    const path = join(folder, backup.name);
    try {
      unlinkSync(path);
      log(`Removed the old backup ${path}`);
    } catch (error) {
      log(`Cannot remove the old backup ${path}: ${osReason(error)}`);
    }
  }
}

class Abandoned extends Error {}

export interface BackupOptions {
  db: DatabaseSync;
  dbPath: string;
  folder: string;
  version: number;
  applicationId: number;
  /** Whether a stop signal has arrived, which abandons the backup. */
  stopRequested: () => boolean;
}

/** The backup that was written, or that it was abandoned for a stop signal. */
export type BackupResult = { kind: "written"; path: string } | { kind: "abandoned" };

/**
 * Writes a checked backup of the open database into the folder. It is copied with SQLite's online
 * backup into a `.partial` file, made one file that opens on its own, checked, flushed to disk and
 * renamed to its final name. Any failure removes the temporary files.
 */
export async function writeBackup(options: BackupOptions): Promise<BackupResult> {
  const { db, dbPath, folder, version, stopRequested } = options;
  let name: string;
  try {
    name = await freeName(folder, version);
  } catch (error) {
    throw unusable(`Cannot use the backups folder ${folder}`, error);
  }
  const path = join(folder, name);
  const partial = `${path}.partial`;
  log(`Backing up the database to ${path}`);
  createEmpty(partial);
  try {
    await backup(db, partial, {
      progress: () => {
        if (stopRequested()) throw new Abandoned();
      },
    });
    await new Promise((resolve) => setImmediate(resolve));
    if (stopRequested()) throw new Abandoned();
    const problem = checkCopy(partial, version, options.applicationId);
    if (problem !== undefined) {
      if (!quickCheckPasses(db)) {
        throw new ExitError(
          exitCode.damaged,
          `The backup ${partial} failed its check (${problem}), and the database ${dbPath} fails its own quick check, so it is damaged. ${describeNewestBackup(folder)}`,
        );
      }
      throw new ExitError(
        exitCode.unusable,
        `The backup ${partial} failed its check, though the database ${dbPath} passes its own: ${problem}`,
      );
    }
    syncFile(partial);
    await new Promise((resolve) => setImmediate(resolve));
    if (stopRequested()) throw new Abandoned();
    if (exists(path)) {
      throw new ExitError(exitCode.unusable, `Cannot finish the backup: ${path} already exists`);
    }
    renameSync(partial, path);
    syncDirectory(folder);
  } catch (error) {
    removeTemporary(partial);
    if (error instanceof Abandoned) {
      log(`Abandoned the backup ${path} for a stop signal`);
      return { kind: "abandoned" };
    }
    if (error instanceof ExitError) throw error;
    if (isDamageError(error)) {
      throw new ExitError(
        exitCode.damaged,
        `Cannot back up the database ${dbPath}, because it is damaged: ${osReason(error)}. ${describeNewestBackup(folder)}`,
      );
    }
    throw unusable(`Cannot write the backup ${path}`, error);
  }
  log(`Backed up the database to ${path}`);
  return { kind: "written", path };
}

async function freeName(folder: string, version: number): Promise<string> {
  for (;;) {
    const name = backupName(version, new Date());
    if (!exists(join(folder, name)) && !exists(join(folder, `${name}.partial`))) return name;
    await sleep(1000 - (Date.now() % 1000) + 10);
  }
}

function createEmpty(path: string): void {
  let fd: number;
  try {
    fd = openSync(path, "wx", fileMode(path));
  } catch (error) {
    throw unusable(`Cannot write the backup ${path}`, error);
  }
  try {
    // The mode given to open passes through the umask, so set it again.
    tightenFile(fd);
  } catch (error) {
    closeSync(fd);
    removeTemporary(path);
    throw unusable(`Cannot set the mode of the backup ${path}`, error);
  }
  closeSync(fd);
}

function checkCopy(path: string, version: number, id: number): string | undefined {
  let copy: DatabaseSync | undefined;
  try {
    copy = new DatabaseSync(path, { timeout: busyTimeoutMs, enableForeignKeyConstraints: false });
    const mode = copy.prepare("PRAGMA journal_mode = DELETE").get()?.journal_mode;
    if (mode !== "delete") return `its journal mode stayed ${String(mode)}`;
    const integrity = copy.prepare("PRAGMA integrity_check").all();
    if (integrity.length !== 1 || integrity[0]?.integrity_check !== "ok") {
      return `its integrity check reported ${integrity
        .slice(0, 3)
        .map((row) => String(row.integrity_check))
        .join("; ")}`;
    }
    const copyId = readNumber(copy, "PRAGMA application_id", "application_id");
    const copyVersion = readNumber(copy, "PRAGMA user_version", "user_version");
    if (copyId !== id) return `its application_id is ${copyId}, not ${id}`;
    if (copyVersion !== version) return `its version is ${copyVersion}, not ${version}`;
    return undefined;
  } catch (error) {
    return osReason(error);
  } finally {
    copy?.close();
  }
}

function quickCheckPasses(db: DatabaseSync): boolean {
  try {
    const rows = db.prepare("PRAGMA quick_check").all();
    return rows.length === 1 && rows[0]?.quick_check === "ok";
  } catch {
    return false;
  }
}

export function syncDirectory(path: string) {
  if (!windowsFiles()) syncFile(path);
}

export function syncFile(path: string): void {
  const fd = windowsFiles() ? openPrivateSync(path, constants.O_RDWR) : openSync(path, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function removeTemporary(partial: string): void {
  for (const path of [partial, `${partial}-journal`, `${partial}-wal`, `${partial}-shm`]) {
    try {
      unlinkSync(path);
    } catch (error) {
      if (isSystemError(error) && error.code === "ENOENT") continue;
      log(`Cannot remove the temporary backup file ${path}: ${osReason(error)}`);
    }
  }
}

function exists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (isSystemError(error) && error.code === "ENOENT") return false;
    throw error;
  }
}

function isRegularFile(path: string): boolean {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}

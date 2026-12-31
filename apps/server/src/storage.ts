import type { DataDir } from "./data-dir.ts";
import { bindPrivateFiles, withPrivateFiles } from "./private-files.ts";
import { renameSync, statSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  backupsFolderName,
  describeNewestBackup,
  newestBackup,
  timeStamp,
  forgetMigration,
  prepareBackupsFolder,
  pruneBackups,
  recordMigration,
  removeUnfinishedBackups,
  writeBackup,
} from "./backup.ts";
import {
  applicationId,
  checkDatabaseFiles,
  classifyDatabase,
  createDatabaseFile,
  databaseFileName,
  databaseFiles,
  isBusyError,
  isDamageError,
  isStorageError,
  lockedMessage,
  openDatabase,
  readDatabaseInfo,
  useWriteAheadLog,
  type DatabaseFiles,
  type DatabaseInfo,
} from "./database.ts";
import { ExitError, exitCode, osReason, unusable } from "./exit.ts";
import { PatientDatabase } from "./full-disk.ts";
import { log } from "./log.ts";
import { runMigrations } from "./migrate.ts";
import { latestVersion, type Migration } from "./migrations.ts";

export type StorageOptions = ({ identity: DataDir["identity"] } | { uid: number }) & {
  /** The data folder, by its real path. The caller holds its lock. */
  dataDir: string;
  migrations: readonly Migration[];
  stopRequested: () => boolean;
};

/** The open database, and whether a stop signal ended the start before it was ready. */
export interface Storage {
  db: PatientDatabase;
  path: string;
  backupsFolder: string;
  /** A stop signal arrived before the database reached the server's version. */
  stopped: boolean;
}

let current: { path: string; backupNote: () => string } | undefined;

/**
 * Opens the database and brings it to the version of the last migration. It checks the files,
 * opens the one connection, reads what the database is before writing anything, refuses one that
 * is newer or not Whaleshark's, switches it to write-ahead logging and, when it is behind, backs
 * it up and runs the pending migrations in one transaction.
 */
export async function openStorage(options: StorageOptions): Promise<Storage> {
  const identity =
    "identity" in options ? options.identity : { kind: "posix" as const, uid: options.uid };
  return withPrivateFiles({ path: options.dataDir, identity }, () =>
    openVerified(options, identity.kind === "posix" ? identity.uid : undefined),
  );
}

async function openVerified(options: StorageOptions, uid: number | undefined): Promise<Storage> {
  const { dataDir, migrations } = options;
  const latest = latestVersion(migrations);
  const files = databaseFiles(join(dataDir, databaseFileName));
  const path = files.db;
  const backupsFolder = join(dataDir, backupsFolderName);
  const backupNote = () => describeNewestBackup(backupsFolder);

  const existing = checkDatabaseFiles(files, uid, backupNote);
  if (existing.db && statSync(path).size === 0) {
    refuseLostDatabase(files, backupsFolder);
    putEmptyAside(path);
    existing.db = false;
  }
  if (!existing.db) createDatabaseFile(path);

  let db: PatientDatabase;
  try {
    db = openDatabase(path, PatientDatabase) as PatientDatabase;
  } catch (error) {
    throw openFailure(error, path, `open the database ${path}`, backupNote);
  }
  const refuse = (error: unknown): never => {
    // Closing would checkpoint a `-wal` file that was there before into the database file, so
    // the connection is closed only when the database had no log beside it.
    if (!existing.wal && !existing.shm) closeQuietly(db);
    throw error;
  };

  let info: DatabaseInfo;
  try {
    info = readDatabaseInfo(db);
  } catch (error) {
    return refuse(openFailure(error, path, `read the database ${path}`, backupNote));
  }
  const kind = classifyDatabase(info, latest);
  if (kind === "newer") {
    refuse(
      new ExitError(
        exitCode.newer,
        `The database ${path} is at version ${info.version}, which a newer server wrote. This server knows versions up to ${latest}, so it leaves the database alone and does not start`,
      ),
    );
  }
  if (kind === "foreign") {
    refuse(
      new ExitError(
        exitCode.damaged,
        `${path} is not a Whaleshark database (application_id ${info.applicationId}, user_version ${info.version}, ${info.tables} schema ${info.tables === 1 ? "entry" : "entries"}), so the server leaves it alone and does not start. ${backupNote()}`,
      ),
    );
  }
  log(
    kind === "new"
      ? `Opened the new database ${path}, at version 0`
      : `Opened the database ${path}, at version ${info.version}`,
  );
  current = { path, backupNote: bindPrivateFiles(backupNote) };

  try {
    useWriteAheadLog(db, path);
  } catch (error) {
    if (!existing.wal && !existing.shm) closeQuietly(db);
    throw openFailure(
      error,
      path,
      `switch the database ${path} to write-ahead logging`,
      backupNote,
    );
  }
  const storage: Storage = { db, path, backupsFolder, stopped: false };
  if (kind === "current") return storage;
  try {
    const stopped = await bringUpToDate({ ...options, db, path, backupsFolder, info }, uid);
    return { ...storage, stopped };
  } catch (error) {
    const damaged =
      isDamageError(error) || (error instanceof ExitError && error.exitCode === exitCode.damaged);
    if (!damaged) closeQuietly(db);
    throw error;
  }
}

async function bringUpToDate(
  options: StorageOptions & {
    db: DatabaseSync;
    path: string;
    backupsFolder: string;
    info: DatabaseInfo;
  },
  uid: number | undefined,
): Promise<boolean> {
  const { db, path, dataDir, backupsFolder, info, migrations, stopRequested } = options;
  let note = "";
  if (info.version > 0) {
    if (await stopSeen(stopRequested)) return true;
    prepareBackupsFolder(backupsFolder, uid);
    removeUnfinishedBackups(backupsFolder);
    const result = await writeBackup({
      db,
      dbPath: path,
      folder: backupsFolder,
      version: info.version,
      applicationId,
      stopRequested,
    });
    if (result.kind === "abandoned") return true;
    const backup = result.path.slice(backupsFolder.length + 1);
    recordMigration(dataDir, {
      backup,
      from: info.version,
      to: latestVersion(migrations),
    });
    pruneBackups(backupsFolder, backup, info.version);
    note = `The backup ${result.path} is kept.`;
  } else forgetMigration(dataDir);
  if (await stopSeen(stopRequested)) return true;
  runMigrations({
    db,
    path,
    pending: migrations.slice(info.version),
    from: info.version,
    backupNote: note,
  });
  return false;
}

/**
 * Lets a stop signal that arrived while the server ran synchronous work reach its handler, then
 * says whether one did.
 */
export async function stopSeen(stopRequested: () => boolean): Promise<boolean> {
  await new Promise((resolve) => setImmediate(resolve));
  return stopRequested();
}

/** An empty database with a log or a backup had something in it before. */
function refuseLostDatabase(files: DatabaseFiles, backupsFolder: string): void {
  const log = statSync(files.wal, { throwIfNoEntry: false });
  if (!log?.size && newestBackup(backupsFolder) === undefined) return;
  throw new ExitError(
    exitCode.damaged,
    `The database ${files.db} is empty, but it was not before: something emptied it. The server leaves it alone and does not start. ${describeNewestBackup(backupsFolder)}`,
  );
}

function putEmptyAside(path: string): void {
  const aside = `${path}.empty-${timeStamp(new Date())}`;
  try {
    renameSync(path, aside);
  } catch (error) {
    throw unusable(`Cannot move the empty database ${path} aside`, error);
  }
  log(`The database ${path} was empty, so it is now ${aside} and the server starts with a new one`);
}

/** The exit code and message for an error that says the database is damaged, or undefined. */
export function damagedDatabaseFailure(error: unknown): ExitError | undefined {
  if (!isDamageError(error)) return undefined;
  const stack = error instanceof Error ? (error.stack ?? error.message) : String(error);
  const where = current
    ? `The database ${current.path} is damaged. ${current.backupNote()}`
    : "The database is damaged.";
  return new ExitError(exitCode.damaged, `${where}\n${stack}`);
}

/**
 * The exit code and message for an error that says the database cannot be written or read, such
 * as a full disk or a read-only file system, found while the server runs: code 4, with the
 * reason, as at the start. Undefined for any other error.
 */
export function unwritableDatabaseFailure(error: unknown): ExitError | undefined {
  if (!isStorageError(error)) return undefined;
  const what = current ? `use the database ${current.path}` : "use the database";
  if (isBusyError(error)) return new ExitError(exitCode.unusable, lockedMessage(what));
  return new ExitError(exitCode.unusable, `Cannot ${what}: ${osReason(error)}`);
}

function openFailure(
  error: unknown,
  path: string,
  what: string,
  backupNote: () => string,
): unknown {
  if (error instanceof ExitError) return error;
  if (isDamageError(error)) {
    return new ExitError(
      exitCode.damaged,
      `Cannot ${what}: it is damaged or is not a database (${osReason(error)}), so the server leaves it alone and does not start. ${backupNote()}`,
    );
  }
  if (isBusyError(error)) return new ExitError(exitCode.unusable, lockedMessage(what));
  if (isStorageError(error)) {
    return new ExitError(exitCode.unusable, `Cannot ${what}: ${osReason(error)}`);
  }
  return error;
}

function closeQuietly(db: DatabaseSync): void {
  try {
    db.close();
  } catch {
    return;
  }
}

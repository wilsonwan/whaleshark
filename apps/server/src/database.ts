import { fileMode, openPrivateSync, windowsFiles, owned, tightenFile } from "./private-files.ts";
import { accessSync, closeSync, constants, lstatSync, openSync, type Stats } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { ExitError, exitCode, isSystemError, unusable } from "./exit.ts";
import { log } from "./log.ts";

export const databaseFileName = "server.db";

/**
 * The SQLite `application_id` that marks a Whaleshark database: the bytes of "WSHK". It never
 * changes, because databases already carry it.
 */
export const applicationId = 0x5753484b;

/** How long a statement waits for a lock that another program holds. */
export const busyTimeoutMs = 5000;

/** SQLite's primary result codes that this server tells apart. */
const sqliteCode = {
  perm: 3,
  busy: 5,
  locked: 6,
  readOnly: 8,
  ioErr: 10,
  corrupt: 11,
  full: 13,
  cantOpen: 14,
  protocol: 15,
  noLfs: 22,
  auth: 23,
  notADatabase: 26,
} as const;

/** SQLite's primary result code for an error from `node:sqlite`, or undefined for any other. */
export function sqliteResultCode(error: unknown): number | undefined {
  if (!(error instanceof Error)) return undefined;
  const { code, errcode } = error as Error & { code?: unknown; errcode?: unknown };
  if (code !== "ERR_SQLITE_ERROR" || typeof errcode !== "number") return undefined;
  return errcode & 0xff;
}

/** An error from SQLite that says the database is damaged or is not a database. */
export function isDamageError(error: unknown): boolean {
  const code = sqliteResultCode(error);
  return code === sqliteCode.corrupt || code === sqliteCode.notADatabase;
}

/** An error from SQLite that says another connection holds a lock it needs. */
export function isBusyError(error: unknown): boolean {
  const code = sqliteResultCode(error);
  return code === sqliteCode.busy || code === sqliteCode.locked;
}

/**
 * An error from SQLite that comes from the disk, the file system or a lock: a full disk, a
 * read-only file system, a file it cannot open or write, or a database another program holds.
 */
export function isStorageError(error: unknown): boolean {
  const code = sqliteResultCode(error);
  return (
    code === sqliteCode.perm ||
    code === sqliteCode.busy ||
    code === sqliteCode.locked ||
    code === sqliteCode.readOnly ||
    code === sqliteCode.ioErr ||
    code === sqliteCode.full ||
    code === sqliteCode.cantOpen ||
    code === sqliteCode.protocol ||
    code === sqliteCode.noLfs ||
    code === sqliteCode.auth
  );
}

/** The message for a database that another program kept locked past the busy timeout. */
export function lockedMessage(what: string): string {
  return `Cannot ${what}: the database is locked by another program, and stayed locked for more than ${busyTimeoutMs / 1000} seconds`;
}

/** The three files that make up the database: the file itself, and SQLite's log beside it. */
export interface DatabaseFiles {
  db: string;
  wal: string;
  shm: string;
}

export function databaseFiles(dbPath: string): DatabaseFiles {
  return { db: dbPath, wal: `${dbPath}-wal`, shm: `${dbPath}-shm` };
}

export type ExistingFiles = Record<keyof DatabaseFiles, boolean>;

/**
 * Checks the database's files before SQLite opens them, and returns which exist. Each existing
 * file must be a regular file owned by this user, not a symbolic link, that the user can read and
 * write. One with any permission for the group or for others is set to 0600. A missing database
 * beside a `-wal` or `-shm` file is refused with code 7, and nothing is created.
 */
export function checkDatabaseFiles(
  files: DatabaseFiles,
  uid: number | undefined,
  describeBackup: () => string,
): ExistingFiles {
  const stats = {
    db: statEntry(files.db, uid),
    wal: statEntry(files.wal, uid),
    shm: statEntry(files.shm, uid),
  };
  if (stats.db === undefined && (stats.wal !== undefined || stats.shm !== undefined)) {
    const logs = [stats.wal && files.wal, stats.shm && files.shm].filter(Boolean).join(" and ");
    throw new ExitError(
      exitCode.damaged,
      `The database ${files.db} is missing, but ${logs} ${logs.includes(" and ") ? "are" : "is"} beside it: something removed the database from under its log. The server creates nothing and does not start. ${describeBackup()}`,
    );
  }
  const present = (["db", "wal", "shm"] as const).filter((key) => stats[key] !== undefined);
  for (const key of present) {
    const path = files[key];
    const required = fileMode(path);
    if (required === undefined) {
      try {
        closeSync(openPrivateSync(path, constants.O_RDWR));
      } catch (error) {
        throw unusable(`This user cannot both read and write ${path}`, error);
      }
      continue;
    }
    const mode = (stats[key] as Stats).mode & 0o777;
    if ((mode & required) !== required) {
      throw new ExitError(
        exitCode.unusable,
        `This user cannot both read and write ${path}, which has mode ${octal(mode)}, so the server does not start`,
      );
    }
    try {
      accessSync(path, constants.R_OK | constants.W_OK);
    } catch (error) {
      throw unusable(`This user cannot both read and write ${path}`, error);
    }
  }
  for (const key of present) {
    const path = files[key];
    if (windowsFiles()) break;
    const mode = (stats[key] as Stats).mode & 0o777;
    if ((mode & 0o077) === 0) continue;
    try {
      tightenFile(path);
    } catch (error) {
      throw unusable(`Cannot set the mode of ${path}`, error);
    }
    log(`Changed ${path} from mode ${octal(mode)} to 0600`);
  }
  return { db: stats.db !== undefined, wal: stats.wal !== undefined, shm: stats.shm !== undefined };
}

function statEntry(path: string, uid: number | undefined): Stats | undefined {
  let stats: Stats;
  try {
    stats = lstatSync(path);
  } catch (error) {
    if (isSystemError(error) && error.code === "ENOENT") return undefined;
    throw unusable(`Cannot use ${path}`, error);
  }
  if (stats.isSymbolicLink()) {
    throw new ExitError(
      exitCode.unusable,
      `${path} is a symbolic link, so the server leaves it alone and does not start`,
    );
  }
  if (!stats.isFile()) {
    throw new ExitError(
      exitCode.unusable,
      `${path} is not a regular file, so the server leaves it alone and does not start`,
    );
  }
  if (!owned(stats, uid)) {
    throw new ExitError(
      exitCode.unusable,
      `${path} belongs to user id ${stats.uid}, not to this user (${uid}), so the server does not start`,
    );
  }
  return stats;
}

/** Creates an empty database file with mode 0600. It fails if anything is at the path. */
export function createDatabaseFile(path: string): void {
  let fd: number;
  try {
    fd = openSync(path, "wx", fileMode(path));
  } catch (error) {
    throw unusable(`Cannot create the database ${path}`, error);
  }
  try {
    // The mode given to open passes through the umask, so set it again.
    tightenFile(fd);
  } catch (error) {
    throw unusable(`Cannot set the mode of the database ${path}`, error);
  } finally {
    closeSync(fd);
  }
  log(`Created the database ${path}`);
}

/**
 * Opens the server's one connection to the database, with foreign key enforcement on, extension
 * loading off, a busy timeout and `synchronous = FULL`. It does not read or write the file yet.
 */
export function openDatabase(path: string, Database = DatabaseSync): DatabaseSync {
  const db = new Database(path, {
    timeout: busyTimeoutMs,
    enableForeignKeyConstraints: true,
    allowExtension: false,
  });
  db.exec("PRAGMA synchronous = FULL");
  return db;
}

export interface DatabaseInfo {
  applicationId: number;
  version: number;
  tables: number;
}

/** Reads the database's `application_id`, its `user_version` and how many schema entries it has. */
export function readDatabaseInfo(db: DatabaseSync): DatabaseInfo {
  return {
    applicationId: readNumber(db, "PRAGMA application_id", "application_id"),
    version: readNumber(db, "PRAGMA user_version", "user_version"),
    tables: readNumber(db, "SELECT count(*) AS count FROM sqlite_schema", "count"),
  };
}

export function readNumber(db: DatabaseSync, sql: string, column: string): number {
  const value = db.prepare(sql).get()?.[column];
  if (typeof value !== "number") throw new Error(`${sql} returned no number`);
  return value;
}

/** What a database is, from its `application_id`, `user_version` and schema. */
export type DatabaseKind = "new" | "behind" | "current" | "newer" | "foreign";

/** Tells what a database is, for a server whose last migration is `latest`. */
export function classifyDatabase(info: DatabaseInfo, latest: number): DatabaseKind {
  if (info.applicationId === 0 && info.version === 0 && info.tables === 0) return "new";
  if (info.applicationId !== applicationId || info.version < 1) return "foreign";
  if (info.version > latest) return "newer";
  return info.version < latest ? "behind" : "current";
}

/** Switches the database to write-ahead logging, which it keeps in its header. */
export function useWriteAheadLog(db: DatabaseSync, path: string): void {
  const row = db.prepare("PRAGMA journal_mode = WAL").get();
  if (row?.journal_mode !== "wal") {
    throw new ExitError(
      exitCode.unusable,
      `Cannot switch the database ${path} to write-ahead logging: SQLite kept the journal mode ${String(row?.journal_mode)}`,
    );
  }
}

export function octal(mode: number): string {
  return mode.toString(8).padStart(4, "0");
}

import { getSystemErrorMessage } from "node:util";

export const exitCode = {
  /** Stopped cleanly after a signal. */
  stopped: 0,
  /** An unexpected error, or the socket was removed or replaced while running. */
  failed: 1,
  usage: 2,
  /** Another server holds the lock for the data folder. */
  locked: 3,
  /**
   * The data folder, the socket path, the database files or the backups folder cannot be used, or
   * a backup could not be written or checked.
   */
  unusable: 4,
  /** The database was written by a newer server. */
  newer: 5,
  /** A migration failed. The database is left at the version it had. */
  migrationFailed: 6,
  /** The database is damaged, or is not a Whaleshark database. */
  damaged: 7,
  /** `install` was asked to replace the installed server with an older version. */
  older: 8,
  /** No server answers at the socket. Only `attach` uses it. */
  notRunning: 9,
  /** `rollback` needs a backup of the database that is not kept. */
  noBackup: 10,
  /** `record check` found something that is worth a look. */
  found: 11,
  /** `record show` knows nothing with the given id. */
  notFound: 12,
} as const;

/** A failure that ends the process with a given exit code and a message for the log. */
export class ExitError extends Error {
  exitCode: number;

  constructor(code: number, message: string) {
    super(message);
    this.name = "ExitError";
    this.exitCode = code;
  }
}

export function isSystemError(error: unknown): error is NodeJS.ErrnoException & { code: string } {
  return error instanceof Error && typeof (error as NodeJS.ErrnoException).code === "string";
}

/** The operating system's reason for an error, such as "read-only file system (EROFS)". */
export function osReason(error: unknown): string {
  if (isSystemError(error) && typeof error.errno === "number") {
    // Node's recursive `rmSync` reports a positive errno, where every other call reports a negative one.
    return `${getSystemErrorMessage(-Math.abs(error.errno))} (${error.code})`;
  }
  return error instanceof Error ? error.message : String(error);
}

/** An ExitError with code 4 that gives the operating system's reason. */
export function unusable(message: string, error: unknown): ExitError {
  return new ExitError(exitCode.unusable, `${message}: ${osReason(error)}`);
}

import { getSystemErrorMessage } from "node:util";

/** The exit codes of the server's commands. */
export const exitCode = {
  /** Stopped cleanly after a signal. */
  stopped: 0,
  /** An unexpected error, or the socket was removed or replaced while running. */
  failed: 1,
  usage: 2,
  /** Another server holds the lock for the data folder. */
  locked: 3,
  /** The data folder or the socket path cannot be used. */
  unusable: 4,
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
    return `${getSystemErrorMessage(error.errno)} (${error.code})`;
  }
  return error instanceof Error ? error.message : String(error);
}

/** An ExitError with code 4 that gives the operating system's reason. */
export function unusable(message: string, error: unknown): ExitError {
  return new ExitError(exitCode.unusable, `${message}: ${osReason(error)}`);
}

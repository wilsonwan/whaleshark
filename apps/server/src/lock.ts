import { createHash } from "node:crypto";
import { createServer, type Server } from "node:net";
import { ExitError, exitCode, isSystemError } from "./exit.ts";

/**
 * The name of the lock for a data folder: a socket in Linux's abstract namespace, derived from the
 * user id and the folder's real path only. The leading zero byte puts it in that namespace.
 */
export function lockName(uid: number, realDataDir: string): string {
  const hash = createHash("sha256").update(`${uid}\0${realDataDir}`).digest("hex");
  return `\0whaleshark-server/${uid}/${hash}`;
}

/**
 * Binds the lock and holds it for the life of the process. The operating system releases it when
 * the process ends, however it ends. Another server on the same data folder gives exit code 3.
 */
export function acquireLock(uid: number, realDataDir: string): Promise<Server> {
  return new Promise((resolve, reject) => {
    // The lock carries nothing: a connection to it is closed at once.
    const lock = createServer((connection) => connection.destroy());
    lock.once("error", (error) => {
      reject(
        isSystemError(error) && error.code === "EADDRINUSE"
          ? new ExitError(
              exitCode.locked,
              `Another server is already running for the data folder ${realDataDir}`,
            )
          : error,
      );
    });
    lock.listen(lockName(uid, realDataDir), () => {
      lock.removeAllListeners("error");
      lock.on("error", () => {
        // An accept error on the lock concerns one connection, which is closed anyway.
      });
      resolve(lock);
    });
  });
}

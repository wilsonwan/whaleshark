import { createHash } from "node:crypto";
import { createServer, type Server } from "node:net";
import { hostPathKey } from "@whaleshark/protocol";
import { localSystem } from "../../../packages/local-server/src/local-server.ts";
import { ExitError, exitCode, isSystemError, unusable } from "./exit.ts";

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
export async function acquireLock(
  uid: number | undefined,
  realDataDir: string,
  system = localSystem(process.platform),
): Promise<Server> {
  if (system.platform === "win32") {
    const hash = createHash("sha256").update(hostPathKey(realDataDir)).digest("hex");
    try {
      return await system.listen(`\\\\.\\pipe\\whaleshark-lock-${hash}`, (socket) =>
        socket.destroy(),
      );
    } catch (error) {
      if (isSystemError(error) && error.code === "EADDRINUSE")
        throw new ExitError(
          exitCode.locked,
          `Another server is already running for the data folder ${realDataDir}`,
        );
      throw unusable(`Cannot lock the data folder ${realDataDir}`, error);
    }
  }
  if (uid === undefined)
    throw new ExitError(
      exitCode.unusable,
      `Cannot determine the user id for the data folder ${realDataDir}`,
    );
  return new Promise((resolve, reject) => {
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
      lock.on("error", () => {});
      resolve(lock);
    });
  });
}

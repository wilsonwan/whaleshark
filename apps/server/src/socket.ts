import { chmodSync, lstatSync, unlinkSync, type Stats } from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";
import { ExitError, exitCode, isSystemError, unusable } from "./exit.ts";
import { log } from "./log.ts";
import { maxSocketPathBytes } from "./paths.ts";

/** Refuses a socket path that Linux cannot bind, rather than shortening or moving it. */
export function checkSocketPathLength(path: string): void {
  const bytes = Buffer.byteLength(path);
  if (bytes > maxSocketPathBytes) {
    throw new ExitError(
      exitCode.unusable,
      `The socket path ${path} is ${bytes} bytes long, over Linux's limit of ${maxSocketPathBytes} bytes`,
    );
  }
}

/**
 * Clears the way for the socket. Call it only while holding the lock. A socket file is replaced
 * only when a connection to it is refused, which means the server that made it has ended. A
 * server that answers is still serving, even though the lock did not show it, as when it runs in
 * another network namespace: it is left alone and this server exits with code 3. Anything else at
 * the path is left alone too.
 */
export async function clearStaleSocket(path: string, dataDir: string): Promise<void> {
  let stats: Stats;
  try {
    stats = lstatSync(path);
  } catch (error) {
    if (isSystemError(error) && error.code === "ENOENT") return;
    throw unusable(`Cannot use the socket path ${path}`, error);
  }
  if (!stats.isSocket()) {
    throw new ExitError(
      exitCode.unusable,
      `${path} exists and is not a socket, so the server leaves it alone and does not start`,
    );
  }
  const probe = await probeSocket(path, 2000);
  if (probe === "gone") return;
  if (probe === "answers" || probe === "timeout") {
    throw new ExitError(
      exitCode.locked,
      `Another server is already running for the data folder ${dataDir}`,
    );
  }
  if (probe !== "refused") throw unusable(`Cannot check the socket file ${path}`, probe);
  try {
    unlinkSync(path);
  } catch (error) {
    throw unusable(`Cannot replace the socket file ${path}`, error);
  }
  log(`Replaced the socket file ${path} left by a server that did not stop cleanly`);
}

/**
 * Tries to connect to a socket file: a server answers, the connection is refused because no
 * process listens, the file is gone, time runs out, or another error says why it failed.
 */
function probeSocket(
  path: string,
  timeoutMs: number,
): Promise<"answers" | "refused" | "gone" | "timeout" | Error> {
  return new Promise((resolve) => {
    const socket = connect(path);
    const done = (outcome: "answers" | "refused" | "gone" | "timeout" | Error) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(outcome);
    };
    const timer = setTimeout(() => done("timeout"), timeoutMs);
    socket.once("connect", () => done("answers"));
    socket.once("error", (error) => {
      if (isSystemError(error) && error.code === "ECONNREFUSED") done("refused");
      else if (isSystemError(error) && error.code === "ENOENT") done("gone");
      else done(error);
    });
  });
}

/** Which file a socket is: a removed or replaced socket file has another identity. */
export interface FileIdentity {
  dev: number;
  ino: number;
}

/** The identity of the socket file at a path, or undefined when there is no socket there. */
export function socketIdentity(path: string): FileIdentity | undefined {
  try {
    const stats = lstatSync(path);
    return stats.isSocket() ? { dev: stats.dev, ino: stats.ino } : undefined;
  } catch (error) {
    if (isSystemError(error) && (error.code === "ENOENT" || error.code === "ENOTDIR")) {
      return undefined;
    }
    throw error;
  }
}

export function sameFile(a: FileIdentity | undefined, b: FileIdentity | undefined): boolean {
  return a !== undefined && b !== undefined && a.dev === b.dev && a.ino === b.ino;
}

/** A listening socket and the identity of its file. */
export interface Listener {
  server: Server;
  identity: FileIdentity;
}

/** Listens on the socket path, sets the socket file to 0600 and hands each connection on. */
export async function listen(path: string, accept: (socket: Socket) => void): Promise<Listener> {
  const server = createServer(accept);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => {
      server.off("error", reject);
      resolve();
    });
  }).catch((error: unknown) => {
    throw unusable(`Cannot create the socket ${path}`, error);
  });
  server.on("error", (error) => log(`Could not accept a connection: ${error.message}`));
  try {
    chmodSync(path, 0o600);
  } catch (error) {
    throw unusable(`Cannot set the mode of the socket ${path}`, error);
  }
  const identity = socketIdentity(path);
  if (identity === undefined) {
    throw new ExitError(exitCode.failed, `The socket ${path} disappeared as it was created`);
  }
  return { server, identity };
}

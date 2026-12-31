import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { constants } from "node:os";
import { basename, join } from "node:path";
import { quote } from "../apps/server/src/log.ts";
import { maxSocketPathBytes, serverArgs, socketFileName } from "../apps/server/src/paths.ts";

const maxNameLength = 24;
export const socketTooLongExitCode = 2;

export class SocketPathTooLong extends Error {}

/**
 * The data folder of a checkout's development instance: `~/.whaleshark-dev/<id>`. The id is the
 * checkout folder's name, for people to recognise, and a hash of its real path, so it stays the
 * same across runs and differs between checkouts. The name is shortened, and dropped when it must
 * be, until the folder's socket path is at most `maxSocketPathBytes`; the hash is never shortened.
 * Throws `SocketPathTooLong` when even the hash alone is too long.
 */
export function devDataDir(checkout: string, home: string): string {
  const real = realpathSync(checkout);
  const hash = createHash("sha256").update(real).digest("hex").slice(0, 12);
  const root = join(home, ".whaleshark-dev");
  const withName = Buffer.byteLength(join(root, `-${hash}`, socketFileName));
  const room = process.platform === "win32" ? maxNameLength : maxSocketPathBytes - withName;
  const name = basename(real)
    .replace(/[^A-Za-z0-9._-]/g, "-")
    .slice(0, Math.min(maxNameLength, Math.max(room, 0)))
    .replace(/-+$/, "");
  const dir = join(root, name ? `${name}-${hash}` : hash);
  const socket = join(dir, socketFileName);
  const length = Buffer.byteLength(socket);
  if (process.platform !== "win32" && length > maxSocketPathBytes) {
    throw new SocketPathTooLong(
      `The development server's socket would be ${quote(socket, 300)}, which is ${length} bytes, and Linux allows ${maxSocketPathBytes}. Use a shorter home folder.`,
    );
  }
  return dir;
}

/** Prints why and exits with `socketTooLongExitCode` when the socket path cannot fit. */
export function devDataDirOrExit(checkout: string, home: string): string {
  try {
    return devDataDir(checkout, home);
  } catch (error) {
    if (!(error instanceof SocketPathTooLong)) throw error;
    console.error(error.message);
    process.exit(socketTooLongExitCode);
  }
}

/**
 * Electron's arguments for a checkout's development desktop. `extra` is what the caller gave the
 * runner, such as `--remote-debugging-port=<port>`; a web port or a data folder given there is
 * dropped.
 */
export function devDesktopArgs(
  webDevPort: string,
  dataDir: string,
  extra: readonly string[],
): string[] {
  const reserved = ["--web-dev-port", "--data-dir"];
  return [
    `--web-dev-port=${webDevPort}`,
    `--data-dir=${dataDir}`,
    ...extra.filter((arg) => !reserved.some((name) => arg === name || arg.startsWith(`${name}=`))),
  ];
}

/**
 * Runs a server command in the foreground and resolves with its exit code. Ctrl+C reaches the
 * server with the rest of the terminal's process group; the stop signals are also passed on, so
 * the server stops cleanly however this process is asked to stop.
 */
export function runServerCommand(args: readonly string[]): Promise<number> {
  const child = spawn(process.execPath, serverArgs(args), { stdio: "inherit" });
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  const forward = (signal: NodeJS.Signals) => child.kill(signal);
  for (const signal of signals) process.on(signal, forward);
  return new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      for (const name of signals) process.off(name, forward);
      resolve(code ?? 128 + (signal ? constants.signals[signal] : 0));
    });
  });
}

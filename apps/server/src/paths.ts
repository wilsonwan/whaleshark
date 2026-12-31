import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { LocalSystem } from "../../../packages/local-server/src/local-server.ts";

export type { LocalSystem };

export const socketFileName = "server.sock";

/** Linux keeps a socket path in 108 bytes, one of them the terminating zero. */
export const maxSocketPathBytes = 107;

/**
 * The program file `name` beside the module at `moduleUrl`, with that module's extension: `.ts`
 * in a checkout, `.js` in a bundle, which builds every program and the code they share into one
 * folder.
 */
export function programBeside(moduleUrl: string, name: string): string {
  return fileURLToPath(new URL(`./${name}${extname(new URL(moduleUrl).pathname)}`, moduleUrl));
}

/** The entry file, which takes a command as its first argument. */
export const entryPath = programBeside(import.meta.url, "main");

/** The Node arguments that start the entry with the given command and options. */
export function serverArgs(args: readonly string[]): string[] {
  return ["--disable-sigusr1", entryPath, ...args];
}

export function defaultDataDir(home: string = homedir()): string {
  return join(home, ".whaleshark");
}

/** The data folder named by `--data-dir`, resolved against the working folder, or the default. */
export function resolveDataDir(option: string | undefined, home: string = homedir()): string {
  return option === undefined ? defaultDataDir(home) : resolve(option);
}

/** The socket path for a data folder, through its real path when the folder exists. */
export function socketPathFor(dataDir: string): string {
  let real: string;
  try {
    real = realpathSync(dataDir);
  } catch {
    real = dataDir;
  }
  return join(real, process.platform === "win32" ? "server.pipe.json" : socketFileName);
}

/** Loads the transport only for a possible connection. The deadline uses performance.now() in milliseconds. */
export async function connectForAttach(
  dataDir: string,
  until: number | undefined,
  system?: LocalSystem,
) {
  if (
    !system &&
    process.platform !== "win32" &&
    Buffer.byteLength(join(dataDir, socketFileName)) <= maxSocketPathBytes
  ) {
    statSync(dataDir);
  }
  const { connectLocalServer, localSystem } =
    await import("../../../packages/local-server/src/local-server.ts");
  return connectLocalServer(dataDir, system ?? localSystem(process.platform), {
    timeoutMs: until === undefined ? undefined : until - performance.now(),
  });
}

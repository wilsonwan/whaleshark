import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const socketFileName = "server.sock";

/** Linux keeps a socket path in 108 bytes, one of them the terminating zero. */
export const maxSocketPathBytes = 107;

/**
 * The path of the program file `name` beside the module at `moduleUrl`, with that module's
 * extension: `.ts` in a checkout, and `.js` in a bundle, which builds every program and the code
 * they share into one folder.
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
  let real = dataDir;
  try {
    real = realpathSync(dataDir);
  } catch {
    // A folder that does not exist yet has no other spelling.
  }
  return join(real, socketFileName);
}

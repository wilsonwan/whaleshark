import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { extname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The server of scrcpy, which runs on an Android device and sends its screen as H.264. Its protocol
 * may change with every version, so the version, the file and `scrcpy-stream.ts` change together.
 */
export const videoProgram = {
  version: "5.2",
  url: "https://github.com/Genymobile/scrcpy/releases/download/v5.2/scrcpy-server-v5.2",
  sha256: "24c077cb675b72adfa759e9d46a561585201a999fba172e196de85c71aae7e56",
} as const;

/** The program's name in a bundle, beside the folder of the server's own code. */
export const videoProgramFile = "scrcpy-server";

/** Where the builds of a checkout keep what they downloaded. */
export function downloadsFolder(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  const base = env.XDG_CACHE_HOME;
  const root = base !== undefined && isAbsolute(base) ? base : join(home, ".cache");
  return join(root, "whaleshark-build", "node");
}

/** Undefined when the file is not there, as in a checkout that never downloaded it. */
export function findVideoProgram(moduleUrl: string = import.meta.url): string | undefined {
  const isCheckout = extname(new URL(moduleUrl).pathname) === ".ts";
  const path = isCheckout
    ? join(downloadsFolder(), `scrcpy-server-v${videoProgram.version}`)
    : fileURLToPath(new URL(`../${videoProgramFile}`, moduleUrl));
  return existsSync(path) ? path : undefined;
}

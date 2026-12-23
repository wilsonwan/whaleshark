import { windowsProgram, type Platform } from "../platform";
import { runLimited, type Spawn } from "../ssh/run-limited";

/** The key that electron-builder's installer writes: a UUID of version 5 made from the app's id. */
export const listKey =
  "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\632560a8-d359-54d5-ae59-018a866ab2fe";
const listMs = 10_000;

interface Options {
  env: NodeJS.ProcessEnv;
  platform: Platform;
  spawn?: Spawn;
}

/**
 * Says in Windows' list of apps which version runs, since only the installer writes it there and an
 * update does not run that part. An app that is not in the list stays out of it.
 */
export async function showVersion(version: string, { env, platform, spawn }: Options) {
  const program = windowsProgram(env, "reg.exe");
  if (!program) return;
  const registry = async (...args: string[]) => {
    const run = await runLimited(program, args, {
      env,
      platform,
      spawn,
      timeoutMs: listMs,
      maxBytes: 16 * 1024,
      stdout: "complete",
    });
    return run.kind === "done" && run.exitCode === 0 ? run.output : undefined;
  };
  const values = [
    ["DisplayVersion", version],
    ["DisplayName", `Whaleshark ${version}`],
  ] as const;
  for (const [name, value] of values) {
    const shown = await registry("query", listKey, "/v", name);
    if (shown === undefined) return;
    if (/REG_SZ\s+(.*?)\s*$/mu.exec(shown)?.[1] !== value)
      await registry("add", listKey, "/v", name, "/t", "REG_SZ", "/d", value, "/f");
  }
}

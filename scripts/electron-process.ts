import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

export async function runElectron(
  args: string[],
  options: {
    executable?: string;
    entry?: string;
    headless?: boolean;
    timeoutMs?: number;
    env?: NodeJS.ProcessEnv;
  } = {},
): Promise<number> {
  const desktop = new URL("../apps/desktop/", import.meta.url);
  const electron: unknown =
    options.executable ?? createRequire(new URL("package.json", desktop))("electron");
  if (typeof electron !== "string") throw new Error("Missing Electron executable");
  const electronArgs = options.executable
    ? args
    : [options.entry ?? fileURLToPath(desktop), ...args];
  const group = options.timeoutMs !== undefined && process.platform !== "win32";
  const env = { ...(options.env ?? process.env) };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(
    options.headless ? "xvfb-run" : electron,
    options.headless ? ["-a", electron, "--ozone-platform=x11", ...electronArgs] : electronArgs,
    { stdio: "inherit", detached: group, env },
  );
  function stop() {
    if (!child.pid) return;
    try {
      if (group) process.kill(-child.pid, "SIGKILL");
      else child.kill();
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
    }
  }
  const timeout =
    options.timeoutMs === undefined
      ? undefined
      : setTimeout(() => {
          console.error("Desktop smoke check timed out");
          stop();
        }, options.timeoutMs);
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    return await new Promise<number>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code) => resolve(code ?? 1));
    });
  } finally {
    clearTimeout(timeout);
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    if (group) stop();
  }
}

import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

export interface CheckDisplay {
  virtual: boolean;
  args: string[];
}

/** Picks X11 wherever it is offered, since Electron can hang at launch on a Wayland session. */
export function checkDisplay(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): CheckDisplay {
  const virtual = platform === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY;
  const x11 = platform === "linux" && (virtual || !!env.DISPLAY);
  return { virtual, args: x11 ? ["--ozone-platform=x11"] : [] };
}

/** The command and arguments that start a program on the display. A virtual one gets its own size. */
export function onDisplay(
  program: string,
  args: string[],
  display?: CheckDisplay,
): [command: string, args: string[]] {
  if (!display?.virtual) return [program, args];
  return ["xvfb-run", ["-a", "-s", "-screen 0 1280x1024x24", program, ...args]];
}

export async function runElectron(
  args: string[],
  options: {
    executable?: string;
    entry?: string;
    display?: CheckDisplay;
    timeoutMs?: number;
    env?: NodeJS.ProcessEnv;
  } = {},
): Promise<number> {
  const desktop = new URL("../apps/desktop/", import.meta.url);
  const electron: unknown =
    options.executable ?? createRequire(new URL("package.json", desktop))("electron");
  if (typeof electron !== "string") throw new Error("Missing Electron executable");
  const electronArgs = [
    ...(options.display?.args ?? []),
    ...(options.executable ? [] : [options.entry ?? fileURLToPath(desktop)]),
    ...args,
  ];
  const group = options.timeoutMs !== undefined && process.platform !== "win32";
  const env = { ...(options.env ?? process.env) };
  delete env.ELECTRON_RUN_AS_NODE;
  const [command, commandArgs] = onDisplay(electron, electronArgs, options.display);
  const child = spawn(command, commandArgs, { stdio: "inherit", detached: group, env });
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

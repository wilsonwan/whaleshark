import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import type { ProcessEnd } from "../apps/desktop/src/smoke-timing.ts";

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

/**
 * The command and arguments that start a program on the display. A virtual one gets its own size, and
 * `-noreset`, since Xvfb otherwise starts over when its last window closes and refuses who comes then.
 */
export function onDisplay(
  program: string,
  args: string[],
  display?: CheckDisplay,
  size = "1280x1024",
): [command: string, args: string[]] {
  if (!display?.virtual) return [program, args];
  return ["xvfb-run", ["-a", "-s", `-screen 0 ${size}x24 -noreset`, program, ...args]];
}

const desktop = new URL("../apps/desktop/", import.meta.url);

/** The Electron that the desktop app of this checkout is built for. */
export function electronPath(): string {
  const electron: unknown = createRequire(new URL("package.json", desktop))("electron");
  if (typeof electron !== "string") throw new Error("Missing Electron executable");
  return electron;
}

export async function endOfElectron(
  args: string[],
  options: {
    executable?: string;
    entry?: string;
    display?: CheckDisplay;
    timeoutMs?: number;
    env?: NodeJS.ProcessEnv;
  } = {},
): Promise<ProcessEnd> {
  const electron = options.executable ?? electronPath();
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
  let stopped: string | undefined;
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
          stopped = `no end after ${options.timeoutMs} ms`;
          stop();
        }, options.timeoutMs);
  const onSignal = (signal: NodeJS.Signals) => {
    stopped = `it got ${signal}`;
    stop();
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  try {
    return await new Promise<ProcessEnd>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code, signal) => resolve({ code, signal, stopped }));
    });
  } finally {
    clearTimeout(timeout);
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    if (group) stop();
  }
}

export async function runElectron(args: string[]): Promise<number> {
  return (await endOfElectron(args)).code ?? 1;
}

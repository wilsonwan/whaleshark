import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";
import { serverArgs } from "../apps/server/src/paths.ts";

/** How long the server has to start listening. */
export const listenTimeoutMs = 30_000;

/** The name of the folder the smoke check adds as a project. */
export const smokeProjectName = "smoke-project";

/** The temporary folders of one smoke run. */
export interface SmokeFolders {
  /** The server's data folder. */
  dataDir: string;
  /** The desktop app's user data folder. */
  userData: string;
  /** The server's home folder, so that what the folder browser lists depends on nothing else. */
  home: string;
  /** A folder named `smoke-project` in the home folder, for the check to add as a project. */
  project: string;
}

/** Where the stop signals come from: the process, or a stand-in in tests. */
export interface SignalSource {
  on(signal: "SIGINT" | "SIGTERM", listener: (signal: NodeJS.Signals) => void): unknown;
  off(signal: "SIGINT" | "SIGTERM", listener: (signal: NodeJS.Signals) => void): unknown;
}

export interface SmokeOptions {
  /** The environment the server runs in. The current one when missing. */
  env?: NodeJS.ProcessEnv;
  /** Where the server's log goes when the check fails. */
  report?: (text: string) => void;
  signals?: SignalSource;
  /** The folder the temporary folders are made in. The system's when missing. */
  root?: string;
}

const stopSignals = ["SIGINT", "SIGTERM"] as const;

/**
  Runs a check against a server from this checkout. It makes the temporary folders: the data
  folder, the app's user data folder, and a home folder for the server that holds only a folder
  named `smoke-project`, for the check to add as a project. It starts
  `run --data-dir <folder>` on this Node, waits until the server logs that it listens, and runs
  the check. Then it stops the server with SIGTERM and removes the folders, whether the check
  passed or failed. A SIGINT or SIGTERM at any point stops the server, lets the check end, and
  removes the folders too; the run then resolves with 128 plus the signal's number. Otherwise it
  resolves with the check's exit code, or 1 when the server did not start or exited with a code
  other than 0, in which case it reports the server's log. This is the only place outside the
  server's own tests that starts a server: no client does.
*/
export async function runSmoke(
  check: (folders: SmokeFolders) => Promise<number>,
  options: SmokeOptions = {},
): Promise<number> {
  const report = options.report ?? ((text) => process.stderr.write(text));
  const signals = options.signals ?? process;
  const root = options.root ?? tmpdir();
  let interrupted: NodeJS.Signals | undefined;
  let child: ChildProcess | undefined;
  let running = false;
  const changed = new Set<() => void>();
  const notify = () => {
    for (const listener of changed) listener();
  };
  const onSignal = (signal: NodeJS.Signals) => {
    interrupted ??= signal;
    if (running) child?.kill("SIGTERM");
    notify();
  };
  for (const signal of stopSignals) signals.on(signal, onSignal);
  const folders: string[] = [];
  let exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }> | undefined;
  let log = "";
  const fail = (reason: string) => {
    report(`${reason}\nThe server's log:\n${log}`);
    return 1;
  };
  const interruptedCode = () => 128 + (interrupted ? constants.signals[interrupted] : 0);
  try {
    const dataDir = await mkdtemp(join(root, "ws-smoke-"));
    folders.push(dataDir);
    const userData = await mkdtemp(join(root, "whaleshark-smoke-"));
    folders.push(userData);
    const home = await mkdtemp(join(root, "ws-smoke-home-"));
    folders.push(home);
    const project = join(home, smokeProjectName);
    await mkdir(project);
    if (interrupted) return interruptedCode();

    const server = spawn(process.execPath, serverArgs(["run", "--data-dir", dataDir]), {
      // The server's home is the temporary one, never the home of whoever runs the check.
      env: { ...(options.env ?? process.env), HOME: home },
      stdio: ["ignore", "ignore", "pipe"],
    });
    child = server;
    running = true;
    server.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
      log += chunk;
      notify();
    });
    exited = new Promise((resolve) => {
      server.once("exit", (code, signal) => resolve({ code, signal }));
      server.once("error", (error) => {
        log += `${String(error)}\n`;
        resolve({ code: null, signal: null });
      });
    });
    void exited.then(() => {
      running = false;
      notify();
    });

    const listening = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), listenTimeoutMs);
      const look = () => {
        if (/^Listening on /m.test(log) || !running || interrupted) {
          clearTimeout(timer);
          changed.delete(look);
          resolve(running && !interrupted);
        }
      };
      changed.add(look);
      look();
    });
    if (interrupted) return interruptedCode();
    if (!listening) return fail("The server did not start listening");
    const result = await check({ dataDir, userData, home, project });
    if (running) server.kill("SIGTERM");
    const { code, signal } = await exited;
    if (interrupted) return interruptedCode();
    if (code !== 0) {
      return fail(`The server exited with ${code === null ? `signal ${signal}` : `code ${code}`}`);
    }
    return result;
  } finally {
    if (running) {
      child?.kill("SIGKILL");
      await exited;
    }
    for (const folder of folders) await rm(folder, { recursive: true, force: true });
    for (const signal of stopSignals) signals.off(signal, onSignal);
  }
}

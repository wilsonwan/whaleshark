import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { connect, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serverArgs } from "./paths.ts";

/**
 * A fake `systemctl` and `loginctl` that never reach the real service manager. Every test process
 * gets them first on its PATH, so no test can touch the user service, whatever the code under test
 * does.
 */
const refusingProgram = `#!/bin/sh
echo "$(basename "$0") is a test fake and does not reach the service manager" >&2
exit 1
`;

let isolated: { root: string; env: NodeJS.ProcessEnv } | undefined;

/**
 * The environment every process a test starts runs in: a temporary home and configuration folder,
 * no session variables, and fake service manager commands first on the PATH. The default data
 * folder is therefore inside the temporary home.
 */
export function isolatedEnvironment(): NodeJS.ProcessEnv {
  if (!isolated) {
    const root = mkdtempSync(join(tmpdir(), "ws-env-"));
    const bin = join(root, "bin");
    mkdirSync(bin);
    for (const name of ["systemctl", "loginctl"]) {
      writeFileSync(join(bin, name), refusingProgram, { mode: 0o755 });
    }
    mkdirSync(join(root, "home"), { mode: 0o700 });
    isolated = {
      root,
      env: {
        PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
        HOME: join(root, "home"),
        XDG_CONFIG_HOME: join(root, "config"),
      },
    };
    process.once("exit", removeIsolatedEnvironment);
  }
  return { ...isolated.env };
}

/** Removes the temporary folder behind `isolatedEnvironment`. Call it after a file's tests. */
export function removeIsolatedEnvironment(): void {
  if (!isolated) return;
  rmSync(isolated.root, { recursive: true, force: true });
  isolated = undefined;
}

/** A process started on this Node, observed from outside. */
export interface ServerProcess {
  child: ChildProcess;
  /** Everything it has written to stdout so far. */
  stdout(): string;
  /** Everything it has written to stderr so far. */
  stderr(): string;
  /** Resolves with its exit code, or with the signal that ended it. */
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  /** Resolves when stderr matches, and rejects if the process exits first or time runs out. */
  waitForLog(pattern: RegExp, timeoutMs?: number): Promise<void>;
}

const started = new Set<ChildProcess>();

export interface StartOptions {
  cwd?: string;
  /** Variables added to the isolated environment. */
  env?: NodeJS.ProcessEnv;
}

/** Starts a server command in the isolated environment. */
export function startServer(args: readonly string[], options: StartOptions = {}): ServerProcess {
  return startProcess(serverArgs(args), options);
}

/** Starts Node with the given arguments in the isolated environment. */
export function startProcess(
  nodeArgs: readonly string[],
  options: StartOptions = {},
): ServerProcess {
  const child = spawn(process.execPath, nodeArgs, {
    cwd: options.cwd,
    env: { ...isolatedEnvironment(), ...options.env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  started.add(child);
  let stdout = "";
  let stderr = "";
  const listeners = new Set<() => void>();
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
    for (const listener of listeners) listener();
  });
  child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
    stdout += chunk;
  });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once("exit", (code, signal) => {
      started.delete(child);
      resolve({ code, signal });
      for (const listener of listeners) listener();
    });
  });
  return {
    child,
    stdout: () => stdout,
    stderr: () => stderr,
    exited,
    waitForLog(pattern, timeoutMs = 10_000) {
      return new Promise((resolve, reject) => {
        const check = () => {
          if (pattern.test(stderr)) finish();
          else if (child.exitCode !== null || child.signalCode !== null) {
            finish(new Error(`The process exited before logging ${pattern}:\n${stderr}`));
          }
        };
        const finish = (error?: Error) => {
          clearTimeout(timer);
          listeners.delete(check);
          if (error) reject(error);
          else resolve();
        };
        const timer = setTimeout(
          () => finish(new Error(`Timed out waiting for ${pattern}:\n${stderr}`)),
          timeoutMs,
        );
        listeners.add(check);
        check();
      });
    },
  };
}

/** Starts `run` on a data folder and waits until it listens. */
export async function startListening(dataDir: string): Promise<ServerProcess> {
  const server = startServer(["run", "--data-dir", dataDir]);
  await server.waitForLog(/^Listening on /m);
  return server;
}

/** Kills every server a test started and did not see exit. */
export function killStartedServers(): void {
  for (const child of started) child.kill("SIGKILL");
  started.clear();
}

export async function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out after ${ms} ms: ${what}`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** A connected client. Rejects when the connection fails. */
export function connectClient(path: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect(path);
    socket.once("connect", () => {
      socket.off("error", reject);
      resolve(socket);
    });
    socket.once("error", reject);
  });
}

/** A temporary folder with a short path, so socket paths stay within Linux's limit. */
export async function temporaryFolder(): Promise<{ path: string; remove: () => Promise<void> }> {
  const path = await mkdtemp(join(tmpdir(), "ws-"));
  return { path, remove: () => rm(path, { recursive: true, force: true }) };
}

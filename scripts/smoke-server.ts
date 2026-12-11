import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serverArgs } from "../apps/server/src/paths.ts";

/** How long the server has to start listening. */
export const listenTimeoutMs = 30_000;

export interface SmokeServerOptions {
  /** The environment the server runs in. The current one when missing. */
  env?: NodeJS.ProcessEnv;
  /** Where the server's log goes when the check fails. */
  report?: (text: string) => void;
}

/**
  Runs a check against a server from this checkout. It makes a temporary data folder, starts
  `run --data-dir <folder>` on this Node, waits until the server logs that it listens, and runs
  the check with the folder. Then it stops the server with SIGTERM and removes the folder,
  whether the check passed or failed. Resolves with the check's exit code, or 1 when the server
  did not start, or exited with a code other than 0, in which case it reports the server's log.
  This is the only place outside the server's own tests that starts a server: no client does.
*/
export async function withSmokeServer(
  check: (dataDir: string) => Promise<number>,
  options: SmokeServerOptions = {},
): Promise<number> {
  const report = options.report ?? ((text) => process.stderr.write(text));
  const dataDir = await mkdtemp(join(tmpdir(), "ws-smoke-"));
  const child = spawn(process.execPath, serverArgs(["run", "--data-dir", dataDir]), {
    env: options.env ?? process.env,
    stdio: ["ignore", "ignore", "pipe"],
  });
  let log = "";
  const changed = new Set<() => void>();
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    log += chunk;
    for (const listener of changed) listener();
  });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
    child.once("error", (error) => {
      log += `${String(error)}\n`;
      resolve({ code: null, signal: null });
    });
  });
  let running = true;
  void exited.then(() => {
    running = false;
    for (const listener of changed) listener();
  });
  const fail = (reason: string) => {
    report(`${reason}\nThe server's log:\n${log}`);
    return 1;
  };
  try {
    const listening = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), listenTimeoutMs);
      const look = () => {
        if (/^Listening on /m.test(log) || !running) {
          clearTimeout(timer);
          changed.delete(look);
          resolve(running);
        }
      };
      changed.add(look);
      look();
    });
    if (!listening) return fail("The server did not start listening");
    const result = await check(dataDir);
    if (running) child.kill("SIGTERM");
    const { code, signal } = await exited;
    if (code !== 0) {
      return fail(`The server exited with ${code === null ? `signal ${signal}` : `code ${code}`}`);
    }
    return result;
  } finally {
    if (running) {
      child.kill("SIGKILL");
      await exited;
    }
    await rm(dataDir, { recursive: true, force: true });
  }
}

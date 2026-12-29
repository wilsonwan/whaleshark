import { mkdtempSync, rmSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { endProcessesWith, processesWith } from "../apps/server/src/test-processes.ts";
import { killStartedServers } from "../apps/server/src/test-support.ts";

const graceMs = 3000;
const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/** Sends a signal to a process, or with a negative number to its group, unless it ended already. */
export function signalTo(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
  }
}

/** Asks the processes that know the folder to end, and kills those that do not. */
async function endAllIn(root: string): Promise<void> {
  if (process.platform !== "linux") return killStartedServers();
  for (const pid of processesWith(root)) signalTo(pid, "SIGTERM");
  const end = performance.now() + graceMs;
  while (processesWith(root).length > 0 && performance.now() < end) await sleep(20);
  await endProcessesWith(root);
}

/**
 * Runs work whose temporary folders all go into one, which is the temporary folder meanwhile. When
 * the work ends, fails or is stopped by a signal, every process that knows this folder is ended and
 * the folder removed. A signal then ends this process, with 128 plus its number.
 */
export async function withCleanEnd<T>(work: () => Promise<T>): Promise<T> {
  const before = process.env.TMPDIR;
  const root = mkdtempSync(join(tmpdir(), "ws-"));
  process.env.TMPDIR = root;
  const remove = async () => {
    await endAllIn(root);
    rmSync(root, { recursive: true, force: true });
  };
  let stopped: Promise<never> | undefined;
  const onSignal = (signal: NodeJS.Signals) => {
    stopped ??= remove().then(() => process.exit(128 + constants.signals[signal]));
  };
  for (const signal of signals) process.on(signal, onSignal);
  try {
    return await work();
  } finally {
    await stopped;
    await remove();
    await stopped;
    for (const signal of signals) process.off(signal, onSignal);
    if (before === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = before;
  }
}

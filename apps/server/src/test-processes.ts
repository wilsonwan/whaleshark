import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";

/** A listener prints its chosen port on startup. Report an early exit instead of waiting for data forever. */
export function listeningPort(child: ChildProcessWithoutNullStreams) {
  return new Promise<number>((resolve, reject) => {
    let reason = "";
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      reason += chunk;
    });
    child.stdout.once("data", (port: Buffer) => resolve(Number(port)));
    child.once("error", reject);
    child.once("close", (code, signal) =>
      reject(new Error(`Listener exited (${signal ?? code}) before reporting its port. ${reason}`)),
    );
  });
}

/**
 * The pids of the processes whose environment or command line holds `marker`, such as a test's
 * temporary folder.
 */
export function processesWith(marker: string): number[] {
  const pids: number[] = [];
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry) || Number(entry) === process.pid) continue;
    try {
      const environ = readFileSync(`/proc/${entry}/environ`, "latin1");
      const command = readFileSync(`/proc/${entry}/cmdline`, "latin1");
      if (environ.includes(marker) || command.includes(marker)) pids.push(Number(entry));
    } catch {
      continue;
    }
  }
  return pids;
}

const quietChecks = 2;
const checkEveryMs = 10;
const endTimeoutMs = 10_000;

/**
 * Kills the processes that `processesWith` finds and resolves once they are gone, those included
 * that the code under test starts in answer to the end of another. Rejects after 10 seconds.
 */
export async function endProcessesWith(marker: string): Promise<void> {
  const start = Date.now();
  let quiet = 0;
  while (quiet < quietChecks) {
    const pids = processesWith(marker);
    quiet = pids.length === 0 ? quiet + 1 : 0;
    for (const pid of pids) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        continue;
      }
    }
    if (pids.length > 0 && Date.now() - start > endTimeoutMs)
      throw new Error(`Still running after ${endTimeoutMs} ms: ${pids.join(", ")}`);
    await new Promise((resolve) => setTimeout(resolve, checkEveryMs));
  }
}

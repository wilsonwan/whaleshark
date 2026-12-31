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

interface OwnedProcess {
  pid: number | undefined;
  values: readonly (string | undefined)[];
  stop(): void;
  closed: Promise<unknown>;
}

const owned = new Set<OwnedProcess>();

export function trackProcess(child: OwnedProcess) {
  owned.add(child);
  void child.closed.then(() => owned.delete(child));
}

function matching(marker: string) {
  return [...owned].filter((child) => child.values.some((value) => value?.includes(marker)));
}

/**
 * The pids of the processes whose environment or command line holds `marker`, such as a test's
 * temporary folder.
 */
export function processesWith(marker: string, platform = process.platform): number[] {
  if (platform !== "linux")
    return matching(marker).flatMap(({ pid }) => (pid === undefined ? [] : [pid]));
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
export async function endProcessesWith(marker: string, platform = process.platform): Promise<void> {
  const start = Date.now();
  let quiet = 0;
  while (quiet < quietChecks) {
    const children = matching(marker);
    for (const child of children) child.stop();
    const pids = processesWith(marker, platform);
    quiet = pids.length === 0 && children.length === 0 ? quiet + 1 : 0;
    if (platform === "linux") {
      for (const pid of pids) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          continue;
        }
      }
    }
    if (!quiet && Date.now() - start > endTimeoutMs)
      throw new Error(`Still running after ${endTimeoutMs} ms: ${pids.join(", ")}`);
    await new Promise((resolve) => setTimeout(resolve, checkEveryMs));
  }
}

import { readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { basename, join } from "node:path";

/** Chromium holds this file with a POSIX lock while an app has the web storage of a profile open. */
const storageLock = join("Local Storage", "leveldb", "LOCK");
const waitMs = 10_000;
const endMs = 2000;
const lookMs = 10;

/** A process. The start time tells it from a later one that got the same number. */
export interface RunningApp {
  pid: number;
  started: string;
}

function statOf(pid: number) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return { state: fields[0]!, parent: Number(fields[1]), started: fields[19]! };
  } catch {
    return undefined;
  }
}

/** The nearest process above this one that runs the same program. */
export function appThatStartedThis(
  program = basename(process.execPath),
  parent = process.ppid,
): RunningApp | undefined {
  for (let pid = parent; pid > 1;) {
    const stat = statOf(pid);
    if (!stat) return undefined;
    try {
      if (basename(readlinkSync(`/proc/${pid}/exe`)) === program)
        return { pid, started: stat.started };
    } catch {
      return undefined;
    }
    pid = stat.parent;
  }
  return undefined;
}

function hasEnded({ pid, started }: RunningApp) {
  const stat = statOf(pid);
  return stat?.started !== started || stat.state === "Z" || stat.state === "X";
}

function hasOpen(pid: number, path: string) {
  try {
    const folder = `/proc/${pid}/fd`;
    return readdirSync(folder).some((file) => {
      try {
        return readlinkSync(join(folder, file)) === path;
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

/** The process that has the web storage of this profile open. */
export function storageHolder(profile: string): number | undefined {
  try {
    const path = realpathSync(join(profile, storageLock));
    const inode = String(statSync(path, { bigint: true }).ino);
    return readFileSync("/proc/locks", "utf8")
      .split("\n")
      .map((line) => line.trim().split(/\s+/))
      .filter(([, kind, , , , file]) => kind === "POSIX" && file?.split(":")[2] === inode)
      .map(([, , , , pid]) => Number(pid))
      .find((pid) => hasOpen(pid, path));
  } catch {
    return undefined;
  }
}

function waitUntil(done: () => boolean, limit: number) {
  const still = new Int32Array(new SharedArrayBuffer(4));
  const end = performance.now() + limit;
  while (!done()) {
    if (performance.now() > end) return false;
    Atomics.wait(still, 0, 0, lookMs);
  }
  return true;
}

/**
 * Waits until the app `before` has ended and nothing has the web storage of `profile` open, since
 * Chromium gives an app that cannot open it an empty one in memory. After the limit it ends
 * `before`, if that is what still has it open. Returns the process that keeps it open even then.
 */
export function waitForStorage(
  profile: string,
  before?: RunningApp,
  limit = waitMs,
): number | undefined {
  const isFree = () => storageHolder(profile) === undefined;
  if (waitUntil(() => (!before || hasEnded(before)) && isFree(), limit)) return undefined;
  if (before && !hasEnded(before) && storageHolder(profile) === before.pid) {
    process.kill(before.pid, "SIGKILL");
    waitUntil(isFree, endMs);
  }
  return storageHolder(profile);
}

export function storageHeldMessage(pid: number) {
  return `Another Whaleshark is still closing and has your drafts and settings open. If this one opened now, it would not keep what you write. End process ${pid} or restart the computer, then open Whaleshark again.`;
}

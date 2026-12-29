import { readdir, readFile } from "node:fs/promises";
import { isSystemError } from "../exit.ts";
import { phoneVariable } from "../attach.ts";

interface Process {
  name: string;
  parent: number;
  uid: number;
}

/** OpenSSH 9.8 split the process of a connection from `sshd` into a program of its own. */
const sshNames = new Set(["sshd", "sshd-session"]);
const scanBatch = 32;

function readProcessFile(path: string, encoding: BufferEncoding) {
  return readFile(path, encoding).catch((error: unknown) => {
    if (isSystemError(error) && ["ENOENT", "ESRCH", "EACCES", "EPERM"].includes(error.code))
      return "";
    throw error;
  });
}

async function readProcess(pid: number): Promise<Process | undefined> {
  const text = await readProcessFile(`/proc/${pid}/status`, "utf8");
  const field = (name: string) => new RegExp(`^${name}:\\t(\\S+)`, "m").exec(text)?.[1];
  const [name, parent, uid] = [field("Name"), field("PPid"), field("Uid")];
  if (!name || !parent || !uid) return undefined;
  return { name, parent: Number(parent), uid: Number(uid) };
}

async function phoneSession(pid: number, ids: ReadonlySet<string>, uid: number) {
  const mark = `\0${phoneVariable}=`;
  const variables = "\0" + (await readProcessFile(`/proc/${pid}/environ`, "latin1"));
  const marker = variables.indexOf(mark);
  if (marker < 0) return;
  const start = marker + mark.length;
  if (!ids.has(variables.slice(start, variables.indexOf("\0", start)))) return;
  for (let at = (await readProcess(pid))?.parent; at !== undefined && at > 1;) {
    const found = await readProcess(at);
    if (found && sshNames.has(found.name)) return found.uid === uid ? at : undefined;
    at = found?.parent;
  }
  return undefined;
}

/**
 * Ends the SSH connections of `uid` over which a removed device has a program running. A connection
 * that runs nothing at the moment cannot be told apart from another key's, and stays.
 * The attach process must still exist to identify its parent, so close its socket after the lookup.
 */
export async function endSshSessions(
  ids: ReadonlySet<string>,
  uid: number,
  close: () => Promise<void>,
): Promise<void> {
  const above = new Set<number>();
  let failed: unknown;
  try {
    const pids = (await readdir("/proc")).filter((name) => /^\d+$/.test(name));
    for (let i = 0; i < pids.length; i += scanBatch) {
      const batch = pids.slice(i, i + scanBatch);
      const sessions = await Promise.allSettled(
        batch.map((pid) => phoneSession(Number(pid), ids, uid)),
      );
      for (const session of sessions) {
        if (session.status === "rejected") failed = session.reason;
        else if (session.value !== undefined) above.add(session.value);
      }
    }
  } finally {
    await close();
  }
  for (const pid of above) {
    try {
      process.kill(pid, "SIGTERM");
    } catch (error) {
      if (!isSystemError(error) || error.code !== "ESRCH") failed = error;
    }
  }
  if (failed) throw failed;
}

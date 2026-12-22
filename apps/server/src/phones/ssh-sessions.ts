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

async function readProcess(pid: number): Promise<Process | undefined> {
  const text = await readFile(`/proc/${pid}/status`, "utf8").catch(() => "");
  const field = (name: string) => new RegExp(`^${name}:\\t(\\S+)`, "m").exec(text)?.[1];
  const [name, parent, uid] = [field("Name"), field("PPid"), field("Uid")];
  if (!name || !parent || !uid) return undefined;
  return { name, parent: Number(parent), uid: Number(uid) };
}

async function phonePrograms(id: string): Promise<number[]> {
  const mark = `\0${phoneVariable}=${id}\0`;
  const pids = (await readdir("/proc").catch(() => [])).filter((name) => /^\d+$/.test(name));
  const found = await Promise.all(
    pids.map(async (pid) => {
      const variables = await readFile(`/proc/${pid}/environ`, "latin1").catch(() => "");
      return `\0${variables}`.includes(mark) ? [Number(pid)] : [];
    }),
  );
  return found.flat();
}

async function sshAbove(pid: number, uid: number): Promise<number | undefined> {
  for (let at = (await readProcess(pid))?.parent; at !== undefined && at > 1;) {
    const found = await readProcess(at);
    if (found && sshNames.has(found.name)) return found.uid === uid ? at : undefined;
    at = found?.parent;
  }
  return undefined;
}

/**
 * Ends the SSH connections of `uid` over which the phone `id` has a program running. A connection
 * that runs nothing at the moment cannot be told apart from another key's, and stays.
 */
export async function endSshSessions(id: string, uid: number): Promise<void> {
  const above = await Promise.all((await phonePrograms(id)).map((pid) => sshAbove(pid, uid)));
  for (const pid of new Set(above)) {
    if (pid === undefined) continue;
    try {
      process.kill(pid, "SIGTERM");
    } catch (error) {
      if (!isSystemError(error) || error.code !== "ESRCH") throw error;
    }
  }
}

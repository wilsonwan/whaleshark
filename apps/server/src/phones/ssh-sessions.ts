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

async function phonePrograms(ids: ReadonlySet<string>): Promise<number[]> {
  const mark = `\0${phoneVariable}=`;
  const pids = (await readdir("/proc")).filter((name) => /^\d+$/.test(name));
  const found = await Promise.all(
    pids.map(async (pid) => {
      const variables = "\0" + (await readFile(`/proc/${pid}/environ`, "latin1").catch(() => ""));
      const at = variables.indexOf(mark);
      if (at < 0) return [];
      const start = at + mark.length;
      return ids.has(variables.slice(start, variables.indexOf("\0", start))) ? [Number(pid)] : [];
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
 * Ends the SSH connections of `uid` over which a removed device has a program running. A connection
 * that runs nothing at the moment cannot be told apart from another key's, and stays.
 * The attach process must still exist to identify its parent, so close its socket after the lookup.
 */
export async function endSshSessions(
  ids: ReadonlySet<string>,
  uid: number,
  close: () => Promise<void>,
): Promise<void> {
  let above: (number | undefined)[];
  try {
    above = await Promise.all((await phonePrograms(ids)).map((pid) => sshAbove(pid, uid)));
  } finally {
    await close();
  }
  let failed: unknown;
  for (const pid of new Set(above)) {
    if (pid === undefined) continue;
    try {
      process.kill(pid, "SIGTERM");
    } catch (error) {
      if (!isSystemError(error) || error.code !== "ESRCH") failed = error;
    }
  }
  if (failed) throw failed;
}

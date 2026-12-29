import { readdir, readFile, readlink } from "node:fs/promises";
import { basename } from "node:path";
import { programName, shellName } from "../port-command.ts";

export async function replacedShell(dir: string, original?: string) {
  if (!original) return false;
  const path = await readlink(`${dir}/exe`).catch(() => undefined);
  const current = path?.replace(/ \(deleted\)$/, "");
  return !!current && current !== original && !shellName.test(basename(current));
}

/** The foreground process group of an interactive shell, excluding its own prompt. */
export async function foregroundProgram(shell: number, proc = "/proc", executable?: string) {
  const stat = async (pid: string) => {
    const text = await readFile(`${proc}/${pid}/stat`, "utf8").catch(() => "");
    return text.slice(text.lastIndexOf(")") + 2).split(" ");
  };
  const name = async (pid: string) =>
    programName(await readFile(`${proc}/${pid}/cmdline`, "utf8").catch(() => ""));
  const root = String(shell);
  const [, , group, session, , front] = await stat(root);
  if (!front || !/^\d+$/.test(front) || Number(front) <= 1 || !session) return;
  if (front === group)
    return (await replacedShell(`${proc}/${root}`, executable)) ? name(root) : undefined;

  const member = async (pid: string) => {
    const [state, , memberGroup, memberSession] = await stat(pid);
    if (state !== "Z" && memberGroup === front && memberSession === session) return name(pid);
  };
  const leader = await member(front);
  if (leader) return leader;
  const children = await readFile(`${proc}/${root}/task/${root}/children`, "utf8").catch(() => "");
  for (const pid of children.split(/\s+/)) {
    if (!pid || pid === front) continue;
    const child = await member(pid);
    if (child) return child;
  }
  const pids = (await readdir(proc).catch(() => [])).filter((pid) => /^\d+$/.test(pid));
  for (let i = 0; i < pids.length; i += 32) {
    const found = (await Promise.all(pids.slice(i, i + 32).map(member))).find(Boolean);
    if (found) return found;
  }
}

/**
 * Whether a shell that `host` started has a program in front, by what Linux says in `/proc`. A
 * program that a shell left in the background does not count. Undefined where there is no `/proc`.
 */
export async function runsProgram(host: number, proc = "/proc"): Promise<boolean | undefined> {
  const names = await readdir(proc).catch(() => undefined);
  if (!names?.includes(String(host))) return undefined;
  const shells = await Promise.all(
    names
      .filter((name) => /^\d+$/.test(name))
      .map(async (pid) => {
        const text = await readFile(`${proc}/${pid}/stat`, "utf8").catch(() => "");
        // The second field, the program's name in brackets, may itself hold spaces and brackets.
        const fields = text.slice(text.lastIndexOf(")") + 2).split(" ");
        const [, parent, group, , , foreground] = fields;
        return parent === String(host) && Number(foreground) > 0 && foreground !== group;
      }),
  );
  return shells.includes(true);
}

import { readdir, readFile } from "node:fs/promises";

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

import { lstat } from "node:fs/promises";
import type { RunGit } from "./git-run.ts";
import type { SessionClock } from "./timeline.ts";

const readsAtOnce = 6;
const readLimitMs = 5000;
const maxRemotesBytes = 64 * 1024;

/** The address of `origin` in the output of `git remote -v`, or of the only remote there is. */
export function cloneOrigin(output: string): string | undefined {
  const fetched = output
    .split("\n")
    .filter((line) => line.includes("\t"))
    .map((line) => {
      const [name, rest] = line.split("\t") as [string, string];
      const fetch = /^(.*) \(fetch\)(?: \[[^\]]*\])?$/.exec(rest);
      return { name, url: fetch?.[1] };
    })
    .filter(({ url }) => url !== undefined);
  return (
    fetched.find(({ name }) => name === "origin") ?? (fetched.length === 1 ? fetched[0] : undefined)
  )?.url;
}

/**
 * Reads where the repository in each folder comes from: null for a folder without one, also when it
 * is inside a repository. A folder that cannot be read now is left out.
 */
export async function readOrigins<Folder extends { path: string }>(
  folders: Iterable<Folder>,
  { runGit, clock }: { runGit: RunGit; clock: SessionClock },
): Promise<Map<Folder, string | null>> {
  const startedAt = clock.now();
  const waiting = [...folders];
  const found = new Map<Folder, string | null>();
  async function read() {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      const { path } = next;
      const output = await runGit({
        cwd: path,
        args: ["--git-dir=.git", "remote", "-v"],
        startedAt,
        timeLimitMs: readLimitMs,
        maxStdout: maxRemotesBytes,
        overflow: "fail",
      }).catch(() => undefined);
      if (output?.code === 0) found.set(next, cloneOrigin(output.stdout.toString("utf8")) ?? null);
      else if (output && (await isFolder(path))) found.set(next, null);
    }
  }
  await Promise.all(Array.from({ length: readsAtOnce }, read));
  return found;
}

const isFolder = (path: string) =>
  lstat(path).then(
    (stats) => stats.isDirectory(),
    () => false,
  );

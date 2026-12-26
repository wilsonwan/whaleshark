import { lstat } from "node:fs/promises";
import type { RunGit } from "./git-run.ts";
import type { SessionClock } from "./timeline.ts";

const readsAtOnce = 6;
const readLimitMs = 5000;
const maxRemotesBytes = 64 * 1024;

interface Reading {
  runGit: RunGit;
  clock: SessionClock;
}

export function fetchRemotes(output: string) {
  return output
    .split("\n")
    .filter((line) => line.includes("\t"))
    .flatMap((line) => {
      const [name, rest] = line.split("\t") as [string, string];
      const url = /^(.*) \(fetch\)(?: \[[^\]]*\])?$/.exec(rest)?.[1];
      return url === undefined ? [] : [{ name, url }];
    });
}

/** `origin` in the output of `git remote -v`, or the only remote there is. */
function cloneRemote(output: string): { name: string; url: string } | undefined {
  const fetched = fetchRemotes(output);
  return (
    fetched.find(({ name }) => name === "origin") ?? (fetched.length === 1 ? fetched[0] : undefined)
  );
}

const readRemotes = (path: string, startedAt: number, runGit: RunGit) =>
  runGit({
    cwd: path,
    args: ["--git-dir=.git", "remote", "-v"],
    startedAt,
    timeLimitMs: readLimitMs,
    maxStdout: maxRemotesBytes,
    overflow: "fail",
  }).catch(() => undefined);

/** The name of the remote whose address `readOrigins` gives. Undefined also when it cannot be read. */
export async function readRemoteName(
  { path }: { path: string },
  { runGit, clock }: Reading,
): Promise<string | undefined> {
  const output = await readRemotes(path, clock.now(), runGit);
  return output?.code === 0 ? cloneRemote(output.stdout.toString("utf8"))?.name : undefined;
}

/**
 * Reads where the repository in each folder comes from: null for a folder without one, also when it
 * is inside a repository. A folder that cannot be read now is left out.
 */
export async function readOrigins<Folder extends { path: string }>(
  folders: Iterable<Folder>,
  { runGit, clock }: Reading,
): Promise<Map<Folder, string | null>> {
  const startedAt = clock.now();
  const waiting = [...folders];
  const found = new Map<Folder, string | null>();
  async function read() {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      const { path } = next;
      const output = await readRemotes(path, startedAt, runGit);
      if (output?.code === 0)
        found.set(next, cloneRemote(output.stdout.toString("utf8"))?.url ?? null);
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

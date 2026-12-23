import type { ProjectRepository } from "@whaleshark/protocol";
import type { ForgeRepository } from "./forge.ts";
import type { RunGit } from "./git-run.ts";
import type { Projects } from "./projects.ts";
import type { SessionClock } from "./timeline.ts";

const readsAtOnce = 6;
const readLimitMs = 5000;
const maxRemotesBytes = 64 * 1024;

interface Options {
  projects: Pick<Projects, "list">;
  repositoryOf: (remote: string) => ForgeRepository | null;
  runGit: RunGit;
  clock: SessionClock;
}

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
 * Finds which projects are clones of a repository on GitHub, by the remotes in their folders. A
 * folder inside a repository is not one.
 */
export async function projectRepositories({ projects, repositoryOf, runGit, clock }: Options) {
  const startedAt = clock.now();
  const waiting = projects.list();
  const found: ProjectRepository[] = [];
  async function read() {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      const output = await runGit({
        cwd: next.path,
        args: ["--git-dir=.git", "remote", "-v"],
        startedAt,
        timeLimitMs: readLimitMs,
        maxStdout: maxRemotesBytes,
        overflow: "fail",
      }).catch(() => undefined);
      if (output?.code !== 0) continue;
      const origin = cloneOrigin(output.stdout.toString("utf8"));
      const repository = origin === undefined ? null : repositoryOf(origin);
      if (repository)
        found.push({ project: next.id, owner: repository.owner, name: repository.name });
    }
  }
  await Promise.all(Array.from({ length: readsAtOnce }, read));
  return { projects: found };
}

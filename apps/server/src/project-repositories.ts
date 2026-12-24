import type { ProjectRepository } from "@whaleshark/protocol";
import type { ForgeRepository } from "./forge.ts";
import type { RunGit } from "./git-run.ts";
import { readOrigins } from "./project-origins.ts";
import type { Projects } from "./projects.ts";
import type { SessionClock } from "./timeline.ts";

interface Options {
  projects: Pick<Projects, "list">;
  repositoryOf: (remote: string) => ForgeRepository | null;
  runGit: RunGit;
  clock: SessionClock;
}

/** Finds which projects are clones of a repository on GitHub, by the remotes in their folders. */
export async function projectRepositories({ projects, repositoryOf, runGit, clock }: Options) {
  const origins = await readOrigins(projects.list(), { runGit, clock });
  const found: ProjectRepository[] = [];
  for (const [project, origin] of origins) {
    const repository = origin === null ? null : repositoryOf(origin);
    if (repository)
      found.push({ project: project.id, owner: repository.owner, name: repository.name });
  }
  return { projects: found };
}

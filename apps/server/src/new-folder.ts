import { rm } from "node:fs/promises";
import { join } from "node:path";
import { type ParsedParams } from "@whaleshark/protocol";
import { osReason } from "./exit.ts";
import { expandHome, type Folders } from "./folders.ts";
import type { RunGit } from "./git-run.ts";
import type { Projects, StoredProject } from "./projects.ts";
import type { SessionClock } from "./timeline.ts";

export const initGit = {
  args: ["init", "--quiet"],
  timeLimitMs: 5000,
  maxStdout: 0,
  overflow: "drop" as const,
};

interface NewFolderOptions {
  home: string;
  folders: Pick<Folders, "make">;
  /** The folder for new projects, which may start with `~/`. */
  projectsFolder: () => string;
  projects: Pick<Projects, "add" | "checkAdd" | "isInsideUntrusted">;
  runGit: RunGit;
  clock: SessionClock;
  log: (line: string) => void;
}

/**
 * Makes a folder and adds it as a trusted project, or with the default trust inside a project that
 * is not trusted. It stays without Git when Git is missing or fails.
 */
export async function createProject(
  { name, parent }: ParsedParams<"projects.create">,
  { home, folders, projectsFolder, projects, runGit, clock, log }: NewFolderOptions,
): Promise<StoredProject> {
  projects.checkAdd(join(expandHome(parent ?? projectsFolder(), home), name));
  const folder = await folders.make(name, parent);
  const failure = await runGit({
    cwd: folder,
    ...initGit,
    startedAt: clock.now(),
  }).then(
    ({ code }) => (code === 0 ? undefined : `exit ${code}`),
    (error: unknown) => osReason(error),
  );
  if (failure !== undefined) {
    log(`Git could not start a repository in a new project: ${failure}`);
    await rm(join(folder, ".git"), { recursive: true, force: true });
  }
  return projects.add(folder, projects.isInsideUntrusted(folder) ? undefined : "trusted");
}

import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { errorCode, type NoCommit, type ParsedParams } from "@whaleshark/protocol";
import { osReason } from "./exit.ts";
import { expandHome, type Folders } from "./folders.ts";
import { gitMessage, type GitOutput, type RunGit } from "./git-run.ts";
import { hiddenFolders } from "./git-target.ts";
import { MethodError } from "./method-error.ts";
import type { Projects, StoredProject } from "./projects.ts";
import { readmeHeading } from "./readme-heading.ts";
import type { SessionClock } from "./timeline.ts";

export const initGit = {
  args: ["init", "--quiet"],
  timeLimitMs: 5000,
  maxStdout: 0,
  overflow: "drop" as const,
};

const readme = "README.md";
const commitTimeLimitMs = 10_000;
const onlyGivenIdentity = ["-c", "user.useConfigOnly=true"];

/** What Git says when a name or an email address is missing or cannot be used. */
const noIdentity =
  /^fatal: (no (name|email) was given|empty ident name|name consists only of|unable to auto-detect)/;

interface NewFolderOptions {
  home: string;
  folders: Pick<Folders, "make">;
  /** The folder for new projects, which may start with `~/`. */
  projectsFolder: () => string;
  projects: Pick<Projects, "add" | "checkRoom" | "isInsideUntrusted">;
  runGit: RunGit;
  clock: SessionClock;
  log: (line: string) => void;
}

/**
 * Makes a folder with a README and a first commit, and adds it as a trusted project, or with the
 * default trust inside a project that is not trusted. Whatever keeps it without a commit is told
 * in `noCommit`.
 */
export async function createProject(
  { name, parent }: ParsedParams<"projects.create">,
  options: NewFolderOptions,
): Promise<{ project: StoredProject; noCommit?: NoCommit }> {
  const { home, folders, projectsFolder, projects } = options;
  projects.checkRoom(join(expandHome(parent ?? projectsFolder(), home), name));
  const folder = await folders.make(name, parent);
  const noCommit = await beginRepository(folder, name, options);
  const trust = projects.isInsideUntrusted(folder) ? undefined : "trusted";
  return { project: projects.add(folder, trust), ...(noCommit && { noCommit }) };
}

type Starting = Pick<NewFolderOptions, "runGit" | "clock" | "log">;

async function beginRepository(
  folder: string,
  name: string,
  options: Starting,
): Promise<NoCommit | undefined> {
  const { log } = options;
  const unwritten = await writeFile(join(folder, readme), readmeHeading(name), { flag: "wx" }).then(
    () => undefined,
    (error: unknown) => osReason(error),
  );
  if (unwritten !== undefined) log(`Could not write the README of a new project: ${unwritten}`);
  const starts = await startGit(folder, options);
  if (unwritten !== undefined)
    return { reason: "failed", message: `${readme} could not be written: ${unwritten}` };
  if (!starts) return { reason: "no-git" };
  return firstCommit(folder, options);
}

/** Whether Git now has an empty repository in the folder. Without one, no `.git` is left there. */
async function startGit(folder: string, { runGit, clock, log }: Starting): Promise<boolean> {
  const failure = await runGit({ cwd: folder, ...initGit, startedAt: clock.now() }).then(
    ({ code }) => (code === 0 ? undefined : `exit ${code}`),
    (error: unknown) => osReason(error),
  );
  if (failure === undefined) return true;
  log(`Git could not start a repository in a new project: ${failure}`);
  await removeGit(folder, log);
  return false;
}

function removeGit(folder: string, log: Starting["log"]): Promise<void> {
  return rm(join(folder, ".git"), { recursive: true, force: true }).catch((error: unknown) =>
    log(`Could not remove .git from a new project: ${osReason(error)}`),
  );
}

async function firstCommit(folder: string, options: Starting): Promise<NoCommit | undefined> {
  const { runGit, clock, log } = options;
  const startedAt = clock.now();
  const git = (...args: string[]) =>
    runGit({
      cwd: folder,
      args: [...onlyGivenIdentity, ...args],
      startedAt,
      timeLimitMs: commitTimeLimitMs,
      maxStdout: 0,
      overflow: "drop",
    }).then((output) => {
      if (output.code === null) throw new MethodError(errorCode.failed, "Git was ended.");
      return output;
    });
  const reasonOf = ({ stderr }: GitOutput) => gitMessage(stderr, [], hiddenFolders(folder));
  const refused = (output: GitOutput): NoCommit => {
    log(`Git made no first commit in a new project: exit ${output.code}`);
    return { reason: "failed", message: reasonOf(output) };
  };
  try {
    for (const identity of ["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"]) {
      const asked = await git("var", identity);
      if (asked.code === 0) continue;
      if (!noIdentity.test(reasonOf(asked))) return refused(asked);
      log("Git has no name or no email address for the first commit in a new project");
      return { reason: "identity" };
    }
    for (const args of [
      ["add", "--force", "--", readme],
      ["commit", "--quiet", "--message", "First commit", "--", readme],
    ]) {
      const output = await git(...args);
      if (output.code !== 0) return refused(output);
    }
    return undefined;
  } catch (error) {
    // Git that is ended by force can leave locks, which would stop the next commit.
    const message = gitMessage(osReason(error));
    log(`Git was ended before the first commit in a new project: ${message}`);
    await removeGit(folder, log);
    return (await startGit(folder, options)) ? { reason: "failed", message } : { reason: "no-git" };
  }
}

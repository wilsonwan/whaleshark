import { access, constants, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { localFolder } from "./host-paths.ts";
import { programs, type Programs } from "./program.ts";
import { errorCode, hostPathKey, type GitTarget } from "@whaleshark/protocol";
import { isSystemError } from "./exit.ts";
import { gitMessage, type GitCommand, type GitOutput } from "./git-run.ts";
import { folderOwner } from "./session-store.ts";
import { MethodError } from "./method-error.ts";
import type { ProjectFolder } from "./private-folders.ts";
import { worktreeMissing, worktreeRemoved } from "./worktree-presence.ts";

export const maxSmallOutputBytes = 1024 * 1024;

/** Runs a Git command of one method call, within that call's time limit. */
export type Run = (command: Omit<GitCommand, "startedAt" | "timeLimitMs">) => Promise<GitOutput>;

export interface Repository {
  /** The top-level folder, as a real path. */
  root: string;
  /** The repository's own Git folder, as `git rev-parse --absolute-git-dir` gives it. */
  gitDir: string;
}

export interface GitTargetsOptions {
  system?: Programs;
  db: DatabaseSync;
  projects: { get(id: string): { path: string; id?: string; withoutFolder?: true } | undefined };
  removal?: (session: string) => Promise<void>;
}

export class GitTargets {
  readonly system: Programs;
  #options: GitTargetsOptions;

  constructor(options: GitTargetsOptions) {
    this.#options = options;
    this.system = options.system ?? programs;
  }

  /**
   * The working folder of a target: a project's folder, or a session's, which is its worktree's
   * session folder when it has one, once no removal of that worktree runs. It fails with `not_found`
   * when the project, the session or the folder does not exist, or when a link replaced a folder of
   * a worktree, with `worktree_missing` or `worktree_removed` for a session whose worktree is, and
   * with `permission_denied` when the server cannot enter the folder. No message names the id, and
   * only `worktree_missing` names the folder.
   */
  async folder(target: GitTarget, system = this.system): Promise<string> {
    return (await this.workingFolder(target, system)).path;
  }

  async workingFolder(target: GitTarget, system = this.system) {
    const { db, projects } = this.#options;
    let projectId = target.project;
    let worktree:
      | { state: string; folder: string; session_folder: string; repository: string }
      | undefined;
    if (projectId === undefined) {
      const owner = folderOwner(db, target.session ?? "");
      await this.#options.removal?.(owner);
      const row = db
        .prepare(
          "SELECT s.project_id, w.state, w.folder, w.session_folder, w.repository FROM sessions s LEFT JOIN worktrees w ON w.id = s.worktree_id WHERE s.id = ?",
        )
        .get(owner) as
        | {
            project_id: string;
            state: string | null;
            folder: string;
            session_folder: string;
            repository: string;
          }
        | undefined;
      if (row === undefined) throw new MethodError(errorCode.notFound, "No session has this id.");
      projectId = row.project_id;
      if (row.state !== null) worktree = { ...row, state: row.state };
    }
    const project = projects.get(projectId);
    if (project === undefined) throw new MethodError(errorCode.notFound, "No folder has this id.");
    if (worktree?.state === "removed") throw worktreeRemoved();
    if (worktree !== undefined && worktree.state !== "ready")
      throw worktreeMissing(worktree.folder);
    localFolder(project.path, system);
    if (worktree) {
      localFolder(worktree.folder, system);
      localFolder(worktree.repository, system);
    }
    const path = localFolder(worktree?.session_folder ?? project.path, system);
    try {
      if (
        worktree !== undefined &&
        hostPathKey(localFolder(await realpath(path), system)) !== hostPathKey(path)
      )
        throw new Error("a link");
      if (!(await stat(path)).isDirectory()) throw new Error("not a folder");
      await access(path, constants.R_OK | constants.X_OK);
    } catch (error) {
      if (error instanceof MethodError) throw error;
      if (isSystemError(error) && (error.code === "EACCES" || error.code === "EPERM")) {
        throw new MethodError(
          errorCode.permissionDenied,
          "The server cannot enter the working folder.",
        );
      }
      throw new MethodError(errorCode.notFound, "The working folder no longer exists.");
    }
    const privateFolder: ProjectFolder | undefined =
      worktree === undefined && project.withoutFolder && project.id === projectId
        ? { id: project.id, path, withoutFolder: project.withoutFolder }
        : undefined;
    return { path, worktree: worktree !== undefined, project: projectId, privateFolder };
  }

  /** The repository a folder is in, or null when the folder is not inside a working tree. */
  async repository(run: Run, folder: string, system = this.system): Promise<Repository | null> {
    const found = await this.discover(run, folder, system);
    return found === "git-directory" ? null : found;
  }

  async discover(
    run: Run,
    folder: string,
    system = this.system,
  ): Promise<Repository | "git-directory" | null> {
    const output = await run({
      cwd: localFolder(folder, system),
      args: ["rev-parse", "--show-toplevel", "--absolute-git-dir"],
      maxStdout: maxSmallOutputBytes,
      overflow: "fail",
    });
    if (output.code !== 0) {
      const outside = outsideWorkingTree(output.stderr);
      if (outside !== undefined) return outside;
      throw new MethodError(
        errorCode.gitFailed,
        gitMessage(output.stderr, [], hiddenFolders(folder)),
      );
    }
    const [top, gitDir] = outputLines(output.stdout, 2);
    if (top) localFolder(top, system);
    if (gitDir) localFolder(gitDir, system);
    if (top === undefined || !isAbsolute(top) || gitDir === undefined || !isAbsolute(gitDir)) {
      throw new MethodError(
        errorCode.gitFailed,
        "Git gave the repository's folder in a form the server cannot read.",
      );
    }
    return { root: localFolder(await realpath(top), system), gitDir };
  }
}

/** What Git says of a folder in no working tree. Undefined when Git failed for another reason. */
export function outsideWorkingTree(stderr: string): "git-directory" | null | undefined {
  if (stderr.includes("must be run in a work tree")) return "git-directory";
  return stderr.includes("not a git repository") ? null : undefined;
}

export interface Hidden {
  files?: readonly string[];
  folders: readonly string[];
}

export function checkExit(output: GitOutput, hidden: Hidden, noIndex = false): void {
  // `git diff --no-index` exits with 1 when the files differ.
  if (output.cut || output.code === 0 || (noIndex && output.code === 1)) return;
  throw new MethodError(
    errorCode.gitFailed,
    gitMessage(output.stderr, hidden.files, hidden.folders),
  );
}

/** The folder, every folder above it but `/`, and the repository's top-level folder. */
export function hiddenFolders(folder: string, root?: string): string[] {
  const folders = root === undefined ? [] : [root];
  for (let path = folder; path !== dirname(path); path = dirname(path)) folders.push(path);
  return folders;
}

const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function decodeLine(bytes: Buffer): string | undefined {
  try {
    return strictUtf8.decode(bytes);
  } catch {
    return undefined;
  }
}

/** The output's lines when it is UTF-8 and has exactly `count` of them, else an empty list. */
export function outputLines(output: Buffer, count: number): string[] {
  const text = decodeLine(output);
  if (text === undefined || !text.endsWith("\n")) return [];
  const lines = text.slice(0, -1).split("\n");
  return lines.length === count ? lines : [];
}

export async function refCommit(
  scene: { run: Run; repository: Repository },
  ref: string,
  lookup: "revision" | "exact" = "revision",
): Promise<string | null> {
  const output = await scene.run({
    cwd: scene.repository.root,
    args:
      lookup === "exact"
        ? ["show-ref", "--verify", "--hash", ref]
        : ["rev-parse", "--verify", "-q", ref],
    maxStdout: maxSmallOutputBytes,
    overflow: "fail",
  });
  if (output.code !== 0) return null;
  const [id] = outputLines(output.stdout, 1);
  if (id === undefined || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(id)) {
    throw new MethodError(
      errorCode.gitFailed,
      "Git gave the commit's id in a form the server cannot read.",
    );
  }
  return id;
}

import { access, constants, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { errorCode, type GitTarget } from "@whaleshark/protocol";
import { isSystemError } from "./exit.ts";
import { gitMessage, type GitCommand, type GitOutput } from "./git-run.ts";
import { MethodError } from "./method-error.ts";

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
  db: DatabaseSync;
  projects: { get(id: string): { path: string } | undefined };
}

export class GitTargets {
  #options: GitTargetsOptions;

  constructor(options: GitTargetsOptions) {
    this.#options = options;
  }

  /**
   * The working folder of a target. It fails with `not_found` when the project, the session or the
   * folder does not exist, and with `permission_denied` when the server cannot enter the folder.
   * No message names the folder or the id.
   */
  async folder(target: GitTarget): Promise<string> {
    const { db, projects } = this.#options;
    let projectId = target.project;
    if (projectId === undefined) {
      const row = db
        .prepare("SELECT project_id FROM sessions WHERE id = ?")
        .get(target.session ?? "") as { project_id: string } | undefined;
      if (row === undefined) throw new MethodError(errorCode.notFound, "No session has this id.");
      projectId = row.project_id;
    }
    const project = projects.get(projectId);
    if (project === undefined) throw new MethodError(errorCode.notFound, "No project has this id.");
    try {
      if (!(await stat(project.path)).isDirectory()) throw new Error("not a folder");
      await access(project.path, constants.R_OK | constants.X_OK);
    } catch (error) {
      if (isSystemError(error) && (error.code === "EACCES" || error.code === "EPERM")) {
        throw new MethodError(
          errorCode.permissionDenied,
          "The server cannot enter the working folder.",
        );
      }
      throw new MethodError(errorCode.notFound, "The working folder no longer exists.");
    }
    return project.path;
  }

  /** The repository a folder is in, or null when the folder is not inside a working tree. */
  async repository(run: Run, folder: string): Promise<Repository | null> {
    const output = await run({
      cwd: folder,
      args: ["rev-parse", "--show-toplevel", "--absolute-git-dir"],
      maxStdout: maxSmallOutputBytes,
      overflow: "fail",
    });
    if (output.code !== 0) {
      if (/not a git repository|must be run in a work tree/.test(output.stderr)) return null;
      throw new MethodError(
        errorCode.gitFailed,
        gitMessage(output.stderr, [], hiddenFolders(folder)),
      );
    }
    const [top, gitDir] = outputLines(output.stdout, 2);
    if (top === undefined || !isAbsolute(top) || gitDir === undefined || !isAbsolute(gitDir)) {
      throw new MethodError(
        errorCode.gitFailed,
        "Git gave the repository's folder in a form the server cannot read.",
      );
    }
    return { root: await realpath(top), gitDir };
  }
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

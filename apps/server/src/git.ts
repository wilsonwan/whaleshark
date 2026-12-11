import { access, constants, lstat, readlink, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  errorCode,
  gitOperations,
  type FileChange,
  type GitTarget,
  type ParsedParams,
  type Result,
} from "@whaleshark/protocol";
import {
  changeKind,
  parsePatch,
  parseSummary,
  type DiffSummary,
  type PatchLines,
} from "./git-diff.ts";
import { gitMessage, type GitCommand, type GitOutput, type RunGit } from "./git-run.ts";
import { parseStatus } from "./git-status.ts";
import { isSystemError } from "./exit.ts";
import { quote } from "./log.ts";
import { MethodError } from "./method-error.ts";
import type { SessionClock } from "./timeline.ts";

/** How long a Git method has, from the arrival of its request. */
export const gitTimeLimitMs = 30_000;
export const maxStatusOutputBytes = 32 * 1024 * 1024;
/** The most bytes of a file's patch read before its lines are `too-large`. */
export const maxPatchBytes = 1024 * 1024;
export const maxUntrackedFileBytes = 50 * 1024 * 1024;

const maxSmallOutputBytes = 1024 * 1024;

const shapeOptions = [
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--no-relative",
  "--find-renames",
];
const prefixOptions = ["--src-prefix=a/", "--dst-prefix=b/"];
const summaryOptions = [...shapeOptions, ...prefixOptions];

// `--unified` and `--submodule` make Git write the patch as well, so the summary commands go without them.
const patchOptions = [...shapeOptions, "--unified=3", ...prefixOptions, "--submodule=short"];

// Git refreshes and rewrites the index in `git diff`, and runs its hooks, whatever `--no-optional-locks` says, unless this is off.
const diffCommand = ["-c", "diff.autoRefreshIndex=false", "diff"];

const operationFiles: readonly [string, (typeof gitOperations)[number]][] = [
  ["rebase-merge", "rebase"],
  ["rebase-apply", "rebase"],
  ["MERGE_HEAD", "merge"],
  ["CHERRY_PICK_HEAD", "cherry-pick"],
  ["REVERT_HEAD", "revert"],
  ["BISECT_LOG", "bisect"],
];

const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export interface GitReaderOptions {
  runGit: RunGit;
  clock: SessionClock;
  db: DatabaseSync;
  projects: { get(id: string): { path: string } | undefined };
  log: (line: string) => void;
}

interface Repository {
  root: string;
}

type GitMethod = "git.status" | "git.diff";

export class GitReader {
  #options: GitReaderOptions;

  constructor(options: GitReaderOptions) {
    this.#options = options;
  }

  status(params: ParsedParams<"git.status">): Promise<Result<"git.status">> {
    return this.#logged("git.status", params.target, async (run) => {
      const folder = await this.#folder(params.target);
      const repository = await this.#repository(run, folder);
      if (repository === null) return { folder, repository: null };
      const output = await run({
        cwd: repository.root,
        args: [
          "status",
          "--porcelain=v2",
          "--branch",
          "-z",
          "--untracked-files=all",
          "--ignore-submodules=dirty",
        ],
        maxStdout: maxStatusOutputBytes,
        overflow: "cut",
      });
      const folders = hiddenFolders(folder, repository.root);
      checkExit(output, { folders });
      const status = parseStatus(output.stdout, output.cut);
      const operation = await this.#operation(run, repository.root, folders);
      return { folder, repository: { root: repository.root, operation, ...status } };
    });
  }

  diff(params: ParsedParams<"git.diff">): Promise<Result<"git.diff">> {
    return this.#logged("git.diff", params.target, async (run) => {
      const folder = await this.#folder(params.target);
      const repository = await this.#repository(run, folder);
      if (repository === null) {
        throw new MethodError(
          errorCode.notARepository,
          "The working folder is not in a Git repository.",
        );
      }
      const hidden: Hidden = {
        files: params.oldPath === undefined ? [params.path] : [params.path, params.oldPath],
        folders: hiddenFolders(folder, repository.root),
      };
      const git: GitRun = (args, maxStdout, overflow) =>
        run({ cwd: repository.root, args, maxStdout, overflow }).then((output) => {
          checkExit(output, hidden, args.includes("--no-index"));
          return output;
        });
      const paths = params.oldPath === undefined ? [params.path] : [params.oldPath, params.path];
      if (params.side === "unstaged" && (await this.#isUntracked(git, params.path))) {
        return this.#untrackedDiff(git, join(repository.root, params.path), params.path);
      }
      const command = params.side === "staged" ? [...diffCommand, "--cached"] : diffCommand;
      const summary = parseSummary(
        (
          await git(
            [...command, ...summaryOptions, "--raw", "--numstat", "-z", "--", ...paths],
            maxSmallOutputBytes,
            "fail",
          )
        ).stdout,
      );
      if (params.side === "staged") await this.#checkStagedFile(git, summary, params);
      const patch = await git([...command, ...patchOptions, "--", ...paths], maxPatchBytes, "cut");
      const change = changeKind(summary.records.map((record) => record.letter));
      return result(
        {
          change,
          path: params.path,
          ...(change === "renamed" && params.oldPath !== undefined
            ? { oldPath: params.oldPath }
            : {}),
        },
        parsePatch(patch.stdout, patch.cut),
        summary.counts,
      );
    });
  }

  async #logged<T>(
    method: GitMethod,
    target: GitTarget,
    work: (run: Run) => Promise<T>,
  ): Promise<T> {
    const { clock, runGit, log } = this.#options;
    const startedAt = clock.now();
    try {
      return await work((command) =>
        runGit({ ...command, startedAt, timeLimitMs: gitTimeLimitMs }),
      );
    } catch (error) {
      const outcome = error instanceof MethodError ? error.code : errorCode.internal;
      const kind = target.project === undefined ? "session" : "project";
      const id = target.project ?? target.session;
      log(
        `${method} on ${kind} ${quote(id ?? "", 200)} failed with ${outcome} after ${clock.now() - startedAt} ms`,
      );
      throw error;
    }
  }

  async #folder(target: GitTarget): Promise<string> {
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

  async #repository(run: Run, folder: string): Promise<Repository | null> {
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
    const [top] = outputLines(output.stdout, 2);
    if (top === undefined || !isAbsolute(top)) {
      throw new MethodError(
        errorCode.gitFailed,
        "Git gave the repository's folder in a form the server cannot read.",
      );
    }
    return { root: await realpath(top) };
  }

  async #operation(
    run: Run,
    root: string,
    folders: readonly string[],
  ): Promise<(typeof gitOperations)[number] | null> {
    const output = await run({
      cwd: root,
      args: ["rev-parse", ...operationFiles.flatMap(([file]) => ["--git-path", file])],
      maxStdout: maxSmallOutputBytes,
      overflow: "fail",
    });
    checkExit(output, { folders });
    const paths = outputLines(output.stdout, operationFiles.length);
    for (const [index, [, operation]] of operationFiles.entries()) {
      const path = paths[index];
      if (path === undefined) break;
      try {
        await lstat(isAbsolute(path) ? path : join(root, path));
        return operation;
      } catch {
        continue;
      }
    }
    return null;
  }

  async #checkStagedFile(
    git: GitRun,
    summary: DiffSummary,
    params: ParsedParams<"git.diff">,
  ): Promise<void> {
    const path = latin1(params.path);
    const [record, ...others] = summary.records;
    if (record !== undefined) {
      const copied = record.letter === "R" || record.letter === "C";
      if (
        others.length === 0 &&
        record.paths.at(-1) === path &&
        (!copied || record.paths[0] === latin1(params.oldPath ?? ""))
      ) {
        return;
      }
      throw new MethodError(errorCode.notFound, "The index holds no such file.");
    }
    const output = await git(
      ["ls-files", "-z", "--cached", "--", params.path],
      maxSmallOutputBytes,
      "fail",
    );
    const listed = Buffer.from(params.path);
    if (!splitRecords(output.stdout).some((entry) => entry.equals(listed))) {
      throw new MethodError(errorCode.notFound, "The index holds no such file.");
    }
  }

  async #isUntracked(git: GitRun, path: string): Promise<boolean> {
    const output = await git(
      ["ls-files", "-z", "-t", "--cached", "--others", "--exclude-standard", "--", path],
      maxSmallOutputBytes,
      "fail",
    );
    const listed = Buffer.from(path);
    let untracked = false;
    let tracked = false;
    for (const record of splitRecords(output.stdout)) {
      if (!record.subarray(2).equals(listed)) continue;
      if (record[0] === 0x3f) untracked = true;
      else tracked = true;
    }
    if (!untracked && !tracked) {
      throw new MethodError(errorCode.notFound, "The working folder holds no such file.");
    }
    return untracked && !tracked;
  }

  async #untrackedDiff(git: GitRun, file: string, path: string): Promise<Result<"git.diff">> {
    const change = { change: "added" as const, path };
    const info = await lstat(file).catch(() => undefined);
    if (info === undefined) {
      throw new MethodError(errorCode.notFound, "The working folder holds no such file.");
    }
    if (info.isSymbolicLink()) {
      const target = await readlink(file, { encoding: "buffer" });
      const text = decodeLine(target);
      return result(
        change,
        text === undefined
          ? { shown: "not-utf8" }
          : {
              shown: true,
              hunks: [{ oldStart: 0, newStart: 1, lines: [{ kind: "added", text }] }],
            },
        { added: 1, removed: 0 },
      );
    }
    if (info.size > maxUntrackedFileBytes) return result(change, { shown: "too-large" }, null);
    const paths = ["--", "/dev/null", path];
    const patch = await git(
      ["diff", "--no-index", ...patchOptions, ...paths],
      maxPatchBytes,
      "cut",
    );
    const summary = parseSummary(
      (
        await git(
          ["diff", "--no-index", ...summaryOptions, "--raw", "--numstat", "-z", ...paths],
          maxSmallOutputBytes,
          "fail",
        )
      ).stdout,
    );
    return result(change, parsePatch(patch.stdout, patch.cut), summary.counts);
  }
}

type Run = (command: Omit<GitCommand, "startedAt" | "timeLimitMs">) => Promise<GitOutput>;
type GitRun = (
  args: readonly string[],
  maxStdout: number,
  overflow: "cut" | "fail",
) => Promise<GitOutput>;

interface Hidden {
  files?: readonly string[];
  folders: readonly string[];
}

function checkExit(output: GitOutput, hidden: Hidden, noIndex = false): void {
  // `git diff --no-index` exits with 1 when the files differ.
  if (output.cut || output.code === 0 || (noIndex && output.code === 1)) return;
  throw new MethodError(
    errorCode.gitFailed,
    gitMessage(output.stderr, hidden.files, hidden.folders),
  );
}

/** The folder, every folder above it but `/`, and the repository's top-level folder. */
function hiddenFolders(folder: string, root?: string): string[] {
  const folders = root === undefined ? [] : [root];
  for (let path = folder; path !== dirname(path); path = dirname(path)) folders.push(path);
  return folders;
}

function latin1(text: string): string {
  return Buffer.from(text).toString("latin1");
}

function splitRecords(output: Buffer): Buffer[] {
  const records: Buffer[] = [];
  let start = 0;
  for (let end = output.indexOf(0, start); end !== -1; end = output.indexOf(0, start)) {
    records.push(output.subarray(start, end));
    start = end + 1;
  }
  return records;
}

function decodeLine(bytes: Buffer): string | undefined {
  try {
    return strictUtf8.decode(bytes);
  } catch {
    return undefined;
  }
}

/** The output's lines when it is UTF-8 and has exactly `count` of them, else an empty list. */
function outputLines(output: Buffer, count: number): string[] {
  const text = decodeLine(output);
  if (text === undefined || !text.endsWith("\n")) return [];
  const lines = text.slice(0, -1).split("\n");
  return lines.length === count ? lines : [];
}

function result(
  change: Pick<FileChange, "change" | "path" | "oldPath">,
  lines: PatchLines,
  counts: { added: number; removed: number } | null | undefined,
): Result<"git.diff"> {
  const shown = counts === null && lines.shown === true ? "binary" : lines.shown;
  const lineCounts =
    shown === "binary" || counts === null ? null : (counts ?? { added: 0, removed: 0 });
  return {
    diff:
      shown === true && lines.shown === true
        ? { ...change, binary: false, hunks: lines.hunks, linesOmitted: 0 }
        : { ...change, binary: true, linesOmitted: 0 },
    shown,
    added: lineCounts?.added ?? null,
    removed: lineCounts?.removed ?? null,
  };
}

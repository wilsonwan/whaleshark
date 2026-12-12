import { lstat, readlink } from "node:fs/promises";
import { join } from "node:path";
import {
  errorCode,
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
import type { GitOutput, RunGit } from "./git-run.ts";
import { readStatus } from "./git-status.ts";
import {
  checkExit,
  decodeLine,
  hiddenFolders,
  maxSmallOutputBytes,
  type GitTargets,
  type Hidden,
  type Run,
} from "./git-target.ts";
import { quote } from "./log.ts";
import { MethodError } from "./method-error.ts";
import type { SessionClock } from "./timeline.ts";

/** How long a Git method has, from the arrival of its request. */
export const gitTimeLimitMs = 30_000;
/** The most bytes of a file's patch read before its lines are `too-large`. */
export const maxPatchBytes = 1024 * 1024;
export const maxUntrackedFileBytes = 50 * 1024 * 1024;

const shapeOptions = [
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--no-relative",
  "--find-renames",
];
const prefixOptions = ["--src-prefix=a/", "--dst-prefix=b/"];
export const summaryOptions = [...shapeOptions, ...prefixOptions];

// `--unified` and `--submodule` make Git write the patch as well, so the summary commands go without them.
export const patchOptions = [...shapeOptions, "--unified=3", ...prefixOptions, "--submodule=short"];

// Git refreshes and rewrites the index in `git diff`, and runs its hooks, whatever `--no-optional-locks` says, unless this is off.
export const diffCommand = ["-c", "diff.autoRefreshIndex=false", "diff"];

export interface GitReaderOptions {
  runGit: RunGit;
  clock: SessionClock;
  targets: GitTargets;
  log: (line: string) => void;
}

type GitMethod = "git.status" | "git.diff";

export class GitReader {
  #options: GitReaderOptions;

  constructor(options: GitReaderOptions) {
    this.#options = options;
  }

  status(params: ParsedParams<"git.status">): Promise<Result<"git.status">> {
    return this.#logged("git.status", params.target, async (run) => {
      const { targets } = this.#options;
      const folder = await targets.folder(params.target);
      const repository = await targets.repository(run, folder);
      if (repository === null) return { folder, repository: null };
      return readStatus(run, folder, repository);
    });
  }

  diff(params: ParsedParams<"git.diff">): Promise<Result<"git.diff">> {
    return this.#logged("git.diff", params.target, async (run) => {
      const { targets } = this.#options;
      const folder = await targets.folder(params.target);
      const repository = await targets.repository(run, folder);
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
    const info = await untrackedFile(file);
    if (info.kind === "link") {
      const { text } = info;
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
    if (info.kind === "too-large") return result(change, { shown: "too-large" }, null);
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

export async function untrackedFile(file: string) {
  const info = await lstat(file).catch(() => undefined);
  if (info === undefined) {
    throw new MethodError(errorCode.notFound, "The working folder holds no such file.");
  }
  if (info.isSymbolicLink()) {
    const target = await readlink(file, { encoding: "buffer" });
    return { kind: "link" as const, text: decodeLine(target) };
  }
  if (info.size > maxUntrackedFileBytes || !info.isFile()) return { kind: "too-large" as const };
  return { kind: "file" as const };
}

type GitRun = (
  args: readonly string[],
  maxStdout: number,
  overflow: "cut" | "fail",
) => Promise<GitOutput>;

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

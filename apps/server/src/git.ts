import { lstat, mkdtemp, readlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  errorCode,
  gitCommitIdSchema,
  isGitPath,
  maxGitBaseFiles,
  maxGitCommits,
  maxGitDetailsBytes,
  type GitComparison,
  maxGitWhitespaceOnly,
  type FileChange,
  type GitTarget,
  type ImageSource,
  type ParsedParams,
  type Result,
} from "@whaleshark/protocol";
import { excludingData } from "./files-call.ts";
import {
  changeKind,
  parseBatch,
  parsePatch,
  parseSummary,
  type DiffSummary,
  type PatchLines,
} from "./git-diff.ts";
import { stamp } from "./git-move-files.ts";
import { baseRemote, currentBranch, remoteHead, remoteNames } from "./git-remote.ts";
import type { GitOutput, RunGit } from "./git-run.ts";
import { readStatus, type KeepStatusPage, type StatusPage } from "./git-status.ts";
import {
  checkExit,
  decodeLine,
  hiddenFolders,
  outputLines,
  refCommit,
  maxSmallOutputBytes,
  type GitTargets,
  type Hidden,
  type Run,
  type Repository,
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

/** A git.diff answer holds only as many of its `more` files as keep its JSON within this many bytes. */
export const maxDiffAnswerBytes = 8 * 1024 * 1024;

const answerBytes = (answer: unknown) => Buffer.byteLength(JSON.stringify(answer));

interface DiffFile {
  path: string;
  oldPath?: string;
}

type Listing = "tracked" | "untracked" | "missing";
type GitDiffAnswer = Omit<Result<"git.diff">, "more">;
type GitDiffMore = NonNullable<Result<"git.diff">["more"]>[number];

export interface GitReaderOptions {
  comparison?: (
    session: string,
    run: Run,
    repository: Repository,
    hidden: Hidden,
  ) => Promise<{ remote: string; branch?: string; alternatives?: string[] } | undefined>;
  runGit: RunGit;
  clock: SessionClock;
  targets: GitTargets;
  log: (line: string) => void;
}

type GitMethod =
  | "images.read"
  | "git.status"
  | "git.diff"
  | "git.baseFiles"
  | "git.commits"
  | "git.whitespaceOnly";

interface Base {
  tip?: string;
  history?: boolean;
  name: string;
  commit: string;
}

const commitDiff = (id: string) => [
  "diff-tree",
  "--root",
  "--diff-merges=first-parent",
  "--no-commit-id",
  "-r",
  id,
];

function firstLinesOfGitRecords() {
  let remaining = 1024;
  return (chunk: Buffer) => {
    let kept = 0;
    for (const byte of chunk) {
      if (byte === 0) {
        remaining = 1024;
        chunk[kept++] = byte;
      } else if (byte === 10 || byte === 13) {
        remaining = 0;
      } else if (remaining > 0) {
        chunk[kept++] = byte;
        remaining--;
      }
    }
    return kept === chunk.length ? chunk : Buffer.from(chunk.subarray(0, kept));
  };
}

const remotesPrefix = "refs/remotes/";

function localReview(run: Run): Run {
  return (command) => run({ ...command, localOnly: true });
}

export class GitReader {
  #options: GitReaderOptions;

  constructor(options: GitReaderOptions) {
    this.#options = options;
  }

  #pages = new Map<
    string,
    {
      folder: string;
      root: string;
      head: string | null;
      indexStamp: string | null;
      after: NonNullable<Result<"git.status">["next"]>;
      page: StatusPage;
      timer: unknown;
    }
  >();
  #reading = new Map<string, object>();

  clearStatus(dir?: string) {
    if (dir === undefined) {
      this.#reading.clear();
      for (const key of this.#pages.keys()) this.clearStatus(key);
      return;
    }
    this.#reading.delete(dir);
    const held = this.#pages.get(dir);
    if (held) this.#options.clock.clearTimeout(held.timer);
    this.#pages.delete(dir);
  }

  status(params: ParsedParams<"git.status">): Promise<Result<"git.status">> {
    return this.#logged("git.status", params.target, async (run) => {
      const { targets } = this.#options;
      const folder = await targets.folder(params.target);
      const repository = await targets.discover(run, folder);
      if (repository === "git-directory")
        return { folder, repository: null, gitDirectory: true as const };
      if (repository === null) return { folder, repository: null };
      const { gitDir, root } = repository;
      const held = this.#pages.get(gitDir);
      this.clearStatus(gitDir);
      const request = {};
      this.#reading.set(gitDir, request);
      const keep: KeepStatusPage = (head, indexStamp, after, page) => {
        if (this.#reading.get(gitDir) !== request) return;
        if (this.#pages.size >= 2) this.clearStatus(this.#pages.keys().next().value!);
        const timer = this.#options.clock.setTimeout(() => this.clearStatus(gitDir), 15_000);
        this.#pages.set(gitDir, { folder, root, head, indexStamp, after, page, timer });
      };
      try {
        if (
          held &&
          held.folder === folder &&
          held.root === root &&
          held.after.group === params.after?.group &&
          held.after.path === params.after.path &&
          held.head === (await refCommit({ run, repository }, "HEAD")) &&
          held.indexStamp === (await stamp(join(gitDir, "index"))) &&
          this.#reading.get(gitDir) === request
        )
          return await held.page(keep);
        return await readStatus(run, folder, repository, undefined, params.after, keep);
      } finally {
        if (this.#reading.get(gitDir) === request) this.#reading.delete(gitDir);
      }
    });
  }

  turnDiff(
    session: string,
    path: string,
    { root, from, to }: { root: string; from: string; to: string },
  ) {
    return this.#logged("git.diff", { session }, async (run) =>
      this.#trackedDiff(
        this.#gitIn(run, root, { files: [path], folders: [root] }),
        { path },
        false,
        [...diffCommand, from, to],
      ),
    );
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
      const files: DiffFile[] = [
        params.oldPath === undefined
          ? { path: params.path }
          : { path: params.path, oldPath: params.oldPath },
        ...(params.more ?? []),
      ];
      const folders = hiddenFolders(folder, repository.root);
      const paths = files.map((file) => file.path);
      const hidden = { files: paths, folders };
      const git = this.#gitIn(run, repository.root, hidden);
      if (params.commit) await this.#checkCommit(run, repository.root, hidden, params.commit);
      const listed =
        params.side === "staged" || params.commit ? undefined : await this.#listed(git, paths);
      const base =
        params.side === "base"
          ? await this.#base(run, repository, hidden, params.target, params.comparison)
          : undefined;
      const tracked = files
        .filter(({ path, oldPath }) => {
          if (oldPath !== undefined) return false;
          const listing = listed?.get(path);
          return listing !== "untracked" && (listing !== "missing" || params.side === "base");
        })
        .map(({ path }) => path);
      const batch =
        base !== null && tracked.length > 1
          ? await trackedBatch(git, trackedCommand(params, base), tracked)
          : undefined;
      const one = (file: DiffFile) => {
        const entry = file.oldPath === undefined ? batch?.get(latin1(file.path)) : undefined;
        if (entry) return trackedResult(file, entry.summary, entry.lines);
        return this.#diffFile(
          run,
          repository.root,
          folders,
          params,
          file,
          listed?.get(file.path),
          base,
        );
      };
      const first = await one(files[0]!);
      if (params.more === undefined) return first;
      const more: GitDiffMore[] = [];
      let bytes = answerBytes(first);
      for (const file of params.more) {
        let answer: GitDiffMore;
        try {
          answer = await one(file);
        } catch (error) {
          if (!(error instanceof MethodError)) throw error;
          answer = { error: { code: error.code, message: error.message } };
        }
        bytes += answerBytes(answer);
        if (bytes > maxDiffAnswerBytes) break;
        more.push(answer);
      }
      return { ...first, more };
    });
  }

  #gitIn(run: Run, root: string, hidden: Hidden): GitRun {
    return (args, maxStdout, overflow) =>
      run({ cwd: root, args, maxStdout, overflow }).then((output) => {
        checkExit(output, hidden, args.includes("--no-index"));
        return output;
      });
  }

  async #diffFile(
    run: Run,
    root: string,
    folders: readonly string[],
    params: ParsedParams<"git.diff">,
    file: DiffFile,
    listing: Listing | undefined,
    base: Base | null | undefined,
  ): Promise<GitDiffAnswer> {
    const hidden: Hidden = {
      files: file.oldPath === undefined ? [file.path] : [file.path, file.oldPath],
      folders,
    };
    const git = this.#gitIn(run, root, hidden);
    if (listing === "missing" && params.side !== "base") {
      throw new MethodError(errorCode.notFound, "The working folder holds no such file.");
    }
    if (listing === "untracked") {
      const spaces = params.ignoreWhitespace ? ["--ignore-all-space"] : [];
      if (base) {
        const { stdout: entries } = await git(
          ["ls-tree", "-z", base.commit, "--", file.path],
          maxSmallOutputBytes,
          "fail",
        );
        if (entries.length && entries.toString("ascii", 7, 11) === "blob") {
          if ((await untrackedFile(join(root, file.path))).kind === "too-large")
            return result({ path: file.path, change: "modified" }, { shown: "too-large" }, null);
          return withBaseIndex(
            params.comparison ? run : localReview(run),
            root,
            hidden,
            entries,
            (indexed) =>
              this.#trackedDiff(this.#gitIn(indexed, root, hidden), file, false, [
                ...diffCommand,
                ...spaces,
              ]),
          );
        }
      }
      return this.#untrackedDiff(git, join(root, file.path), file.path, spaces);
    }
    if (base === null)
      throw new MethodError(errorCode.notFound, "The repository names no default branch.");
    return this.#trackedDiff(git, file, params.side === "staged", trackedCommand(params, base));
  }

  async #trackedDiff(
    git: GitRun,
    file: DiffFile,
    staged: boolean,
    command: readonly string[],
  ): Promise<GitDiffAnswer> {
    const paths = file.oldPath === undefined ? [file.path] : [file.oldPath, file.path];
    const forFile = (args: string[]) => {
      if (!staged && file.oldPath !== undefined) args.push("--diff-filter=R");
      return excludingData(args, undefined, "", ...paths);
    };
    const summary = parseSummary(
      (
        await git(
          forFile([...command, ...summaryOptions, "--raw", "--numstat", "-z"]),
          maxSmallOutputBytes,
          "fail",
        )
      ).stdout,
    );
    if (!staged && file.oldPath !== undefined) {
      const [rename, ...others] = summary.records;
      if (
        others.length ||
        rename?.letter !== "R" ||
        rename.paths[0] !== latin1(file.oldPath) ||
        rename.paths[1] !== latin1(file.path)
      )
        throw new MethodError(errorCode.notFound, "This rename is no longer available.");
    }
    if (staged && summary.records.length > 1) {
      const destination = latin1(file.path);
      const added = summary.records.some(
        (record) =>
          (record.letter === "A" || record.letter === "C") && record.paths.at(-1) === destination,
      );
      if (added)
        return this.#trackedDiff(git, { path: file.path }, staged, [...command, "--diff-filter=A"]);
      const renames = summary.records.filter((record) => record.letter === "R");
      if (renames.length === 1 && renames[0]?.paths.at(-1) === destination)
        return this.#trackedDiff(git, file, staged, [...command, "--diff-filter=R"]);
    }
    if (staged) await this.#checkStagedFile(git, summary, file);
    const patch = await git(
      forFile(["-c", "diff.suppressBlankEmpty=false", ...command, ...patchOptions, "-p"]),
      maxPatchBytes,
      "cut",
    );
    return trackedResult(file, summary, parsePatch(patch.stdout, patch.cut));
  }

  /**
   * One end of a file that differs on the change's side: the bytes Git holds, or the repository's
   * folder when that end is the file on disk. It fails with `not_found` for a file that does not
   * differ.
   */
  changedFile(
    change: Extract<ImageSource, { kind: "change" }>,
    maxBytes: number,
    tooLarge: () => MethodError,
  ): Promise<{ kind: "bytes"; bytes: Buffer } | { kind: "disk"; root: string }> {
    const target = { session: change.session };
    return this.#logged("images.read", target, async (run) => {
      const { targets } = this.#options;
      const folder = await targets.folder(target);
      const repository = await targets.repository(run, folder);
      if (repository === null) {
        throw new MethodError(
          errorCode.notARepository,
          "The working folder is not in a Git repository.",
        );
      }
      const { root } = repository;
      const hidden = { files: [change.path], folders: hiddenFolders(folder, root) };
      if (change.commit) await this.#checkCommit(run, root, hidden, change.commit);
      const base =
        change.side === "base"
          ? await this.#base(run, repository, hidden, target, change.comparison)
          : undefined;
      if (base === null)
        throw new MethodError(errorCode.notFound, "The repository names no default branch.");
      if (!(await this.#differs(this.#gitIn(run, root, hidden), change, base?.commit)))
        throw new MethodError(errorCode.notFound, "This file has no such change.");
      if (change.end === "after" && change.side !== "staged" && !change.commit)
        return { kind: "disk", root };
      const revision = change.commit
        ? change.commit + (change.end === "before" ? "^1" : "")
        : (base?.commit ?? (change.side === "staged" && change.end === "before" ? "HEAD" : ":0"));
      const blob = { cwd: root, overflow: "fail" as const, localOnly: !change.comparison };
      const name = `${revision}:${change.path}`;
      const size = await run({
        ...blob,
        args: ["cat-file", "-s", name],
        maxStdout: maxSmallOutputBytes,
      });
      if (size.code !== 0) {
        throw new MethodError(errorCode.notFound, "This side of the change holds no such file.");
      }
      if (Number(outputLines(size.stdout, 1)[0]) > maxBytes) throw tooLarge();
      const output = await run({ ...blob, args: ["cat-file", "blob", name], maxStdout: maxBytes });
      if (output.code !== 0) {
        throw new MethodError(errorCode.notFound, "This side of the change holds no such file.");
      }
      return { kind: "bytes", bytes: output.stdout };
    });
  }

  async #differs(
    git: GitRun,
    { side, path, commit }: Extract<ImageSource, { kind: "change" }>,
    base: string | undefined,
  ): Promise<boolean> {
    const against = side === "staged" ? ["--cached"] : base === undefined ? [] : [base];
    const { stdout } = await git(
      [
        ...(commit ? commitDiff(commit) : diffCommand),
        ...against,
        "--name-only",
        "--no-renames",
        "--no-ext-diff",
        "-z",
        "--",
        path,
      ],
      maxSmallOutputBytes,
      "fail",
    );
    const wanted = Buffer.from(path);
    if (splitRecords(stdout).some((name) => name.equals(wanted))) return true;
    return (
      !commit && side !== "staged" && (await this.#listed(git, [path])).get(path) === "untracked"
    );
  }

  commits(params: ParsedParams<"git.commits">): Promise<Result<"git.commits">> {
    return this.#logged("git.commits", params.target, async (run) => {
      const { targets } = this.#options;
      const folder = await targets.folder(params.target);
      const repository = await targets.repository(run, folder);
      if (!repository)
        throw new MethodError(
          errorCode.notARepository,
          "The working folder is not in a Git repository.",
        );
      const { root } = repository;
      const hidden = { folders: hiddenFolders(folder, root) };
      const missing = () =>
        new MethodError(errorCode.notFound, "This commit is unavailable in the checkout.");
      const { lookup } = params;
      let id: string | undefined;
      if (lookup) {
        const matches = await run({
          cwd: root,
          args: ["rev-parse", "--disambiguate=" + lookup],
          maxStdout: maxSmallOutputBytes,
          overflow: "fail",
          localOnly: true,
        });
        id = matches.stdout.toString().trim();
        if (
          matches.code !== 0 ||
          !gitCommitIdSchema.safeParse(id).success ||
          !id.startsWith(lookup)
        )
          throw missing();
        await this.#checkCommit(run, root, hidden, id);
      }
      const base = id
        ? null
        : await this.#base(run, repository, hidden, params.target, params.comparison);
      const scope =
        params.comparison && !id
          ? { scope: !base || base.history ? ("history" as const) : ("branch" as const) }
          : {};
      if (!base && !id) return { base: null, commits: [], more: false, ...scope };
      const output = await run({
        cwd: root,
        filterStdout: firstLinesOfGitRecords(),
        args: [
          "log",
          "--no-show-signature",
          "--date-order",
          "--format=%H%x00%ct%x00%B",
          "-z",
          ...(id
            ? ["--max-count=1", id]
            : [
                `--skip=${params.offset}`,
                `--max-count=${maxGitCommits + 1}`,
                base!.history ? "HEAD" : `${base!.tip ?? remotesPrefix + base!.name}..HEAD`,
              ]),
          "--",
        ],
        maxStdout: maxSmallOutputBytes,
        overflow: "fail",
        localOnly: true,
      });
      if (id && output.code !== 0) throw missing();
      checkExit(output, hidden);
      const records = splitRecords(output.stdout);
      const commits: Result<"git.commits">["commits"] = [];
      for (let i = 0; i + 2 < records.length && commits.length < maxGitCommits; i += 3) {
        const id = records[i]!.toString();
        const at = Number(records[i + 1]!.toString()) * 1000;
        const subject = records[i + 2]!.toString();
        commits.push({ id, at, subject });
      }
      if (id && commits[0]?.id !== id) throw missing();
      return {
        ...scope,
        base: !base || base.name === "HEAD" ? null : base.name,
        commits,
        more: !id && records.length > maxGitCommits * 3,
      };
    });
  }

  async #checkCommit(run: Run, root: string, hidden: Hidden, id: string) {
    const result = await run({
      cwd: root,
      args: ["merge-base", "--is-ancestor", id, "HEAD"],
      maxStdout: maxSmallOutputBytes,
      overflow: "fail",
      localOnly: true,
    });
    if (result.code === 1 || result.code === 128)
      throw new MethodError(errorCode.notFound, "This commit is no longer on the branch.");
    checkExit(result, hidden);
  }

  async #details(run: Run, root: string, hidden: Hidden, commit: string) {
    const output = await run({
      cwd: root,
      args: [
        "log",
        "-1",
        "--no-show-signature",
        "--format=format:%at%x00%an <%ae>%x00%B",
        commit,
        "--",
      ],
      maxStdout: maxGitDetailsBytes,
      overflow: "cut",
      localOnly: true,
    });
    checkExit(output, hidden);
    if (output.cut)
      throw new MethodError(
        errorCode.tooLarge,
        "This commit message is too large to display in full.",
      );
    const [seconds, author, message] = output.stdout.toString("utf8").split("\0");
    const authoredAt = Number(seconds) * 1000;
    if (
      !Number.isSafeInteger(authoredAt) ||
      authoredAt < 0 ||
      author === undefined ||
      message === undefined
    )
      throw new MethodError(errorCode.gitFailed, "Git could not read this commit.");
    return { message, author, authoredAt };
  }

  baseFiles(params: ParsedParams<"git.baseFiles">): Promise<Result<"git.baseFiles">> {
    return this.#logged("git.baseFiles", params.target, async (run) => {
      const { targets } = this.#options;
      const folder = await targets.folder(params.target);
      const repository = await targets.repository(run, folder);
      if (repository === null) {
        throw new MethodError(
          errorCode.notARepository,
          "The working folder is not in a Git repository.",
        );
      }
      const hidden: Hidden = { folders: hiddenFolders(folder, repository.root) };
      if (params.commit) await this.#checkCommit(run, repository.root, hidden, params.commit);
      const base = params.commit
        ? { name: params.commit, commit: params.commit }
        : await this.#base(run, repository, hidden, params.target, params.comparison);
      if (base === null) return { base: null, files: [], more: false };
      const details =
        params.details && params.commit
          ? await this.#details(run, repository.root, hidden, params.commit)
          : undefined;
      const renames = !!(params.comparison || params.details);
      const output = await run({
        cwd: repository.root,
        args: [
          ...(params.commit ? commitDiff(params.commit) : diffCommand),
          ...summaryOptions,
          ...(renames ? [] : ["--no-renames"]),
          "--name-status",
          "-z",
          ...(params.commit ? [] : [base.commit]),
          "--",
        ],
        maxStdout: maxSmallOutputBytes,
        overflow: "cut",
      });
      checkExit(output, hidden);
      const records = splitRecords(output.stdout);
      const files: Result<"git.baseFiles">["files"] = [];
      let more = output.cut;
      for (let index = 0; index + 1 < records.length; index += 2) {
        const letter = records[index]!.toString("latin1");
        const renamed = letter.startsWith("R");
        const oldPath = renamed ? decodeLine(records[++index]!) : undefined;
        if (index + 1 >= records.length) break;
        const path = decodeLine(records[index + 1]!);
        if (path === undefined || !isGitPath(path)) continue;
        if (renamed && (!oldPath || !isGitPath(oldPath))) continue;
        if (files.length === maxGitBaseFiles) {
          more = true;
          break;
        }
        files.push({
          path,
          ...(oldPath && { oldPath }),
          change: renamed
            ? "renamed"
            : letter === "A"
              ? "added"
              : letter === "D"
                ? "deleted"
                : "modified",
        });
      }
      if (!more && !params.commit) {
        const untracked = await run({
          cwd: repository.root,
          args: ["ls-files", "-z", "--others", "--exclude-standard"],
          maxStdout: maxSmallOutputBytes,
          overflow: "cut",
        });
        checkExit(untracked, hidden);
        if (untracked.cut) more = true;
        const tracked = new Map(files.map((file) => [file.path, file]));
        for (const record of splitRecords(untracked.stdout)) {
          const path = decodeLine(record);
          if (path === undefined || !isGitPath(path)) continue;
          const file = tracked.get(path);
          if (file?.change === "deleted") file.change = "modified";
          else if (files.length === maxGitBaseFiles) more = true;
          else files.push({ path, change: "added" });
        }
        files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      }
      return { base: base.name, files, more, ...(details && { details }) };
    });
  }

  whitespaceOnly(
    params: ParsedParams<"git.whitespaceOnly">,
  ): Promise<Result<"git.whitespaceOnly">> {
    return this.#logged("git.whitespaceOnly", params.target, async (run) => {
      const { targets } = this.#options;
      const folder = await targets.folder(params.target);
      const repository = await targets.repository(run, folder);
      if (repository === null) {
        throw new MethodError(
          errorCode.notARepository,
          "The working folder is not in a Git repository.",
        );
      }
      const { root } = repository;
      const hidden: Hidden = { folders: hiddenFolders(folder, root) };
      if (params.commit) await this.#checkCommit(run, root, hidden, params.commit);
      const base =
        params.side === "base"
          ? await this.#base(run, repository, hidden, params.target, params.comparison)
          : undefined;
      if (base === null) return { paths: [], more: false };
      const git = this.#gitIn(run, root, hidden);
      const list = (...options: string[]) =>
        git(
          [...trackedCommand(params, base), ...summaryOptions, "--no-renames", ...options, "-z"],
          maxSmallOutputBytes,
          "cut",
        );
      // Some versions of Git leave files out of `--raw` when they are to ignore whitespace.
      const raw = await list("--raw");
      const files = ordinaryEdits(raw.stdout);
      if (![...files.values()].includes(true)) return { paths: [], more: raw.cut };
      const all = await list("--numstat");
      const counts = lineCounts(all.stdout);
      const rest = await list("--numstat", "--ignore-all-space");
      const left = lineCounts(rest.stdout);
      const order = [...files.keys()];
      // Git may leave a file without other changes out, so in a cut list only the files up to the
      // last whole record are known to have none.
      const read = order.indexOf([...left.keys()].at(-1) ?? "") + 1;
      const known = !rest.cut || (read === 0 && raw.cut && left.size > 0) ? order.length : read;
      const paths = order
        .slice(0, known)
        .filter((path) => files.get(path) && counts.get(path) && !(left.get(path) ?? 0))
        .flatMap((path) => decodeLine(Buffer.from(path, "latin1")) ?? [])
        .filter(isGitPath)
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      return {
        paths: paths.slice(0, maxGitWhitespaceOnly),
        more: raw.cut || all.cut || rest.cut || paths.length > maxGitWhitespaceOnly,
      };
    });
  }

  async #base(
    execute: Run,
    repository: Repository,
    hidden: Hidden,
    target: GitTarget,
    choice?: GitComparison,
  ): Promise<Base | null> {
    const { root } = repository;
    const run = choice ? localReview(execute) : execute;
    const branch = choice ? await currentBranch(run, root, hidden) : undefined;
    const head = choice ? await refCommit({ run, repository }, "HEAD") : null;
    if (choice && choice !== "auto") {
      const name = choice.remote === null ? choice.name : choice.remote + "/" + choice.name;
      const ref = (choice.remote === null ? "refs/heads/" : remotesPrefix) + name;
      const tip = await refCommit({ run, repository }, ref, "exact");
      if (!tip)
        throw new MethodError(
          errorCode.invalidBranch,
          `The branch ${name} is no longer available. Choose another base.`,
        );
      if (!head) return null;
      return this.#mergeBase(run, root, hidden, name, tip);
    }
    if (choice && !head) return null;
    const remoteBase = await this.#remoteBase(run, repository, hidden, target, branch);
    if (remoteBase || !choice || !head) return remoteBase;
    for (const name of ["main", "master"]) {
      const tip = await refCommit({ run, repository }, "refs/heads/" + name, "exact");
      if (!tip) continue;
      if (branch === name) return { name, commit: head, history: true };
      return this.#mergeBase(run, root, hidden, name, tip);
    }
    return { name: "HEAD", commit: head, history: true };
  }

  async #mergeBase(
    run: Run,
    root: string,
    hidden: Hidden,
    name: string,
    tip: string,
  ): Promise<Base> {
    const merge = await run({
      cwd: root,
      args: ["merge-base", "HEAD", tip],
      maxStdout: maxSmallOutputBytes,
      overflow: "fail",
      localOnly: true,
    });
    if (merge.code === 1)
      throw new MethodError(
        errorCode.invalidBranch,
        `This branch shares no history with ${name}. Choose another base.`,
      );
    checkExit(merge, hidden);
    const [commit] = outputLines(merge.stdout, 1);
    if (!commit || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit))
      throw new MethodError(errorCode.gitFailed, "Git could not find a common commit.");
    return { name, commit, tip };
  }

  async #remoteBase(
    run: Run,
    repository: Repository,
    hidden: Hidden,
    target: GitTarget,
    branch: string | null | undefined,
  ): Promise<Base | null> {
    const { root } = repository;
    const small = { cwd: root, maxStdout: maxSmallOutputBytes, overflow: "fail" as const };
    const comparison = target.session
      ? await this.#options.comparison?.(target.session, run, repository, hidden)
      : undefined;
    const remotes = await remoteNames(run, root, hidden);
    if (branch !== undefined && !remotes.length && !comparison?.branch) return null;
    const remote =
      comparison?.remote ??
      (remotes.length > 0
        ? await baseRemote({ run, repository }, remotes, await currentBranch(run, root, hidden))
        : "origin");
    if (!remote || (remotes.length > 0 && !remotes.includes(remote))) return null;
    const candidates = new Set(
      comparison?.branch
        ? [remote, ...(comparison.alternatives ?? [])].map(
            (name) => `${remotesPrefix}${name}/${comparison.branch}`,
          )
        : [await remoteHead(run, root, remote), "main", "master"]
            .filter(Boolean)
            .map((branch) => `${remotesPrefix}${remote}/${branch}`),
    );
    for (const ref of candidates) {
      const found = await run({
        ...small,
        args: ["rev-parse", "-q", "--verify", `${ref}^{commit}`],
      });
      if (found.code !== 0) continue;
      const name = ref.slice(remotesPrefix.length);
      const merge = await run({ ...small, args: ["merge-base", "HEAD", ref] });
      if (merge.code === 1)
        throw new MethodError(errorCode.notFound, `This branch shares no history with ${name}.`);
      if (merge.code === 128) return null;
      checkExit(merge, hidden);
      const [commit] = outputLines(merge.stdout, 1);
      if (!commit || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) return null;
      return {
        name,
        commit,
        history: !!branch && !comparison?.branch && name === remote + "/" + branch,
      };
    }
    return null;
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

  async #checkStagedFile(git: GitRun, summary: DiffSummary, params: DiffFile): Promise<void> {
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

  async #listed(git: GitRun, paths: readonly string[]): Promise<Map<string, Listing>> {
    const output = await git(
      ["ls-files", "-z", "-t", "--cached", "--others", "--exclude-standard", "--", ...paths],
      maxSmallOutputBytes,
      "fail",
    );
    const wanted = new Map(paths.map((path) => [Buffer.from(path).toString("latin1"), path]));
    const untracked = new Set<string>();
    const tracked = new Set<string>();
    for (const record of splitRecords(output.stdout)) {
      const path = wanted.get(record.subarray(2).toString("latin1"));
      if (path === undefined) continue;
      if (record[0] === 0x3f) untracked.add(path);
      else tracked.add(path);
    }
    return new Map(
      paths.map((path) => [
        path,
        tracked.has(path) ? "tracked" : untracked.has(path) ? "untracked" : "missing",
      ]),
    );
  }

  async #untrackedDiff(
    git: GitRun,
    file: string,
    path: string,
    spaces: readonly string[],
  ): Promise<Result<"git.diff">> {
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
      ["diff", "--no-index", ...spaces, ...patchOptions, ...paths],
      maxPatchBytes,
      "cut",
    );
    const summary = parseSummary(
      (
        await git(
          [
            "diff",
            "--no-index",
            ...spaces,
            ...summaryOptions,
            "--raw",
            "--numstat",
            "-z",
            ...paths,
          ],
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

function trackedResult(file: DiffFile, summary: DiffSummary, lines: PatchLines) {
  const change = changeKind(summary.records.map((record) => record.letter));
  return result(
    {
      change,
      path: file.path,
      ...(change === "renamed" && file.oldPath !== undefined ? { oldPath: file.oldPath } : {}),
    },
    lines,
    summary.counts,
    summary.mode,
  );
}

function trackedCommand(
  params: Pick<ParsedParams<"git.diff">, "side" | "commit" | "ignoreWhitespace">,
  base: Base | undefined,
) {
  return [
    ...(params.commit ? commitDiff(params.commit) : diffCommand),
    ...(params.side === "staged" ? ["--cached"] : []),
    ...(base ? [base.commit] : []),
    ...(params.ignoreWhitespace ? ["--ignore-all-space"] : []),
  ];
}

async function trackedBatch(git: GitRun, command: readonly string[], paths: string[]) {
  const args = [
    "-c",
    "diff.suppressBlankEmpty=false",
    ...command,
    ...patchOptions,
    "--no-renames",
    "--raw",
    "--numstat",
    "-z",
    "-p",
  ];
  let output: GitOutput;
  try {
    output = await git(excludingData(args, undefined, "", ...paths), maxDiffAnswerBytes, "cut");
  } catch (error) {
    if (error instanceof MethodError) return;
    throw error;
  }
  if (output.cut) return;
  return parseBatch(output.stdout, maxPatchBytes);
}

async function withBaseIndex<T>(
  run: Run,
  root: string,
  hidden: Hidden,
  entries: Buffer,
  work: (indexed: Run) => Promise<T>,
) {
  const temp = await mkdtemp(join(tmpdir(), "whaleshark-base-"));
  try {
    const indexFile = join(temp, "index");
    const indexed: Run = (command) => run({ ...command, indexFile });
    const output = await indexed({
      localOnly: true,
      cwd: root,
      args: [
        "-c",
        "core.hooksPath=" + temp,
        "-c",
        "core.splitIndex=false",
        "update-index",
        "-z",
        "--index-info",
      ],
      input: entries,
      maxStdout: maxSmallOutputBytes,
      overflow: "fail",
    });
    checkExit(output, hidden);
    return await work(indexed);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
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

/** The paths in Git's raw records, in order, and whether each is one edit of an ordinary file. */
function ordinaryEdits(output: Buffer): Map<string, boolean> {
  const files = new Map<string, boolean>();
  const records = splitRecords(output);
  for (let index = 0; index + 1 < records.length; index += 2) {
    const path = records[index + 1]!.toString("latin1");
    const edit = /^:100(?:644|755) (100(?:644|755)) .* M$/.exec(records[index]!.toString("latin1"));
    files.set(path, !files.has(path) && edit !== null && edit[0].startsWith(`:${edit[1]}`));
  }
  return files;
}

/** The changed lines of each path in `--numstat -z`, or null where Git does not count them. */
function lineCounts(output: Buffer): Map<string, number | null> {
  const counts = new Map<string, number | null>();
  for (const record of splitRecords(output)) {
    const [added = "", removed = "", ...path] = record.toString("latin1").split("\t");
    counts.set(path.join("\t"), added === "-" ? null : Number(added) + Number(removed));
  }
  return counts;
}

function result(
  change: Pick<FileChange, "change" | "path" | "oldPath">,
  lines: PatchLines,
  counts: { added: number; removed: number } | null | undefined,
  mode?: DiffSummary["mode"],
): Result<"git.diff"> {
  const shown = counts === null && lines.shown === true ? "binary" : lines.shown;
  const lineCounts =
    shown === "binary" || counts === null ? null : (counts ?? { added: 0, removed: 0 });
  return {
    ...(mode && { mode }),
    diff:
      shown === true && lines.shown === true
        ? { ...change, binary: false, hunks: lines.hunks, linesOmitted: 0 }
        : { ...change, binary: true, linesOmitted: 0 },
    shown,
    added: lineCounts?.added ?? null,
    removed: lineCounts?.removed ?? null,
  };
}

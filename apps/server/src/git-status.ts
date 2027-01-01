import { isSystemError } from "./exit.ts";
import { localFolder } from "./host-paths.ts";
import { programs } from "./program.ts";
import { createHash } from "node:crypto";
import { lstat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import {
  errorCode,
  gitOperations,
  isGitPath,
  maxGitStatusEntries,
  maxGitStatusEntriesBytes,
  maxPathLength,
  type GitRepository,
  type GitStatusEntry,
  gitConflicts,
  type Result,
} from "@whaleshark/protocol";
import {
  checkExit,
  hiddenFolders,
  maxSmallOutputBytes,
  outputLines,
  type Repository,
  type Run,
} from "./git-target.ts";
import { pushRemote } from "./git-remote.ts";
import { stamp } from "./git-move-files.ts";
import { MethodError } from "./method-error.ts";
import { likelySecrets } from "./likely-secrets.ts";

export const maxStatusOutputBytes = 32 * 1024 * 1024;

export const operationFiles: readonly [string, (typeof gitOperations)[number]][] = [
  ["rebase-merge", "rebase"],
  ["rebase-apply", "rebase"],
  ["MERGE_HEAD", "merge"],
  ["CHERRY_PICK_HEAD", "cherry-pick"],
  ["REVERT_HEAD", "revert"],
  ["BISECT_LOG", "bisect"],
];

type Status = Result<"git.status"> & { repository: GitRepository };
type Cursor = NonNullable<Status["next"]>;
export type KeepStatusPage = (
  head: string | null,
  indexStamp: string | null,
  next: Cursor,
  page: StatusPage,
) => void;
export type StatusPage = (keep: KeepStatusPage) => Promise<Status>;

const maxSnapshotEntries = 100_000;

/**
 * `visitPath` is given each path of the status, old paths of renames included, listed or not.
 */
export async function readStatus(
  run: Run,
  folder: string,
  repository: Repository,
  visitPath?: (path: Buffer) => void,
  after?: Cursor,
  keep?: KeepStatusPage,
): Promise<Status> {
  const indexPath = join(repository.gitDir, "index");
  const before = await stamp(indexPath);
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
  const { status, candidates } = await parseStatus(
    repository.root,
    output.stdout,
    output.cut,
    visitPath,
    after,
    keep ? maxSnapshotEntries : maxGitStatusEntries,
  );
  const index = createHash("sha256");
  if (output.cut || status.counts.staged) {
    const staged = await run({
      cwd: repository.root,
      args: [
        "diff",
        "--cached",
        "--raw",
        "--no-abbrev",
        "--no-renames",
        "--no-ext-diff",
        "--ignore-submodules=none",
        "-z",
      ],
      maxStdout: 0,
      overflow: "drop",
      onStdout(chunk) {
        index.update(chunk);
      },
    });
    checkExit(staged, { folders });
    if (before !== (await stamp(indexPath)))
      throw new MethodError(
        errorCode.gitFailed,
        "The staged files changed. Review them and try again.",
      );
  }
  status.index = index.digest("hex");
  const operation = await readOperation(run, repository.root, folders);
  const remotes = await run({
    cwd: repository.root,
    args: ["remote"],
    maxStdout: maxSmallOutputBytes,
    overflow: "cut",
  });
  const names =
    remotes.code === 0 && !remotes.cut
      ? remotes.stdout.toString("utf8").split("\n").filter(Boolean)
      : undefined;
  const noRemote = names?.length === 0;
  if (names?.length) Object.assign(status, await pushCounts(run, repository, names, status));
  async function page(start: number, save?: KeepStatusPage): Promise<Status> {
    const { entries, next } = statusPage(candidates, start, status.truncated);
    const untracked = entries.filter((entry) => entry.kind === "untracked");
    const secrets = await likelySecrets(
      repository.root,
      untracked.filter((entry) => !entry.leftOut).map((entry) => Buffer.from(entry.path)),
    );
    const left = new Set(secrets.map(String));
    for (const entry of untracked) if (left.has(entry.path)) entry.leftOut = true;
    const end = start + entries.length;
    if (next && end < candidates.length)
      save?.(status.head, before, next, (more) => page(end, more));
    return {
      folder,
      repository: {
        root: repository.root,
        operation,
        ...status,
        entries,
        truncated: next !== undefined,
        ...(noRemote ? { noRemote } : {}),
      },
      ...(next && { next }),
    };
  }
  return page(0, keep);
}

async function pushCounts(
  run: Run,
  repository: Repository,
  names: string[],
  { branch, head, upstream }: ParsedStatus,
) {
  if (!branch || !head) return;
  const same = upstream?.behind == null ? undefined : { pushBehind: upstream.behind };
  if (names.length === 1 && upstream?.name === `${names[0]}/${branch}`) return same;
  const remote = await pushRemote({ run, repository }, names, branch);
  if (!remote) return;
  if (upstream?.name === `${remote}/${branch}`) return same;
  const output = await run({
    cwd: repository.root,
    args: [
      "rev-list",
      "--left-right",
      "--count",
      `${head}...refs/remotes/${remote}/${branch}`,
      "--",
    ],
    maxStdout: maxSmallOutputBytes,
    overflow: "fail",
  });
  if (output.code !== 0) return;
  const counts = /^(\d+)\t(\d+)$/.exec(outputLines(output.stdout, 1)[0] ?? "");
  if (counts) return { pushAhead: Number(counts[1]), pushBehind: Number(counts[2]) };
}

export async function readOperation(
  run: Run,
  root: string,
  folders: readonly string[],
  system = programs,
): Promise<(typeof gitOperations)[number] | null> {
  const output = await run({
    cwd: root,
    args: ["rev-parse", ...operationFiles.flatMap(([file]) => ["--git-path", file])],
    maxStdout: maxSmallOutputBytes,
    overflow: "fail",
  });
  checkExit(output, { folders });
  const paths = outputLines(output.stdout, operationFiles.length);
  if (system.windows && paths.length !== operationFiles.length)
    throw new MethodError(errorCode.gitFailed, "Git did not report every operation path.");
  for (const path of paths) localFolder(path, system);
  for (const [index, [, operation]] of operationFiles.entries()) {
    const path = paths[index];
    if (path === undefined) break;
    try {
      await lstat(isAbsolute(path) ? path : join(root, path));
      return operation;
    } catch (error) {
      if (system.windows && (!isSystemError(error) || error.code !== "ENOENT"))
        throw new MethodError(
          errorCode.gitFailed,
          "Could not check Git operations in " + root + ".",
        );
      continue;
    }
  }
  return null;
}

type Conflict = (typeof gitConflicts)[number];
type Staged = Extract<GitStatusEntry, { kind: "changed" }>["staged"];
type Unstaged = Extract<GitStatusEntry, { kind: "changed" }>["unstaged"];

export type ParsedStatus = Omit<GitRepository, "root" | "operation">;

const stagedChanges: Readonly<Record<string, Staged>> = {
  M: "modified",
  T: "type-changed",
  A: "added",
  D: "deleted",
  R: "renamed",
  C: "copied",
};

// Git marks a file added with `git add -N` as `A` in the worktree column.
const unstagedChanges: Readonly<Record<string, Unstaged>> = {
  M: "modified",
  T: "type-changed",
  D: "deleted",
  A: "modified",
};

const conflicts: Readonly<Record<string, Conflict>> = {
  DD: "both-deleted",
  AU: "added-by-us",
  UD: "deleted-by-them",
  UA: "added-by-them",
  DU: "deleted-by-us",
  AA: "both-added",
  UU: "both-modified",
};

const group = { conflicted: 0, staged: 1, changed: 2, untracked: 3 } as const;

interface Candidate {
  group: number;
  path: Buffer;
  entry: GitStatusEntry;
}

const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const lenientUtf8 = new TextDecoder("utf-8", { ignoreBOM: true });

/** The path, or undefined when it cannot be named in a method. */
export function decodePath(bytes: Buffer): string | undefined {
  if (bytes.length > maxPathLength) return undefined;
  let path: string;
  try {
    path = strictUtf8.decode(bytes);
  } catch {
    return undefined;
  }
  return isGitPath(path) ? path : undefined;
}

function decodeName(bytes: Buffer): string {
  let name = "";
  let count = 0;
  for (const character of lenientUtf8.decode(bytes)) {
    if (++count > maxPathLength) break;
    name += character;
  }
  return name;
}

function byGroupThenPath(a: Candidate, b: Pick<Candidate, "group" | "path">): number {
  return a.group - b.group || Buffer.compare(a.path, b.path);
}

function afterFields(record: Buffer, count: number): Buffer | undefined {
  let start = 0;
  for (let field = 0; field < count; field++) {
    const space = record.indexOf(0x20, start);
    if (space === -1) return undefined;
    start = space + 1;
  }
  return record.subarray(start);
}

/**
 * Reads the output of `git status --porcelain=v2 --branch -z`. When `cut` is true the output was
 * ended early: its last, unfinished record is left out and `complete` is false.
 */
async function parseStatus(
  root: string,
  output: Buffer,
  cut: boolean,
  visitPath: (path: Buffer) => void = () => {},
  after: Cursor | undefined,
  limit: number,
) {
  const cursor = after && { group: after.group, path: Buffer.from(after.path) };
  let start = 0;
  const nextRecord = (): Buffer | undefined => {
    const end = output.indexOf(0, start);
    if (end === -1) return undefined;
    const record = output.subarray(start, end);
    start = end + 1;
    return record;
  };
  const status: ParsedStatus = {
    branch: null,
    head: null,
    upstream: null,
    entries: [],
    counts: { conflicted: 0, staged: 0, unstaged: 0, untracked: 0 },
    complete: !cut,
    truncated: false,
    unlisted: 0,
  };
  let upstream: string | undefined;
  let aheadBehind: [number, number] | undefined;
  let candidates: Candidate[] = [];
  const intent: Candidate[] = [];
  const order = async () => {
    const left = new Set(
      await likelySecrets(
        root,
        intent.map(({ path }) => path),
      ),
    );
    for (const candidate of intent) {
      if (!left.has(candidate.path)) continue;
      status.counts.unstaged--;
      status.counts.untracked++;
      candidate.group = group.untracked;
      candidate.entry = {
        kind: "untracked",
        path: candidate.entry.path,
        submodule: false,
        leftOut: true,
      };
    }
    intent.length = 0;
    if (cursor) candidates = candidates.filter((item) => byGroupThenPath(item, cursor) > 0);
    candidates.sort(byGroupThenPath);
    if (candidates.length > limit) {
      candidates.length = limit;
      status.truncated = true;
    }
  };
  const keep = (
    rank: number,
    path: Buffer,
    entry: (path: string) => GitStatusEntry,
    intentToAdd = false,
  ) => {
    const text = decodePath(path);
    if (text === undefined) {
      status.unlisted++;
      return;
    }
    const candidate = { group: rank, path, entry: entry(text) };
    candidates.push(candidate);
    if (intentToAdd) intent.push(candidate);
  };
  for (let record = nextRecord(); record !== undefined; record = nextRecord()) {
    if (candidates.length >= 2 * limit) await order();
    const type = String.fromCharCode(record[0] ?? 0);
    if (type === "#") {
      const header = record.subarray(2);
      const space = header.indexOf(0x20);
      if (space === -1) continue;
      const key = header.subarray(0, space).toString("latin1");
      const value = header.subarray(space + 1);
      if (key === "branch.oid") {
        const oid = value.toString("latin1");
        status.head = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(oid) ? oid : null;
      } else if (key === "branch.head") {
        status.branch = value.toString("latin1") === "(detached)" ? null : decodeName(value);
      } else if (key === "branch.upstream") {
        upstream = decodeName(value);
      } else if (key === "branch.ab") {
        const match = /^\+(\d+) -(\d+)$/.exec(value.toString("latin1"));
        if (match) aheadBehind = [Number(match[1]), Number(match[2])];
      }
      continue;
    }
    const xy = record.subarray(2, 4).toString("latin1");
    const submodule = record[5] === 0x53;
    if (type === "1" || type === "2") {
      let oldPath: Buffer | undefined;
      if (type === "2") {
        oldPath = nextRecord();
        if (oldPath === undefined) break;
      }
      const path = afterFields(record, type === "1" ? 8 : 9);
      if (path === undefined) continue;
      visitPath(path);
      if (oldPath !== undefined) visitPath(oldPath);
      const staged = stagedChanges[xy[0] ?? ""] ?? null;
      const unstaged = unstagedChanges[xy[1] ?? ""] ?? null;
      if (staged !== null) status.counts.staged++;
      if (unstaged !== null) status.counts.unstaged++;
      const old = oldPath === undefined ? undefined : decodePath(oldPath);
      if (oldPath !== undefined && old === undefined) {
        status.unlisted++;
        continue;
      }
      keep(
        staged === null ? group.changed : group.staged,
        path,
        (text) => ({
          kind: "changed",
          path: text,
          staged,
          unstaged,
          ...((staged === "renamed" || staged === "copied") && old !== undefined
            ? { oldPath: old }
            : {}),
          submodule,
        }),
        xy === ".A",
      );
    } else if (type === "u") {
      const path = afterFields(record, 10);
      if (path === undefined) continue;
      visitPath(path);
      status.counts.conflicted++;
      keep(group.conflicted, path, (text) => ({
        kind: "conflicted",
        path: text,
        conflict: conflicts[xy] ?? "both-modified",
        submodule,
      }));
    } else if (type === "?") {
      status.counts.untracked++;
      const path = record.subarray(2);
      // Git lists an untracked folder that holds a repository of its own with a trailing `/`.
      const file = path.at(-1) === 0x2f ? path.subarray(0, -1) : path;
      visitPath(file);
      keep(group.untracked, file, (text) => ({ kind: "untracked", path: text, submodule: false }));
    }
  }
  if (upstream !== undefined) {
    status.upstream = aheadBehind
      ? { name: upstream, gone: false, ahead: aheadBehind[0], behind: aheadBehind[1] }
      : { name: upstream, gone: true, ahead: null, behind: null };
  }
  await order();
  return { status, candidates };
}

function statusPage(candidates: Candidate[], start: number, truncated: boolean) {
  const entries: GitStatusEntry[] = [];
  let bytes = 2;
  for (let i = start; i < candidates.length && entries.length < maxGitStatusEntries; i++) {
    const entry = candidates[i]!.entry;
    const size = Buffer.byteLength(JSON.stringify(entry)) + 1;
    if (bytes + size > maxGitStatusEntriesBytes) break;
    bytes += size;
    entries.push(entry);
  }
  const end = start + entries.length;
  const last = candidates[end - 1];
  const next =
    (truncated || end < candidates.length) && last
      ? { group: last.group, path: last.entry.path }
      : undefined;
  return { entries, next };
}

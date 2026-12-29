import { errorCode } from "@whaleshark/protocol";
import { failed, ok, type Failure, type Outcome } from "../sessions";
import { countLines, hunksBetween } from "./line-diff";
import type {
  DiffRequest,
  DiffSide,
  BaseFiles,
  GitDiff,
  LinkedPullRequest,
  PullRequestReading,
  GitRepository,
  GitStatus,
  GitStatusEntry,
  PathsChange,
} from "./source";

export type GitOperation = NonNullable<GitRepository["operation"]>;
export type GitConflictName = Extract<GitStatusEntry, { kind: "conflicted" }>["conflict"];

export type HiddenVersion =
  | { hidden: "binary"; revision?: string }
  | {
      hidden: "too-large" | "not-utf8";
      added: number | null;
      removed: number | null;
      revision?: string;
    };

export type FileVersion = string | HiddenVersion;

export interface MockFile {
  path: string;
  head?: FileVersion;
  index?: FileVersion;
  worktree?: FileVersion;
  conflict?: GitConflictName;
  submodule?: boolean;
  /** A new file that likely holds a secret. */
  leftOut?: boolean;
}

export interface MockUpstream {
  name: string;
  ahead?: number;
  behind?: number;
  gone?: boolean;
}

export interface MockStatusOverrides {
  index?: string;
  pushBehind?: number;
  complete?: boolean;
  truncated?: boolean;
  unlisted?: number;
  counts?: Partial<GitRepository["counts"]>;
}

export interface MockRepositoryInit {
  folder?: string;
  root?: string;
  branch?: string | null;
  head?: string | null;
  upstream?: MockUpstream | null;
  remote?: string | null;
  linkedRepository?: PullRequestReading["repository"];
  destination?: PullRequestReading["repository"];
  suggestedBase?: string | null;
  pullRequest?: LinkedPullRequest | null;
  unfetched?: number;
  operation?: GitOperation | null;
  files?: readonly MockFile[];
  report?: MockStatusOverrides;
}

export interface MockRepository {
  folder: string;
  root: string;
  branch: string | null;
  head: string | null;
  upstream: { name: string; ahead: number; behind: number; gone: boolean } | null;
  remote: string | null;
  linkedRepository: PullRequestReading["repository"];
  destination: PullRequestReading["repository"];
  suggestedBase: string | null;
  pullRequest: LinkedPullRequest | null;
  unfetched: number;
  operation: GitOperation | null;
  files: MockFile[];
  /** Paths of files that a commit on the branch changed. */
  committed: string[];
  report: MockStatusOverrides;
}

export const sampleRoot = "/home/dev/code/whaleshark";
export const sampleHead = "0123456789abcdef0123456789abcdef01234567";

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export function createRepository(init: MockRepositoryInit): MockRepository {
  const root = init.root ?? sampleRoot;
  const upstream = init.upstream ?? null;
  const destination =
    init.destination === undefined
      ? { forge: "github" as const, owner: "sample", name: "whaleshark" }
      : init.destination;
  return {
    folder: init.folder ?? root,
    root,
    branch: init.branch === undefined ? "main" : init.branch,
    head: init.head === undefined ? sampleHead : init.head,
    upstream: upstream && {
      name: upstream.name,
      ahead: upstream.ahead ?? 0,
      behind: upstream.behind ?? 0,
      gone: upstream.gone ?? false,
    },
    remote: init.remote === undefined ? "origin" : init.remote,
    linkedRepository:
      init.linkedRepository === undefined ? copy(destination) : init.linkedRepository,
    destination,
    suggestedBase: init.suggestedBase ?? null,
    pullRequest: copy(init.pullRequest ?? null),
    unfetched: init.unfetched ?? 0,
    operation: init.operation ?? null,
    files: copy([...(init.files ?? [])]),
    committed: [],
    report: copy(init.report ?? {}),
  };
}

const sameVersion = (a: FileVersion | undefined, b: FileVersion | undefined) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

type Staged = Extract<GitStatusEntry, { kind: "changed" }>["staged"];
type Unstaged = Extract<GitStatusEntry, { kind: "changed" }>["unstaged"];

interface Standing {
  file: MockFile;
  renameSource?: MockFile;
  staged: Staged;
  unstaged: Unstaged;
  untracked: boolean;
}

function renamedFrom(files: readonly MockFile[]): Map<MockFile, MockFile> {
  const pairs = new Map<MockFile, MockFile>();
  const taken = new Set<MockFile>();
  for (const file of files) {
    if (file.conflict || file.head !== undefined || file.index === undefined) continue;
    const old = files.find(
      (other) =>
        !taken.has(other) &&
        !other.conflict &&
        other.head !== undefined &&
        other.index === undefined &&
        other.worktree === undefined &&
        sameVersion(other.head, file.index),
    );
    if (!old) continue;
    taken.add(old);
    pairs.set(file, old);
  }
  return pairs;
}

function standings(repository: MockRepository): Standing[] {
  const pairs = renamedFrom(repository.files);
  const gone = new Set(pairs.values());
  const found: Standing[] = [];
  for (const file of repository.files) {
    if (gone.has(file)) continue;
    if (file.conflict) {
      found.push({ file, staged: null, unstaged: null, untracked: false });
      continue;
    }
    const from = pairs.get(file);
    const { head, index, worktree } = file;
    let staged: Staged = null;
    if (from) staged = "renamed";
    else if (head === undefined && index !== undefined) staged = "added";
    else if (head !== undefined && index === undefined) staged = "deleted";
    else if (head !== undefined && !sameVersion(head, index)) staged = "modified";
    let unstaged: Unstaged = null;
    if (index !== undefined) {
      if (worktree === undefined) unstaged = "deleted";
      else if (!sameVersion(worktree, index)) unstaged = "modified";
    }
    const untracked = head === undefined && index === undefined && worktree !== undefined;
    if (staged === null && unstaged === null && !untracked) continue;
    found.push({ file, ...(from ? { renameSource: from } : {}), staged, unstaged, untracked });
  }
  return found;
}

const byPath = (a: Standing, b: Standing) =>
  a.file.path < b.file.path ? -1 : a.file.path > b.file.path ? 1 : 0;

function entryOf(standing: Standing): GitStatusEntry {
  const { file, renameSource, staged, unstaged, untracked } = standing;
  const submodule = file.submodule ?? false;
  if (file.conflict)
    return { kind: "conflicted", path: file.path, conflict: file.conflict, submodule };
  if (untracked)
    return {
      kind: "untracked",
      path: file.path,
      submodule,
      ...(file.leftOut ? { leftOut: true } : {}),
    };
  return {
    kind: "changed",
    path: file.path,
    staged,
    unstaged,
    ...(renameSource ? { oldPath: renameSource.path } : {}),
    submodule,
  };
}

export function statusOf(repository: MockRepository): GitStatus {
  const found = standings(repository);
  const group = (standing: Standing) =>
    standing.file.conflict ? 0 : standing.untracked ? 3 : standing.staged !== null ? 1 : 2;
  const ordered = [...found].sort((a, b) => group(a) - group(b) || byPath(a, b));
  const counts = {
    conflicted: found.filter((standing) => standing.file.conflict).length,
    staged: found.filter((standing) => standing.staged !== null).length,
    unstaged: found.filter((standing) => standing.unstaged !== null).length,
    untracked: found.filter((standing) => standing.untracked).length,
    ...repository.report.counts,
  };
  const { upstream } = repository;
  return {
    folder: repository.folder,
    repository: {
      root: repository.root,
      ...(repository.remote === null ? { noRemote: true } : {}),
      branch: repository.branch,
      head: repository.head,
      upstream: upstream && {
        name: upstream.name,
        gone: upstream.gone,
        ahead: upstream.gone ? null : upstream.ahead,
        behind: upstream.gone ? null : upstream.behind,
      },
      pushBehind: repository.report.pushBehind,
      operation: repository.operation,
      ...(repository.report.index && { index: repository.report.index }),
      entries: ordered.map(entryOf),
      counts,
      complete: repository.report.complete ?? true,
      truncated: repository.report.truncated ?? false,
      unlisted: repository.report.unlisted ?? 0,
    },
  };
}

function noChange(path: string): GitDiff {
  return {
    diff: { change: "modified", path, binary: false, hunks: [], linesOmitted: 0 },
    shown: true,
    added: 0,
    removed: 0,
  };
}

const hiddenIn = (...versions: (FileVersion | undefined)[]): HiddenVersion | undefined =>
  versions.find((version): version is HiddenVersion => typeof version === "object");

const textOf = (version: FileVersion | undefined) => (typeof version === "string" ? version : "");

/** Treats the head as where the branch left `origin/main`. */
export function baseFilesOf(repository: MockRepository): BaseFiles {
  const uncommitted = repository.files
    .filter((file) => !file.conflict && !sameVersion(file.head, file.worktree))
    .map((file) => ({
      path: file.path,
      change:
        file.head === undefined
          ? ("added" as const)
          : file.worktree === undefined
            ? ("deleted" as const)
            : ("modified" as const),
    }));
  const files = [
    ...uncommitted,
    ...repository.committed
      .filter((path) => !uncommitted.some((file) => file.path === path))
      .map((path) => ({ path, change: "modified" as const })),
  ];
  return { base: repository.remote === null ? null : "origin/main", files, more: false };
}

export function diffOf(repository: MockRepository, request: DiffRequest): GitDiff {
  const { path, oldPath, side } = request;
  const file = repository.files.find((candidate) => candidate.path === path);
  if (!file || (file.conflict && side === "staged")) return noChange(path);
  const from =
    side === "staged" && oldPath !== undefined
      ? [...renamedFrom(repository.files)].find(
          ([renamed, old]) => renamed === file && old.path === oldPath,
        )?.[1]
      : undefined;
  if (from) return renamedDiff(path, from.path);
  const before = side === "base" || side === "staged" || file.conflict ? file.head : file.index;
  const after = side === "staged" ? file.index : file.worktree;
  if (sameVersion(before, after)) return noChange(path);
  if (
    request.ignoreWhitespace &&
    typeof before === "string" &&
    typeof after === "string" &&
    before.replace(/\s/g, "") === after.replace(/\s/g, "")
  )
    return noChange(path);
  const change = before === undefined ? "added" : after === undefined ? "deleted" : "modified";
  const hidden = hiddenIn(after, before);
  if (hidden) {
    const counts = hidden.hidden === "binary" ? { added: null, removed: null } : hidden;
    return {
      diff: { change, path, binary: true, linesOmitted: 0 },
      shown: hidden.hidden,
      added: counts.added,
      removed: counts.removed,
    };
  }
  const hunks = hunksBetween(textOf(before), textOf(after));
  return {
    diff: { change, path, binary: false, hunks, linesOmitted: 0 },
    shown: true,
    ...countLines(hunks),
  };
}

export function whitespaceOnlyOf(repository: MockRepository, side: DiffSide): string[] {
  if (side === "commit") return [];
  const lines = (path: string, ignoreWhitespace: boolean) => {
    const { diff, shown } = diffOf(repository, { path, side, ignoreWhitespace });
    return shown === true && diff.change === "modified" ? diff.hunks?.length : undefined;
  };
  return repository.files
    .filter((file) => !file.conflict && lines(file.path, false) && lines(file.path, true) === 0)
    .map((file) => file.path)
    .sort();
}

function renamedDiff(path: string, oldPath: string): GitDiff {
  return {
    diff: { change: "renamed", path, oldPath, binary: false, hunks: [], linesOmitted: 0 },
    shown: true,
    added: 0,
    removed: 0,
  };
}

function targets(repository: MockRepository, change: PathsChange): Outcome<MockFile[]> {
  if (!("paths" in change)) return ok(repository.files);
  const changed = standings(repository).map((standing) => standing.file.path);
  const files: MockFile[] = [];
  for (const path of change.paths) {
    if (changed.some((known) => known.startsWith(`${path}/`))) {
      return failed("A path names a folder. Name each file in it instead.", errorCode.notFound);
    }
    const file = repository.files.find((candidate) => candidate.path === path);
    if (!file) return failed("fatal: pathspec did not match any files", errorCode.gitFailed);
    files.push(file);
  }
  return ok(files);
}

function dropCleanFiles(repository: MockRepository) {
  repository.files = repository.files.filter(
    (file) => file.head !== undefined || file.index !== undefined || file.worktree !== undefined,
  );
}

function assign(file: MockFile, key: "head" | "index", version: FileVersion | undefined) {
  if (version === undefined) delete file[key];
  else file[key] = copy(version);
}

export function stage(repository: MockRepository, change: PathsChange): Outcome<void> {
  const found = targets(repository, change);
  if (!found.ok) return found;
  for (const file of found.value) {
    if (!("paths" in change) && file.leftOut && file.index === undefined) continue;
    if (file.conflict) delete file.conflict;
    assign(file, "index", file.worktree);
  }
  dropCleanFiles(repository);
  return ok(undefined);
}

export function unstage(repository: MockRepository, change: PathsChange): Outcome<void> {
  const found = targets(repository, change);
  if (!found.ok) return found;
  for (const file of found.value) {
    if (!file.conflict) assign(file, "index", file.head);
  }
  dropCleanFiles(repository);
  return ok(undefined);
}

const operationNames: Record<GitOperation, string> = {
  merge: "A merge",
  rebase: "A rebase",
  "cherry-pick": "A cherry-pick",
  revert: "A revert",
  bisect: "A bisect",
};

function checkNoOperation(repository: MockRepository): Failure | undefined {
  if (repository.operation === null) return undefined;
  return {
    code: errorCode.operationInProgress,
    message: `${operationNames[repository.operation]} is in progress, so this is not done here. Finish or abort it in a terminal, or ask the agent to.`,
  };
}

function checkBranch(repository: MockRepository): Failure | undefined {
  return repository.branch === null
    ? {
        code: errorCode.noBranch,
        message: "HEAD is not on a branch, so there is nothing to pull or push.",
      }
    : undefined;
}

function checkRemote(repository: MockRepository): Failure | undefined {
  return repository.remote === null
    ? { code: errorCode.noRemote, message: "This repository has no remote." }
    : undefined;
}

function commitId(seed: string): string {
  let id = "";
  for (let round = 0; id.length < 40; round++) {
    let hash = 2166136261 ^ round;
    for (const character of seed) hash = Math.imul(hash ^ character.codePointAt(0)!, 16777619);
    id += (hash >>> 0).toString(16).padStart(8, "0");
  }
  return id.slice(0, 40);
}

export function commit(repository: MockRepository, message: string, all = false): Outcome<string> {
  const trimmed = message.trim();
  if (trimmed === "") return failed("Write a commit message first.", errorCode.invalidParams);
  const operation = checkNoOperation(repository);
  if (operation) return failed(operation.message, operation.code);
  if (all && !standings(repository).some((standing) => standing.staged !== null)) {
    const staged = stage(repository, { all: true });
    if (!staged.ok) return staged;
  }
  const found = standings(repository);
  if (!found.some((standing) => standing.staged !== null)) {
    return failed("Nothing is staged. Stage files first.", errorCode.nothingToCommit);
  }
  if (found.some((standing) => standing.file.conflict)) {
    return failed(
      "Some files are in conflict. Resolve and stage them first.",
      errorCode.operationInProgress,
    );
  }
  for (const standing of found) {
    if (standing.staged !== null) repository.committed.push(standing.file.path);
  }
  for (const file of repository.files) assign(file, "head", file.index);
  dropCleanFiles(repository);
  repository.head = commitId(`${repository.head ?? ""}\n${trimmed}`);
  if (repository.upstream && !repository.upstream.gone) repository.upstream.ahead += 1;
  return ok(repository.head);
}

function takeUnfetched(repository: MockRepository) {
  if (repository.upstream && !repository.upstream.gone) {
    repository.upstream.behind += repository.unfetched;
  }
  repository.unfetched = 0;
}

export function fetch(repository: MockRepository): Outcome<void> {
  const missing = checkRemote(repository);
  if (missing) return failed(missing.message, missing.code);
  takeUnfetched(repository);
  return ok(undefined);
}

export function pull(repository: MockRepository): Outcome<{ updated: boolean }> {
  const refused = checkNoOperation(repository) ?? checkBranch(repository);
  if (refused) return failed(refused.message, refused.code);
  const { upstream } = repository;
  if (upstream === null) {
    return failed(
      "This branch has no upstream, so there is nothing to pull. Push it first.",
      errorCode.noUpstream,
    );
  }
  if (upstream.gone) {
    return failed("The upstream branch is gone from the remote.", errorCode.gitFailed);
  }
  takeUnfetched(repository);
  if (upstream.behind === 0) return ok({ updated: false });
  if (upstream.ahead > 0) {
    return failed(
      `${repository.branch} and ${upstream.name} have each gained commits, so the pull cannot fast-forward. Merge or rebase in a terminal, or ask the agent to.`,
      errorCode.diverged,
    );
  }
  repository.head = commitId(`${repository.head ?? ""}\npull ${upstream.behind}`);
  upstream.behind = 0;
  return ok({ updated: true });
}

export function push(repository: MockRepository): Outcome<{ remote: string; branch: string }> {
  const refused =
    checkNoOperation(repository) ?? checkBranch(repository) ?? checkRemote(repository);
  if (refused) return failed(refused.message, refused.code);
  const { branch, remote, upstream } = repository;
  if (upstream && (upstream.behind > 0 || repository.unfetched > 0)) {
    return failed(
      "The remote has commits this branch does not, so it refused the push. Pull first, then push again.",
      errorCode.rejected,
    );
  }
  repository.upstream = {
    name: upstream?.name ?? `${remote}/${branch}`,
    ahead: 0,
    behind: 0,
    gone: false,
  };
  return ok({ remote: remote!, branch: branch! });
}

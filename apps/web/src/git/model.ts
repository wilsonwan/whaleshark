import type { Hunk } from "../diff";
import { plainText } from "./paths";
import type {
  DiffRequest,
  GitDiff,
  GitRepository,
  GitStatus,
  GitStatusEntry,
  PullResult,
  PushResult,
} from "./source";

export type ListName = "conflicts" | "staged" | "changes";
export type Letter = "A" | "M" | "D" | "R" | "C" | "T" | "U" | "!";
export type GitOperation = NonNullable<GitRepository["operation"]>;

export const listNames: readonly ListName[] = ["conflicts", "staged", "changes"];

export const listTitles: Readonly<Record<ListName, string>> = {
  conflicts: "Conflicts",
  staged: "Staged",
  changes: "Changes",
};

type Changed = Extract<GitStatusEntry, { kind: "changed" }>;
type Conflicted = Extract<GitStatusEntry, { kind: "conflicted" }>;
type Staged = NonNullable<Changed["staged"]>;
type Unstaged = NonNullable<Changed["unstaged"]>;

const changeLetters: Readonly<Record<Staged | Unstaged, Letter>> = {
  added: "A",
  modified: "M",
  deleted: "D",
  renamed: "R",
  copied: "C",
  "type-changed": "T",
};

const changeWords: Readonly<Record<Staged | Unstaged, string>> = {
  added: "added",
  modified: "modified",
  deleted: "deleted",
  renamed: "renamed",
  copied: "copied",
  "type-changed": "type changed",
};

const conflictWords: Readonly<Record<Conflicted["conflict"], string>> = {
  "both-modified": "both modified",
  "both-added": "both added",
  "both-deleted": "both deleted",
  "added-by-us": "added by us",
  "added-by-them": "added by them",
  "deleted-by-us": "deleted by us",
  "deleted-by-them": "deleted by them",
};

export interface FileRow {
  entry: GitStatusEntry;
  key: string;
  list: ListName;
  path: string;
  oldPath?: string;
  letter: Letter;
  words: string;
  tooltip?: string;
}

export type FileLists = Readonly<Record<ListName, readonly FileRow[]>>;

export const rowKey = (list: ListName, path: string) => `${list}:${path}`;

function row(list: ListName, entry: Changed, change: Staged | Unstaged, oldPath?: string): FileRow {
  return {
    key: rowKey(list, entry.path),
    list,
    entry,
    path: entry.path,
    ...(oldPath === undefined ? {} : { oldPath }),
    letter: changeLetters[change],
    words: changeWords[change],
  };
}

export function fileLists(repository: GitRepository): FileLists {
  const conflicts: FileRow[] = [];
  const staged: FileRow[] = [];
  const changes: FileRow[] = [];
  const untracked: FileRow[] = [];
  for (const entry of repository.entries) {
    if (entry.kind === "conflicted") {
      const kind = conflictWords[entry.conflict];
      conflicts.push({
        entry,
        key: rowKey("conflicts", entry.path),
        list: "conflicts",
        path: entry.path,
        letter: "!",
        words: `conflicted, ${kind}`,
        tooltip: `Conflicted: ${kind}`,
      });
    } else if (entry.kind === "untracked") {
      untracked.push({
        entry,
        key: rowKey("changes", entry.path),
        list: "changes",
        path: entry.path,
        letter: "U",
        words: "untracked",
      });
    } else {
      if (entry.staged) staged.push(row("staged", entry, entry.staged, entry.oldPath));
      if (entry.unstaged) changes.push(row("changes", entry, entry.unstaged));
    }
  }
  return { conflicts, staged, changes: [...changes, ...untracked] };
}

/** Git unstages a staged rename only when given both of its paths. */
export function pathsOf(row: FileRow): readonly string[] {
  return row.list === "staged" && row.letter === "R" && row.oldPath !== undefined
    ? [row.path, row.oldPath]
    : [row.path];
}

export function diffRequest(row: FileRow): DiffRequest {
  const [, oldPath] = pathsOf(row);
  return {
    path: row.path,
    side: row.list === "staged" ? "staged" : "unstaged",
    ...(oldPath === undefined ? {} : { oldPath }),
  };
}

export function rowName(row: FileRow): string {
  const from = row.oldPath === undefined ? "" : ` from ${plainText(row.oldPath)}`;
  return `${plainText(row.path)}, ${row.words}${from}`;
}

const grouped = (count: number) => count.toLocaleString("en-GB");

function countText(count: number, complete: boolean) {
  return `${grouped(count)}${complete ? "" : "+"}`;
}

/** How many files a commit takes: what is staged, or every change that is not left out. */
export function commitCount(repository: GitRepository): string {
  const { counts, complete } = repository;
  const all = counts.unstaged + counts.untracked - leftOutPaths(repository).length;
  return countText(counts.staged || all, complete);
}

export function listCount(repository: GitRepository, list: ListName): string {
  const { counts, complete } = repository;
  const count =
    list === "conflicts"
      ? counts.conflicted
      : list === "staged"
        ? counts.staged
        : counts.unstaged + counts.untracked;
  return countText(count, complete);
}

export function listHasFiles(repository: GitRepository, list: ListName): boolean {
  const { counts } = repository;
  const count =
    list === "conflicts"
      ? counts.conflicted
      : list === "staged"
        ? counts.staged
        : counts.unstaged + counts.untracked;
  return count > 0;
}

export function listLabel(repository: GitRepository, list: ListName): string {
  return `${listTitles[list]}, ${listCount(repository, list)}`;
}

function isClean(repository: GitRepository): boolean {
  const { counts } = repository;
  return (
    counts.conflicted + counts.staged + counts.unstaged + counts.untracked === 0 &&
    repository.unlisted === 0
  );
}

/** New files that likely hold a secret. Staging all leaves them out. */
export const leftOutPaths = ({ entries }: GitRepository) =>
  entries.flatMap((entry) => (entry.kind === "untracked" && entry.leftOut ? [entry.path] : []));

/** Whether a commit of every change would be empty. */
export function nothingToCommit(repository: GitRepository): boolean {
  if (isClean(repository)) return true;
  const { conflicted, staged, unstaged, untracked } = repository.counts;
  const left = leftOutPaths(repository).length;
  return left > 0 && untracked === left && conflicted + staged + unstaged === 0;
}

export const shortId = (id: string) => id.slice(0, 7);

export interface BranchLine {
  name: string;
  note: string | null;
}

export function branchLine(repository: GitRepository): BranchLine {
  if (repository.branch === null) {
    return {
      name: repository.head === null ? "Detached HEAD" : `No branch · ${shortId(repository.head)}`,
      note: null,
    };
  }
  return { name: repository.branch, note: repository.head === null ? "No commits yet" : null };
}

export const commitsToPush = (repository: GitRepository) =>
  repository.pushAhead ?? repository.upstream?.ahead;

export function upstreamLine(repository: GitRepository): string {
  const { upstream } = repository;
  if (upstream === null) return "No upstream";
  const name = plainText(upstream.name);
  if (upstream.gone) return `${name} is gone from the remote`;
  const parts = [
    upstream.ahead ? `${grouped(upstream.ahead)} ahead` : null,
    upstream.behind ? `${grouped(upstream.behind)} behind` : null,
  ].filter((part) => part !== null);
  return `${name}, ${parts.length === 0 ? "up to date" : parts.join(", ")}`;
}

export type Notice =
  | { kind: "agent-working" }
  | { kind: "operation"; operation: GitOperation }
  | { kind: "root"; root: string }
  | { kind: "truncated"; listed: number; total: string }
  | { kind: "unlisted"; count: number };

/** In the order the view shows them. */
export function notices(status: GitStatus, agentRunning: boolean): Notice[] {
  const found: Notice[] = [];
  if (agentRunning) found.push({ kind: "agent-working" });
  const { repository } = status;
  if (repository === null) return found;
  if (repository.operation !== null) {
    found.push({ kind: "operation", operation: repository.operation });
  }
  if (repository.root !== status.folder) found.push({ kind: "root", root: repository.root });
  if (repository.truncated) {
    const { counts } = repository;
    const total = counts.conflicted + counts.staged + counts.unstaged + counts.untracked;
    found.push({
      kind: "truncated",
      listed: repository.entries.length,
      total: countText(total, repository.complete),
    });
  }
  if (repository.unlisted > 0) found.push({ kind: "unlisted", count: repository.unlisted });
  return found;
}

export function operationPhrase(operation: GitOperation): string {
  return `A ${operation}`;
}

export function noticeText(notice: Notice): string {
  switch (notice.kind) {
    case "agent-working":
      return "The agent is working in this folder. Its changes show here when its turn ends, or when you refresh.";
    case "operation":
      return `${operationPhrase(notice.operation)} is in progress. Commit, pull and push are off until it is finished in a terminal or by the agent.`;
    case "root":
      return `Showing the whole repository at ${plainText(notice.root)}.`;
    case "truncated":
      return `Showing ${grouped(notice.listed)} of ${notice.total} changed files.`;
    case "unlisted":
      return notice.count === 1
        ? "1 file whose name is not UTF-8 is not shown. Stage all still takes it."
        : `${grouped(notice.count)} files whose names are not UTF-8 are not shown. Stage all still takes them.`;
  }
}

export type Availability = { enabled: true } | { enabled: false; reason: string };

const enabled: Availability = { enabled: true };
const refuse = (reason: string): Availability => ({ enabled: false, reason });

export const refusalOf = (availability: Availability) =>
  availability.enabled ? undefined : availability.reason;

export interface Moment {
  connected: boolean;
  running: boolean;
}

export const resolveFirst = "Resolve the conflicts first";
const notConnected = "Not connected";
const busy = "Another Git action is running";
const noRemote = "This repository has no remote";
const noCommit = "Make a commit first";

function momentRefusal({ connected, running }: Moment): Availability | undefined {
  if (!connected) return refuse(notConnected);
  if (running) return refuse(busy);
  return undefined;
}

export function writeAvailability(moment: Moment): Availability {
  return momentRefusal(moment) ?? enabled;
}

export function bulkStageAvailability(repository: GitRepository, moment: Moment): Availability {
  return repository.counts.conflicted > 0 ? refuse(resolveFirst) : writeAvailability(moment);
}

export function fetchAvailability(repository: GitRepository, moment: Moment): Availability {
  return momentRefusal(moment) ?? (repository.noRemote ? refuse(noRemote) : enabled);
}

export function refreshAvailability({ connected }: Moment): Availability {
  return connected ? enabled : refuse(notConnected);
}

export function pullAvailability(repository: GitRepository, moment: Moment): Availability {
  const on = branchAvailability(repository, moment);
  if (!on.enabled) return on;
  if (repository.noRemote) return refuse(noRemote);
  return repository.upstream === null ? refuse("This branch has no upstream") : enabled;
}

/** With `creates` the push can also make the remote. */
export function pushAvailability(
  repository: GitRepository,
  moment: Moment,
  creates = false,
): Availability {
  const on = branchAvailability(repository, moment);
  if (!on.enabled) return on;
  if (repository.noRemote && !creates) return refuse(noRemote);
  return repository.head === null ? refuse(noCommit) : enabled;
}

/** Whether a branch is checked out that nothing keeps from exchanging commits. */
export function branchAvailability(repository: GitRepository, moment: Moment): Availability {
  const refused = momentRefusal(moment);
  if (refused) return refused;
  if (repository.branch === null) return refuse("HEAD is detached");
  if (repository.operation !== null) {
    return refuse(`${operationPhrase(repository.operation)} is in progress`);
  }
  return enabled;
}

export function commitAvailability(
  repository: GitRepository,
  message: string,
  moment: Moment,
): Availability {
  if (!moment.connected) return refuse(notConnected);
  if (message.trim() === "") return refuse("Write a commit message");
  if (nothingToCommit(repository)) return refuse("There are no changes to commit");
  if (repository.counts.conflicted > 0) return refuse(resolveFirst);
  if (repository.operation !== null) {
    return refuse(`${operationPhrase(repository.operation)} is in progress`);
  }
  return moment.running ? refuse(busy) : enabled;
}

export function titleAndBody(message: string): { title: string; body: string } {
  const [title = "", ...rest] = message.trim().split("\n");
  return { title: title.trim(), body: rest.join("\n").trim() };
}

/** `known` is false when the server cannot start a branch. */
export function newBranchAvailability(
  repository: GitRepository,
  message: string,
  moment: Moment,
  known: boolean,
): Availability {
  const commit = commitAvailability(repository, message, moment);
  if (!commit.enabled) return commit;
  if (repository.head === null) return refuse(noCommit);
  return known ? enabled : refuse("Update the server to do this");
}

export function pulledText(result: PullResult): string {
  if (!result.updated) return "Already up to date.";
  const head = result.status?.repository?.head;
  return head ? `Pulled to ${shortId(head)}.` : "Pulled.";
}

export function pushedText(result: PushResult): string {
  return `Pushed ${plainText(result.branch)} to ${plainText(result.remote)}/${plainText(result.branch)}.`;
}

export const fetchedText = "Fetched.";

export const committedText = (commit: string, branch?: string) =>
  `Committed ${shortId(commit)}${branch === undefined ? "" : ` on ${plainText(branch)}`}.`;

/** What to say when a commit did not follow the branch that was made for it. */
export const movedText = (branch: string, reason: string, uncertain: boolean) =>
  `The changes are now on ${plainText(branch)}${uncertain ? "" : ", but were not committed"}. ${reason}`;

export type DiffContent = { mode?: string } & (
  | { kind: "mode"; mode: string }
  | { kind: "lines"; hunks: readonly Hunk[]; added: number; removed: number; linesOmitted: number }
  | {
      kind: "hidden";
      reason: "binary" | "too-large" | "not-utf8";
      added: number | null;
      removed: number | null;
    }
  | { kind: "renamed"; oldPath: string }
  | { kind: "empty"; change: "added" | "deleted" }
  | { kind: "no-change" }
);

function modeText({ before, after }: NonNullable<GitDiff["mode"]>) {
  if (before === "100644" && after === "100755") return "This file can now be run.";
  if (before === "100755" && after === "100644") return "This file can no longer be run.";
  return `Mode changed from ${before} to ${after}.`;
}

export function diffContent(result: GitDiff): DiffContent {
  const { diff, shown, added, removed } = result;
  const mode = result.mode && modeText(result.mode);
  if (shown !== true) return { mode, kind: "hidden", reason: shown, added, removed };
  const hunks = diff.hunks ?? [];
  if (hunks.length === 0) {
    if (diff.oldPath !== undefined) return { mode, kind: "renamed", oldPath: diff.oldPath };
    if (mode) return { kind: "mode", mode };
    if (diff.change === "added" || diff.change === "deleted") {
      return { kind: "empty", change: diff.change };
    }
    return { kind: "no-change" };
  }
  return {
    kind: "lines",
    mode,
    hunks,
    added: added ?? 0,
    removed: removed ?? 0,
    linesOmitted: diff.linesOmitted,
  };
}

export const hiddenDiffText = {
  binary: "Binary file",
  "too-large": "This change is too large to show here.",
  "not-utf8": "This file is not UTF-8 text, so its lines are not shown.",
} as const;

export function lineCountsText(added: number | null, removed: number | null): string | null {
  return added === null || removed === null ? null : `+${grouped(added)} −${grouped(removed)}`;
}

import type { Hunk } from "../diff/model";
import { plainText } from "./paths";
import type {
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

/** One file in one list. A file staged and changed again has a row in Staged and one in Changes. */
export interface FileRow {
  /** Names the row among all lists: the same path in two lists has two keys. */
  key: string;
  list: ListName;
  path: string;
  /** The path a staged rename or copy came from. */
  oldPath?: string;
  letter: Letter;
  /** What changed, in words: "modified", "conflicted, both modified". */
  words: string;
  /** Said in words for a conflicted row. */
  tooltip?: string;
}

export type FileLists = Readonly<Record<ListName, readonly FileRow[]>>;

export const rowKey = (list: ListName, path: string) => `${list}:${path}`;

function row(list: ListName, path: string, change: Staged | Unstaged, oldPath?: string): FileRow {
  return {
    key: rowKey(list, path),
    list,
    path,
    ...(oldPath === undefined ? {} : { oldPath }),
    letter: changeLetters[change],
    words: changeWords[change],
  };
}

/** The three lists of a repository's status, each in the order the server listed its files. */
export function fileLists(repository: GitRepository): FileLists {
  const conflicts: FileRow[] = [];
  const staged: FileRow[] = [];
  const changes: FileRow[] = [];
  const untracked: FileRow[] = [];
  for (const entry of repository.entries) {
    if (entry.kind === "conflicted") {
      const kind = conflictWords[entry.conflict];
      conflicts.push({
        key: rowKey("conflicts", entry.path),
        list: "conflicts",
        path: entry.path,
        letter: "!",
        words: `conflicted, ${kind}`,
        tooltip: `Conflicted: ${kind}`,
      });
    } else if (entry.kind === "untracked") {
      untracked.push({
        key: rowKey("changes", entry.path),
        list: "changes",
        path: entry.path,
        letter: "U",
        words: "untracked",
      });
    } else {
      if (entry.staged) staged.push(row("staged", entry.path, entry.staged, entry.oldPath));
      if (entry.unstaged) changes.push(row("changes", entry.path, entry.unstaged));
    }
  }
  return { conflicts, staged, changes: [...changes, ...untracked] };
}

/** The paths to send to stage or unstage a row: a staged rename is unstaged with both its paths. */
export function pathsOf(row: FileRow): readonly string[] {
  return row.list === "staged" && row.oldPath !== undefined ? [row.path, row.oldPath] : [row.path];
}

/** The row's name for people who do not see it: "src/app.ts, modified". */
export function rowName(row: FileRow): string {
  const from = row.oldPath === undefined ? "" : ` from ${plainText(row.oldPath)}`;
  return `${plainText(row.path)}, ${row.words}${from}`;
}

const grouped = (count: number) => count.toLocaleString("en-GB");

/** A count that is a lower bound when Git's output was cut short: "5,231+". */
function countText(count: number, complete: boolean) {
  return `${grouped(count)}${complete ? "" : "+"}`;
}

/** How many files a list holds, from the status's counts and not from the files listed. */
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

/** What names a list for people who do not see it: "Staged, 3". */
export function listLabel(repository: GitRepository, list: ListName): string {
  return `${listTitles[list]}, ${listCount(repository, list)}`;
}

/** True when the status holds no file at all, listed or not. */
export function isClean(repository: GitRepository): boolean {
  const { counts } = repository;
  return (
    counts.conflicted + counts.staged + counts.unstaged + counts.untracked === 0 &&
    repository.unlisted === 0
  );
}

export const shortId = (id: string) => id.slice(0, 7);

export interface BranchLine {
  name: string;
  note: string | null;
}

export function branchLine(repository: GitRepository): BranchLine {
  if (repository.branch === null) {
    return {
      name: repository.head === null ? "Detached HEAD" : `Detached at ${shortId(repository.head)}`,
      note: null,
    };
  }
  return { name: repository.branch, note: repository.head === null ? "No commits yet" : null };
}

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

/** What the view says about the status beside the files, in the order it says it. */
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

/** Whether a button can be pressed now, or why not. */
export type Availability = { enabled: true } | { enabled: false; reason: string };

const enabled: Availability = { enabled: true };
const refuse = (reason: string): Availability => ({ enabled: false, reason });

/** What the view knows about the moment, apart from the status. */
export interface Moment {
  connected: boolean;
  /** A Git action of this view is running. */
  running: boolean;
}

const notConnected = "Not connected";
const busy = "Another Git action is running";

function momentRefusal({ connected, running }: Moment): Availability | undefined {
  if (!connected) return refuse(notConnected);
  if (running) return refuse(busy);
  return undefined;
}

/** Stage and unstage, for a row or for a list. */
export function writeAvailability(moment: Moment): Availability {
  return momentRefusal(moment) ?? enabled;
}

export const fetchAvailability = writeAvailability;

export function pullAvailability(repository: GitRepository, moment: Moment): Availability {
  const refused = momentRefusal(moment);
  if (refused) return refused;
  if (repository.branch === null) return refuse("HEAD is detached");
  if (repository.operation !== null) {
    return refuse(`${operationPhrase(repository.operation)} is in progress`);
  }
  return repository.upstream === null ? refuse("This branch has no upstream") : enabled;
}

export function pushAvailability(repository: GitRepository, moment: Moment): Availability {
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
  if (repository.counts.staged === 0) return refuse("Stage files to commit");
  if (repository.counts.conflicted > 0) return refuse("Resolve the conflicts first");
  if (repository.operation !== null) {
    return refuse(`${operationPhrase(repository.operation)} is in progress`);
  }
  return moment.running ? refuse(busy) : enabled;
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

export const committedText = (commit: string) => `Committed ${shortId(commit)}.`;

/** What a diff read shows. */
export type DiffContent =
  | { kind: "lines"; hunks: readonly Hunk[]; added: number; removed: number; linesOmitted: number }
  | {
      kind: "hidden";
      reason: "binary" | "too-large" | "not-utf8";
      added: number | null;
      removed: number | null;
    }
  | { kind: "renamed"; oldPath: string }
  | { kind: "no-change" };

export function diffContent(result: GitDiff): DiffContent {
  const { diff, shown, added, removed } = result;
  if (shown !== true) return { kind: "hidden", reason: shown, added, removed };
  const hunks = diff.hunks ?? [];
  if (hunks.length === 0) {
    return diff.oldPath === undefined
      ? { kind: "no-change" }
      : { kind: "renamed", oldPath: diff.oldPath };
  }
  return {
    kind: "lines",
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

/** "+12 −3", or null when a count is not known. */
export function lineCountsText(added: number | null, removed: number | null): string | null {
  return added === null || removed === null ? null : `+${grouped(added)} −${grouped(removed)}`;
}

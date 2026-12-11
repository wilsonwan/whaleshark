import {
  isGitPath,
  maxGitStatusEntries,
  maxGitStatusEntriesBytes,
  maxPathLength,
  type GitRepository,
  type GitStatusEntry,
  gitConflicts,
} from "@whaleshark/protocol";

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

function byGroupThenPath(a: Candidate, b: Candidate): number {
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
 * ended early: its last, unfinished record is left out and `complete` is false. Work is linear in
 * the output's size, and at most twice `maxGitStatusEntries` entries are held at once.
 */
export function parseStatus(output: Buffer, cut: boolean): ParsedStatus {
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
  const keep = (rank: number, path: Buffer, entry: (path: string) => GitStatusEntry) => {
    const text = decodePath(path);
    if (text === undefined) {
      status.unlisted++;
      return;
    }
    candidates.push({ group: rank, path, entry: entry(text) });
    if (candidates.length >= 2 * maxGitStatusEntries) {
      candidates.sort(byGroupThenPath);
      candidates = candidates.slice(0, maxGitStatusEntries);
      status.truncated = true;
    }
  };
  for (let record = nextRecord(); record !== undefined; record = nextRecord()) {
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
      const staged = stagedChanges[xy[0] ?? ""] ?? null;
      const unstaged = unstagedChanges[xy[1] ?? ""] ?? null;
      if (staged !== null) status.counts.staged++;
      if (unstaged !== null) status.counts.unstaged++;
      const old = oldPath === undefined ? undefined : decodePath(oldPath);
      if (oldPath !== undefined && old === undefined) {
        status.unlisted++;
        continue;
      }
      keep(staged === null ? group.changed : group.staged, path, (text) => ({
        kind: "changed",
        path: text,
        staged,
        unstaged,
        ...((staged === "renamed" || staged === "copied") && old !== undefined
          ? { oldPath: old }
          : {}),
        submodule,
      }));
    } else if (type === "u") {
      const path = afterFields(record, 10);
      if (path === undefined) continue;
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
      keep(group.untracked, file, (text) => ({ kind: "untracked", path: text, submodule: false }));
    }
  }
  if (upstream !== undefined) {
    status.upstream = aheadBehind
      ? { name: upstream, gone: false, ahead: aheadBehind[0], behind: aheadBehind[1] }
      : { name: upstream, gone: true, ahead: null, behind: null };
  }
  candidates.sort(byGroupThenPath);
  let bytes = 2;
  for (const candidate of candidates) {
    if (status.entries.length === maxGitStatusEntries) {
      status.truncated = true;
      break;
    }
    const size = Buffer.byteLength(JSON.stringify(candidate.entry)) + 1;
    if (bytes + size > maxGitStatusEntriesBytes) {
      status.truncated = true;
      break;
    }
    bytes += size;
    status.entries.push(candidate.entry);
  }
  return status;
}

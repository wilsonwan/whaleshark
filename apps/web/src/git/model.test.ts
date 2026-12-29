import { describe, expect, test } from "vite-plus/test";
import {
  branchLine,
  commitAvailability,
  committedText,
  diffContent,
  fetchAvailability,
  fileLists,
  nothingToCommit,
  listCount,
  listLabel,
  newBranchAvailability,
  noticeText,
  notices,
  pathsOf,
  pullAvailability,
  pulledText,
  pushAvailability,
  pushedText,
  rowName,
  upstreamLine,
  type Moment,
} from "./model";
import type { GitDiff, GitRepository, GitStatus, GitStatusEntry } from "./source";

const head = "0123456789abcdef0123456789abcdef01234567";

function repository(change: Partial<GitRepository> = {}): GitRepository {
  return {
    root: "/code/app",
    branch: "main",
    head,
    upstream: { name: "origin/main", gone: false, ahead: 0, behind: 0 },
    operation: null,
    entries: [],
    counts: { conflicted: 0, staged: 0, unstaged: 0, untracked: 0 },
    complete: true,
    truncated: false,
    unlisted: 0,
    ...change,
  };
}

const status = (change: Partial<GitRepository> = {}, folder = "/code/app"): GitStatus => ({
  folder,
  repository: repository(change),
});

const idle: Moment = { connected: true, running: false };

describe("branchLine", () => {
  test("names a branch, a detached HEAD by its first 7 characters, and a branch with no commit", () => {
    expect(branchLine(repository())).toEqual({ name: "main", note: null });
    expect(branchLine(repository({ branch: null }))).toEqual({
      name: "No branch · 0123456",
      note: null,
    });
    expect(branchLine(repository({ head: null }))).toEqual({
      name: "main",
      note: "No commits yet",
    });
  });
});

describe("upstreamLine", () => {
  test.each([
    [null, "No upstream"],
    [{ name: "origin/main", gone: false, ahead: 0, behind: 0 }, "origin/main, up to date"],
    [{ name: "origin/main", gone: false, ahead: 2, behind: 1 }, "origin/main, 2 ahead, 1 behind"],
    [{ name: "origin/main", gone: false, ahead: 2, behind: 0 }, "origin/main, 2 ahead"],
    [{ name: "origin/main", gone: false, ahead: 0, behind: 1 }, "origin/main, 1 behind"],
    [
      { name: "origin/main", gone: true, ahead: null, behind: null },
      "origin/main is gone from the remote",
    ],
  ] as const)("%j reads %s", (upstream, text) => {
    expect(upstreamLine(repository({ upstream }))).toBe(text);
  });
});

describe("fileLists", () => {
  const entries: GitStatusEntry[] = [
    { kind: "conflicted", path: "c.ts", conflict: "deleted-by-them", submodule: false },
    { kind: "changed", path: "a.ts", staged: "modified", unstaged: "modified", submodule: false },
    {
      kind: "changed",
      path: "new.ts",
      staged: "renamed",
      unstaged: null,
      oldPath: "old.ts",
      submodule: false,
    },
    { kind: "changed", path: "b.ts", staged: null, unstaged: "deleted", submodule: false },
    { kind: "changed", path: "t.ts", staged: "type-changed", unstaged: null, submodule: false },
    { kind: "untracked", path: "u.ts", submodule: false },
  ];
  const lists = fileLists(repository({ entries }));

  test("puts a file staged and changed again in both lists", () => {
    expect(lists.staged.map((row) => row.path)).toEqual(["a.ts", "new.ts", "t.ts"]);
    expect(lists.changes.map((row) => row.path)).toEqual(["a.ts", "b.ts", "u.ts"]);
    expect(lists.conflicts.map((row) => row.path)).toEqual(["c.ts"]);
    expect(lists.staged[0]!.key).not.toBe(lists.changes[0]!.key);
  });

  test("gives each row its letter and its words", () => {
    const letters = [...lists.conflicts, ...lists.staged, ...lists.changes].map(
      (row) => `${row.list} ${row.path} ${row.letter} ${row.words}`,
    );
    expect(letters).toEqual([
      "conflicts c.ts ! conflicted, deleted by them",
      "staged a.ts M modified",
      "staged new.ts R renamed",
      "staged t.ts T type changed",
      "changes a.ts M modified",
      "changes b.ts D deleted",
      "changes u.ts U untracked",
    ]);
    expect(lists.conflicts[0]!.tooltip).toBe("Conflicted: deleted by them");
  });

  test("keeps the old path of a rename and names it", () => {
    expect(lists.staged[1]!.oldPath).toBe("old.ts");
    expect(rowName(lists.staged[1]!)).toBe("new.ts, renamed from old.ts");
    expect(rowName(lists.changes[0]!)).toBe("a.ts, modified");
  });

  test("names a row with its hidden characters written out", () => {
    const [odd] = fileLists(
      repository({
        entries: [{ kind: "untracked", path: "a\nb‮c", submodule: false }],
      }),
    ).changes;
    expect(rowName(odd!)).toBe("a\\nb[U+202E]c, untracked");
  });
});

describe("counts", () => {
  test("come from the status's counts, grouped, with a plus when Git's output was cut short", () => {
    const counts = { conflicted: 1, staged: 2, unstaged: 3000, untracked: 2231 };
    expect(listCount(repository({ counts }), "conflicts")).toBe("1");
    expect(listCount(repository({ counts }), "staged")).toBe("2");
    expect(listCount(repository({ counts }), "changes")).toBe("5,231");
    expect(listCount(repository({ counts, complete: false }), "changes")).toBe("5,231+");
    expect(listLabel(repository({ counts, complete: false }), "staged")).toBe("Staged, 2+");
  });

  test("a status is clean when no file is counted or unlisted", () => {
    expect(nothingToCommit(repository())).toBe(true);
    expect(nothingToCommit(repository({ unlisted: 1 }))).toBe(false);
    expect(
      nothingToCommit(
        repository({ counts: { conflicted: 0, staged: 0, unstaged: 0, untracked: 1 } }),
      ),
    ).toBe(false);
  });
});

describe("notices", () => {
  test("say nothing for a quiet repository", () => {
    expect(notices(status(), false)).toEqual([]);
  });

  test("say the agent is working", () => {
    expect(notices(status(), true).map(noticeText)).toEqual([
      "The agent is working in this folder. Its changes show here when its turn ends, or when you refresh.",
    ]);
  });

  test("name the operation in progress", () => {
    const text = (operation: NonNullable<GitRepository["operation"]>) =>
      notices(status({ operation }), false).map(noticeText);
    expect(text("merge")).toEqual([
      "A merge is in progress. Commit, pull and push are off until it is finished in a terminal or by the agent.",
    ]);
    expect(text("cherry-pick")[0]).toMatch(/^A cherry-pick is in progress\./);
    expect(text("rebase")[0]).toMatch(/^A rebase is in progress\./);
  });

  test("say where the whole repository is when it is not the session's folder", () => {
    expect(notices(status({}, "/code/app/packages/web"), false).map(noticeText)).toEqual([
      "Showing the whole repository at /code/app.",
    ]);
  });

  test("give the listed and the total number of a truncated list", () => {
    const counts = { conflicted: 0, staged: 0, unstaged: 4231, untracked: 1000 };
    const entries = Array.from({ length: 1000 }, (_, index) => ({
      kind: "untracked" as const,
      path: `f${index}`,
      submodule: false,
    }));
    expect(notices(status({ truncated: true, counts, entries }), false).map(noticeText)).toEqual([
      "Showing 1,000 of 5,231 changed files.",
    ]);
    expect(
      notices(status({ truncated: true, complete: false, counts, entries }), false).map(noticeText),
    ).toEqual(["Showing 1,000 of 5,231+ changed files."]);
  });

  test("count the files whose names cannot be shown", () => {
    expect(notices(status({ unlisted: 3 }), false).map(noticeText)).toEqual([
      "3 files whose names are not UTF-8 are not shown. Stage all still takes them.",
    ]);
    expect(notices(status({ unlisted: 1 }), false).map(noticeText)).toEqual([
      "1 file whose name is not UTF-8 is not shown. Stage all still takes it.",
    ]);
  });

  test("a folder that is not a repository has only the agent's notice", () => {
    expect(notices({ folder: "/code", repository: null }, false)).toEqual([]);
  });
});

describe("what can be done", () => {
  const staged = { conflicted: 0, staged: 1, unstaged: 0, untracked: 0 };
  const reason = (availability: ReturnType<typeof fetchAvailability>) =>
    availability.enabled ? "enabled" : availability.reason;

  test("commit gives its first reason", () => {
    const commit = (change: Partial<GitRepository>, message: string, moment: Moment = idle) =>
      reason(commitAvailability(repository({ counts: staged, ...change }), message, moment));
    expect(commit({}, "Fix it")).toBe("enabled");
    expect(commit({}, "  \n ")).toBe("Write a commit message");
    expect(commit({ counts: { ...staged, staged: 0, unstaged: 2 } }, "Fix it")).toBe("enabled");
    expect(commit({ counts: { ...staged, staged: 0 } }, "Fix it")).toBe(
      "There are no changes to commit",
    );
    expect(commit({ counts: { ...staged, conflicted: 1 } }, "Fix it")).toBe(
      "Resolve the conflicts first",
    );
    expect(commit({ operation: "merge" }, "Fix it")).toBe("A merge is in progress");
    expect(commit({}, "Fix it", { connected: true, running: true })).toBe(
      "Another Git action is running",
    );
    expect(commit({}, "Fix it", { connected: false, running: false })).toBe("Not connected");
  });

  test("a commit on a new branch needs what a commit needs, a commit before it and a server that knows it", () => {
    const make = (
      change: Partial<GitRepository>,
      message = "Fix it",
      known = true,
      moment = idle,
    ) =>
      reason(
        newBranchAvailability(repository({ counts: staged, ...change }), message, moment, known),
      );
    expect(make({})).toBe("enabled");
    expect(make({ branch: null, upstream: null, noRemote: true })).toBe("enabled");
    expect(make({ head: null })).toBe("Make a commit first");
    expect(make({}, "Fix it", false)).toBe("Update the server to do this");
    expect(make({ head: null }, "Fix it", false)).toBe("Make a commit first");
    expect(make({ head: null }, " ", false)).toBe("Write a commit message");
    expect(make({ operation: "merge", head: null })).toBe("A merge is in progress");
    expect(make({}, "Fix it", true, { connected: false, running: false })).toBe("Not connected");
  });

  test("pull needs a branch, no operation and an upstream", () => {
    const pull = (change: Partial<GitRepository>, moment: Moment = idle) =>
      reason(pullAvailability(repository(change), moment));
    expect(pull({})).toBe("enabled");
    expect(pull({ upstream: null })).toBe("This branch has no upstream");
    expect(pull({ branch: null, upstream: null })).toBe("HEAD is detached");
    expect(pull({ operation: "rebase" })).toBe("A rebase is in progress");
    expect(pull({ upstream: null, noRemote: true })).toBe("This repository has no remote");
    expect(pull({ branch: null, noRemote: true })).toBe("HEAD is detached");
    expect(pull({}, { connected: true, running: true })).toBe("Another Git action is running");
    expect(pull({}, { connected: false, running: false })).toBe("Not connected");
  });

  test("push needs a branch, no operation, a remote and a commit, and not an upstream", () => {
    const push = (change: Partial<GitRepository>, moment: Moment = idle, creates = false) =>
      reason(pushAvailability(repository(change), moment, creates));
    expect(push({ upstream: null })).toBe("enabled");
    expect(push({ branch: null })).toBe("HEAD is detached");
    expect(push({ operation: "merge" })).toBe("A merge is in progress");
    expect(push({ head: null })).toBe("Make a commit first");
    expect(push({ noRemote: true, head: null })).toBe("This repository has no remote");
    expect(push({ noRemote: true }, idle, true)).toBe("enabled");
    expect(push({ noRemote: true, head: null }, idle, true)).toBe("Make a commit first");
    expect(push({ noRemote: true, operation: "merge" })).toBe("A merge is in progress");
    expect(push({}, { connected: true, running: true })).toBe("Another Git action is running");
  });

  test("fetch needs only a connection, no other action and a remote", () => {
    const fetch = (change: Partial<GitRepository>, moment: Moment = idle) =>
      reason(fetchAvailability(repository(change), moment));
    expect(fetch({ branch: null, operation: "merge", upstream: null })).toBe("enabled");
    expect(fetch({ noRemote: true })).toBe("This repository has no remote");
    expect(fetch({ noRemote: true }, { connected: true, running: true })).toBe(
      "Another Git action is running",
    );
    expect(fetch({ noRemote: true }, { connected: false, running: true })).toBe("Not connected");
  });
});

describe("results", () => {
  test("say what pull and push did", () => {
    const pull = (updated: boolean, newHead: string | null) =>
      pulledText({ updated, status: status({ head: newHead }) });
    expect(pull(true, "abcdef0123456789abcdef0123456789abcdef01")).toBe("Pulled to abcdef0.");
    expect(pull(false, head)).toBe("Already up to date.");
    expect(pulledText({ updated: true, status: null })).toBe("Pulled.");
    expect(pushedText({ status: null, remote: "origin", branch: "main" })).toBe(
      "Pushed main to origin/main.",
    );
    expect(committedText(head)).toBe("Committed 0123456.");
    expect(committedText(head, "add-\u202ethe-form")).toBe(
      "Committed 0123456 on add-[U+202E]the-form.",
    );
  });
});

describe("diffContent", () => {
  const modified = (shown: GitDiff["shown"], change: Partial<GitDiff> = {}): GitDiff => ({
    diff: {
      change: "modified",
      path: "a.ts",
      binary: shown !== true,
      ...(shown === true
        ? { hunks: [{ oldStart: 1, newStart: 1, lines: [{ kind: "added" as const, text: "x" }] }] }
        : {}),
      linesOmitted: 0,
    },
    shown,
    added: 1,
    removed: 0,
    ...change,
  });

  test("gives lines with their counts", () => {
    expect(diffContent(modified(true))).toMatchObject({ kind: "lines", added: 1, removed: 0 });
  });

  test("says why lines are not shown, with counts when known", () => {
    expect(diffContent(modified("binary", { added: null, removed: null }))).toEqual({
      kind: "hidden",
      reason: "binary",
      added: null,
      removed: null,
    });
    expect(diffContent(modified("too-large", { added: 12000, removed: 3 }))).toEqual({
      kind: "hidden",
      reason: "too-large",
      added: 12000,
      removed: 3,
    });
  });

  test("an added or deleted file with no lines is an empty file, not no change", () => {
    const none = modified(true, { added: 0, removed: 0 });
    for (const change of ["added", "deleted"] as const) {
      const empty = { ...none, diff: { ...none.diff, change, hunks: [] } };
      expect(diffContent(empty)).toEqual({ kind: "empty", change });
    }
  });

  test("a mode change is shown with and without line edits", () => {
    const file = modified(true);
    const mode = { before: "100644", after: "100755" };
    expect(diffContent({ ...file, mode })).toMatchObject({
      kind: "lines",
      mode: "This file can now be run.",
    });
    file.diff.hunks = [];
    expect(diffContent({ ...file, mode })).toEqual({
      kind: "mode",
      mode: "This file can now be run.",
    });
    expect(diffContent({ ...file, mode: { before: "100755", after: "100644" } }).mode).toBe(
      "This file can no longer be run.",
    );
  });

  test("a change with no hunks is no change, unless it is a rename", () => {
    const none = modified(true, { added: 0, removed: 0 });
    none.diff.hunks = [];
    expect(diffContent(none)).toEqual({ kind: "no-change" });
    const renamed = {
      ...none,
      diff: { ...none.diff, change: "renamed" as const, oldPath: "old.ts" },
    };
    expect(diffContent(renamed)).toEqual({ kind: "renamed", oldPath: "old.ts" });
  });
});

describe("pathsOf", () => {
  test("names both paths of a staged rename, and only its own path for a staged copy", () => {
    const lists = fileLists(
      repository({
        entries: [
          {
            kind: "changed",
            path: "b.ts",
            staged: "renamed",
            unstaged: null,
            oldPath: "a.ts",
            submodule: false,
          },
          {
            kind: "changed",
            path: "d.ts",
            staged: "copied",
            unstaged: null,
            oldPath: "c.ts",
            submodule: false,
          },
        ],
      }),
    );
    expect(lists.staged.map(pathsOf)).toEqual([["b.ts", "a.ts"], ["d.ts"]]);
  });
});

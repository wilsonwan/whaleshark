import { errorCode, gitDiffResultSchema, gitStatusResultSchema } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { appFailures, type Outcome } from "../sessions/project-actions";
import { createMockGitSource, type MockGitOptions } from "./mock-source";
import type { MockFile, MockRepositoryInit } from "./mock-repository";
import { sampleGitRepositories } from "./sample-repositories";
import type { GitStatus } from "./source";

const head = "1".repeat(40);

const files: MockFile[] = [
  { path: "a.txt", head: "1\n2\n3\n", index: "1\n2\n3\n", worktree: "1\n2\nthree\n" },
  { path: "b.txt", worktree: "new\n" },
  { path: "c.txt", head: "x\n", index: "y\n", worktree: "y\n" },
  { path: "d.txt", head: "1\n", index: "2\n", worktree: "3\n" },
  { path: "old.txt", head: "moved\n" },
  { path: "new.txt", index: "moved\n", worktree: "moved\n" },
];

function repository(change: MockRepositoryInit = {}): MockRepositoryInit {
  return {
    head,
    upstream: { name: "origin/main", ahead: 1, behind: 0 },
    files: files.map((file) => ({ ...file })),
    ...change,
  };
}

function make(change: MockRepositoryInit = {}, options: Partial<MockGitOptions> = {}) {
  return createMockGitSource({
    repositories: { s1: repository(change), s2: repository() },
    ...options,
  });
}

function value<T>(outcome: Outcome<T>): T {
  if (!outcome.ok) throw new Error(`Failed: ${outcome.failure.message}`);
  return outcome.value;
}

async function read(source = make()): Promise<NonNullable<GitStatus["repository"]>> {
  const { repository } = value(await source.status("s1"));
  if (!repository) throw new Error("No repository");
  return repository;
}

const entries = (status: NonNullable<GitStatus["repository"]>) =>
  status.entries.map((entry) => {
    if (entry.kind === "untracked") return `${entry.path} untracked`;
    if (entry.kind === "conflicted") return `${entry.path} ${entry.conflict}`;
    return `${entry.path} ${entry.staged ?? "-"}/${entry.unstaged ?? "-"}`;
  });

describe("status", () => {
  test("lists conflicted, then staged, then other changed, then untracked, with counts", async () => {
    const source = make({
      files: [...files, { path: "z.txt", head: "q\n", conflict: "both-modified", worktree: "r\n" }],
      operation: "merge",
    });
    expect(source.sample).toBe(true);
    const status = await read(source);
    expect(entries(status)).toEqual([
      "z.txt both-modified",
      "c.txt modified/-",
      "d.txt modified/modified",
      "new.txt renamed/-",
      "a.txt -/modified",
      "b.txt untracked",
    ]);
    expect(status.entries.find((entry) => entry.path === "new.txt")).toMatchObject({
      oldPath: "old.txt",
    });
    expect(status).toMatchObject({
      branch: "main",
      head,
      operation: "merge",
      upstream: { name: "origin/main", gone: false, ahead: 1, behind: 0 },
      counts: { conflicted: 1, staged: 3, unstaged: 2, untracked: 1 },
      complete: true,
      truncated: false,
      unlisted: 0,
    });
  });

  test("gives a status the protocol accepts, for a gone upstream and a detached head too", async () => {
    const source = make({ upstream: { name: "origin/main", gone: true }, branch: null });
    const status = value(await source.status("s1"));
    expect(gitStatusResultSchema.safeParse(status).success).toBe(true);
    expect(status.repository).toMatchObject({
      branch: null,
      upstream: { gone: true, ahead: null, behind: null },
    });
  });

  test("reports what a test says about the listing instead of its own counts", async () => {
    const status = await read(
      make({
        report: { truncated: true, complete: false, unlisted: 3, counts: { unstaged: 5231 } },
      }),
    );
    expect(status).toMatchObject({
      truncated: true,
      complete: false,
      unlisted: 3,
      counts: { unstaged: 5231, staged: 3 },
    });
  });

  test("a session with no repository is not found, and a folder outside one has no repository", async () => {
    const source = make();
    expect(await source.status("nobody")).toEqual({
      ok: false,
      failure: { message: "This session was not found.", code: errorCode.notFound },
    });
    const outside = createMockGitSource({ repositories: { s1: null } });
    expect(value(await outside.status("s1")).repository).toBeNull();
    expect(await outside.stage("s1", { all: true })).toMatchObject({
      ok: false,
      failure: { code: errorCode.notARepository },
    });
    expect(await outside.diff("s1", { path: "a", side: "staged" })).toMatchObject({
      ok: false,
      failure: { code: errorCode.notARepository },
    });
  });

  test("gives copies, so a caller cannot change the repository", async () => {
    const source = make();
    const first = value(await source.status("s1"));
    first.repository!.entries.length = 0;
    first.repository!.counts.staged = 99;
    expect(entries(await read(source))).toHaveLength(5);
    const init = repository();
    const own = createMockGitSource({ repositories: { s1: init } });
    init.files![0]!.worktree = "changed after\n";
    const lines = value(await own.diff("s1", { path: "a.txt", side: "unstaged" })).diff.hunks;
    expect(lines![0]!.lines.at(-1)).toEqual({ kind: "added", text: "three" });
  });
});

describe("stage and unstage", () => {
  test("stage takes paths from Changes and Untracked into Staged, and unstage gives them back", async () => {
    const source = make();
    const staged = value(await source.stage("s1", { paths: ["a.txt", "b.txt"] }));
    expect(entries(staged.status!.repository!)).toEqual([
      "a.txt modified/-",
      "b.txt added/-",
      "c.txt modified/-",
      "d.txt modified/modified",
      "new.txt renamed/-",
    ]);
    const unstaged = value(await source.unstage("s1", { paths: ["a.txt", "b.txt", "c.txt"] }));
    expect(entries(unstaged.status!.repository!)).toEqual([
      "d.txt modified/modified",
      "new.txt renamed/-",
      "a.txt -/modified",
      "c.txt -/modified",
      "b.txt untracked",
    ]);
  });

  test("a file staged and changed again leaves Changes when staged, and Staged when unstaged", async () => {
    const source = make();
    const staged = value(await source.stage("s1", { paths: ["d.txt"] }));
    expect(entries(staged.status!.repository!)).toContain("d.txt modified/-");
    const unstaged = value(await source.unstage("s1", { paths: ["d.txt"] }));
    expect(entries(unstaged.status!.repository!)).toContain("d.txt -/modified");
  });

  test("stage all and unstage all take every file", async () => {
    const source = make();
    const all = value(await source.stage("s1", { all: true })).status!.repository!;
    expect(all.counts).toMatchObject({ staged: 5, unstaged: 0, untracked: 0 });
    const none = value(await source.unstage("s1", { all: true })).status!.repository!;
    expect(none.counts).toMatchObject({ staged: 0, unstaged: 4, untracked: 2 });
    expect(entries(none)).toContain("new.txt untracked");
    expect(entries(none)).toContain("old.txt -/deleted");
  });

  test("a rename is unstaged by both paths, and by the new path alone it leaves the deletion staged", async () => {
    const alone = make();
    const half = value(await alone.unstage("s1", { paths: ["new.txt"] })).status!.repository!;
    expect(entries(half)).toContain("new.txt untracked");
    expect(entries(half)).toContain("old.txt deleted/-");
    const both = make();
    const whole = value(await both.unstage("s1", { paths: ["new.txt", "old.txt"] })).status!
      .repository!;
    expect(entries(whole)).toContain("new.txt untracked");
    expect(entries(whole)).toContain("old.txt -/deleted");
    expect(entries(whole).some((line) => line.startsWith("new.txt renamed"))).toBe(false);
  });

  test("staging a conflicted file resolves it, even while the merge goes on", async () => {
    const source = make({
      files: [{ path: "z.txt", head: "q\n", conflict: "both-modified", worktree: "r\n" }],
      operation: "merge",
    });
    const status = value(await source.stage("s1", { paths: ["z.txt"] })).status!.repository!;
    expect(entries(status)).toEqual(["z.txt modified/-"]);
    expect(status).toMatchObject({ operation: "merge", counts: { conflicted: 0, staged: 1 } });
  });

  test("a path Git does not know, or a folder that holds a change, is refused and nothing is staged", async () => {
    const source = make({
      files: [...files, { path: "dir/inner.txt", worktree: "in\n" }],
    });
    expect(await source.stage("s1", { paths: ["b.txt", "missing.txt"] })).toMatchObject({
      ok: false,
      failure: { code: errorCode.gitFailed },
    });
    expect(await source.stage("s1", { paths: ["b.txt", "dir"] })).toEqual({
      ok: false,
      failure: {
        code: errorCode.notFound,
        message: "A path names a folder. Name each file in it instead.",
      },
    });
    expect((await read(source)).counts).toMatchObject({ staged: 3, untracked: 2 });
  });

  test("a write can answer with no status, as the server does when it could not read it", async () => {
    const source = make();
    source.omitStatusAfterWrites(true);
    expect(value(await source.stage("s1", { all: true }))).toEqual({ status: null });
    source.omitStatusAfterWrites(false);
    expect(value(await source.stage("s1", { all: true })).status).not.toBeNull();
  });
});

describe("commit", () => {
  test("commits what is staged, moves the head and counts one more ahead", async () => {
    const source = make();
    const result = value(await source.commit("s1", "  Add notes  "));
    expect(result.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(result.commit).not.toBe(head);
    const status = result.status!.repository!;
    expect(status.head).toBe(result.commit);
    expect(status.upstream).toMatchObject({ ahead: 2, behind: 0 });
    expect(entries(status)).toEqual(["a.txt -/modified", "d.txt -/modified", "b.txt untracked"]);
    expect(status.counts).toMatchObject({ staged: 0 });
  });

  test("the commit's changes are what the HEAD holds afterwards", async () => {
    const source = make();
    value(await source.commit("s1", "Message"));
    const diff = value(await source.diff("s1", { path: "c.txt", side: "unstaged" }));
    expect(diff.diff.hunks).toEqual([]);
    const staged = value(await source.diff("s1", { path: "c.txt", side: "staged" }));
    expect(staged).toMatchObject({ shown: true, added: 0, removed: 0 });
  });

  test("two commits give two ids", async () => {
    const source = make();
    const first = value(await source.commit("s1", "One")).commit;
    value(await source.stage("s1", { all: true }));
    const second = value(await source.commit("s1", "One")).commit;
    expect(second).not.toBe(first);
  });

  test("refuses a blank message, nothing staged, conflicts and an operation with the server's words", async () => {
    const refused = async (change: MockRepositoryInit, message: string) => {
      const source = make(change);
      const before = await source.status("s1");
      const outcome = await source.commit("s1", message);
      expect(await source.status("s1")).toEqual(before);
      return outcome;
    };
    expect(await refused({}, "  \n ")).toEqual({
      ok: false,
      failure: { code: errorCode.invalidParams, message: "Write a commit message first." },
    });
    expect(await refused({ files: [files[1]!] }, "Message")).toEqual({
      ok: false,
      failure: {
        code: errorCode.nothingToCommit,
        message: "Nothing is staged. Stage files first.",
      },
    });
    expect(
      await refused(
        { files: [files[2]!, { path: "z.txt", head: "q\n", conflict: "both-added" }] },
        "Message",
      ),
    ).toEqual({
      ok: false,
      failure: {
        code: errorCode.operationInProgress,
        message: "Some files are in conflict. Resolve and stage them first.",
      },
    });
    expect(await refused({ operation: "rebase" }, "Message")).toEqual({
      ok: false,
      failure: {
        code: errorCode.operationInProgress,
        message:
          "A rebase is in progress, so this is not done here. Finish or abort it in a terminal, or ask the agent to.",
      },
    });
  });

  test("commits on a branch with no commit yet and no upstream", async () => {
    const source = make({
      head: null,
      upstream: null,
      files: [{ path: "a.txt", worktree: "a\n" }],
    });
    value(await source.stage("s1", { all: true }));
    const result = value(await source.commit("s1", "First"));
    expect(result.status!.repository).toMatchObject({ head: result.commit, upstream: null });
  });
});

describe("fetch, pull and push", () => {
  test("fetch shows the remote's extra commits as behind, and pull fast-forwards to them", async () => {
    const source = make({ upstream: { name: "origin/main", ahead: 0, behind: 0 }, unfetched: 2 });
    const fetched = value(await source.fetch("s1")).status!.repository!;
    expect(fetched.upstream).toMatchObject({ ahead: 0, behind: 2 });
    expect(fetched.head).toBe(head);
    const pulled = value(await source.pull("s1"));
    expect(pulled.updated).toBe(true);
    expect(pulled.status!.repository!.upstream).toMatchObject({ ahead: 0, behind: 0 });
    expect(pulled.status!.repository!.head).not.toBe(head);
  });

  test("pull brings the remote's commits itself, and with none says nothing moved", async () => {
    const behind = make({ upstream: { name: "origin/main", ahead: 0, behind: 0 }, unfetched: 1 });
    expect(value(await behind.pull("s1")).updated).toBe(true);
    const current = make();
    const result = value(await current.pull("s1"));
    expect(result).toMatchObject({ updated: false });
    expect(result.status!.repository!.head).toBe(head);
  });

  test("pull on a diverged branch is refused, and the remote's commits are fetched", async () => {
    const source = make({ upstream: { name: "origin/main", ahead: 1, behind: 0 }, unfetched: 2 });
    const outcome = await source.pull("s1");
    expect(outcome).toMatchObject({ ok: false, failure: { code: errorCode.diverged } });
    expect((await read(source)).upstream).toMatchObject({ ahead: 1, behind: 2 });
  });

  test("push sends the branch: nothing is ahead afterwards, and it reports the remote and branch", async () => {
    const source = make();
    const result = value(await source.push("s1"));
    expect(result).toMatchObject({ remote: "origin", branch: "main" });
    expect(result.status!.repository!.upstream).toMatchObject({ ahead: 0, behind: 0 });
  });

  test("push sets a missing upstream", async () => {
    const source = make({ upstream: null, branch: "topic" });
    const result = value(await source.push("s1"));
    expect(result).toMatchObject({ remote: "origin", branch: "topic" });
    expect(result.status!.repository!.upstream).toEqual({
      name: "origin/topic",
      gone: false,
      ahead: 0,
      behind: 0,
    });
  });

  test("push is rejected when the remote has commits the branch lacks", async () => {
    const source = make({ unfetched: 1 });
    expect(await source.push("s1")).toMatchObject({
      ok: false,
      failure: {
        code: errorCode.rejected,
        message:
          "The remote has commits this branch does not, so it refused the push. Pull first, then push again.",
      },
    });
  });

  test("pull and push with no upstream or a detached head give the server's codes and messages", async () => {
    const noUpstream = make({ upstream: null });
    expect(await noUpstream.pull("s1")).toEqual({
      ok: false,
      failure: {
        code: errorCode.noUpstream,
        message: "This branch has no upstream, so there is nothing to pull. Push it first.",
      },
    });
    const detached = make({ branch: null });
    const message = "HEAD is not on a branch, so there is nothing to pull or push.";
    for (const action of ["pull", "push"] as const) {
      expect(await detached[action]("s1")).toEqual({
        ok: false,
        failure: { code: errorCode.noBranch, message },
      });
    }
  });

  test("a merge in progress refuses pull and push, and no remote refuses fetch and push", async () => {
    const merging = make({ operation: "merge" });
    for (const action of ["pull", "push"] as const) {
      expect(await merging[action]("s1")).toMatchObject({
        ok: false,
        failure: {
          code: errorCode.operationInProgress,
          message:
            "A merge is in progress, so this is not done here. Finish or abort it in a terminal, or ask the agent to.",
        },
      });
    }
    const alone = make({ remote: null });
    for (const action of ["fetch", "push"] as const) {
      expect(await alone[action]("s1")).toEqual({
        ok: false,
        failure: { code: errorCode.noRemote, message: "This repository has no remote." },
      });
    }
  });
});

describe("diff", () => {
  test("a changed file gives its lines as hunks, with their counts, for each side", async () => {
    const source = make();
    const unstaged = value(await source.diff("s1", { path: "a.txt", side: "unstaged" }));
    expect(unstaged).toEqual({
      diff: {
        change: "modified",
        path: "a.txt",
        binary: false,
        hunks: [
          {
            oldStart: 1,
            newStart: 1,
            lines: [
              { kind: "context", text: "1" },
              { kind: "context", text: "2" },
              { kind: "removed", text: "3" },
              { kind: "added", text: "three" },
            ],
          },
        ],
        linesOmitted: 0,
      },
      shown: true,
      added: 1,
      removed: 1,
    });
    const staged = value(await source.diff("s1", { path: "c.txt", side: "staged" }));
    expect(staged).toMatchObject({ shown: true, added: 1, removed: 1 });
    expect(staged.diff.hunks).toEqual([
      {
        oldStart: 1,
        newStart: 1,
        lines: [
          { kind: "removed", text: "x" },
          { kind: "added", text: "y" },
        ],
      },
    ]);
  });

  test("a file staged and changed again shows each step on its own side", async () => {
    const source = make();
    const staged = value(await source.diff("s1", { path: "d.txt", side: "staged" }));
    const unstaged = value(await source.diff("s1", { path: "d.txt", side: "unstaged" }));
    expect(staged.diff.hunks![0]!.lines).toEqual([
      { kind: "removed", text: "1" },
      { kind: "added", text: "2" },
    ]);
    expect(unstaged.diff.hunks![0]!.lines).toEqual([
      { kind: "removed", text: "2" },
      { kind: "added", text: "3" },
    ]);
  });

  test("an untracked file is all added, and an added or deleted one says so", async () => {
    const source = make({
      files: [
        ...files,
        { path: "gone.txt", head: "bye\n", index: "bye\n" },
        { path: "fresh.txt", index: "hi\n", worktree: "hi\n" },
      ],
    });
    const untracked = value(await source.diff("s1", { path: "b.txt", side: "unstaged" }));
    expect(untracked).toMatchObject({
      diff: {
        change: "added",
        hunks: [{ oldStart: 0, newStart: 1, lines: [{ kind: "added", text: "new" }] }],
      },
      added: 1,
      removed: 0,
    });
    const deleted = value(await source.diff("s1", { path: "gone.txt", side: "unstaged" }));
    expect(deleted).toMatchObject({
      diff: { change: "deleted", hunks: [{ oldStart: 1, newStart: 0 }] },
      added: 0,
      removed: 1,
    });
    const added = value(await source.diff("s1", { path: "fresh.txt", side: "staged" }));
    expect(added.diff.change).toBe("added");
  });

  test("a staged rename gives both paths and no lines, and needs its old path", async () => {
    const source = make();
    const renamed = value(
      await source.diff("s1", { path: "new.txt", oldPath: "old.txt", side: "staged" }),
    );
    expect(renamed).toEqual({
      diff: {
        change: "renamed",
        path: "new.txt",
        oldPath: "old.txt",
        binary: false,
        hunks: [],
        linesOmitted: 0,
      },
      shown: true,
      added: 0,
      removed: 0,
    });
  });

  test("a file the lines of which are not shown says why, with the counts it has", async () => {
    const source = make({
      files: [
        {
          path: "p.bin",
          head: { hidden: "binary", revision: "1" },
          worktree: { hidden: "binary", revision: "2" },
          index: { hidden: "binary", revision: "1" },
        },
        {
          path: "big.json",
          index: "{}\n",
          worktree: { hidden: "too-large", added: 40000, removed: 2 },
        },
        { path: "big.sql", worktree: { hidden: "too-large", added: null, removed: null } },
        {
          path: "latin.txt",
          index: "x\n",
          worktree: { hidden: "not-utf8", added: 3, removed: 1 },
        },
      ],
    });
    const request = (path: string) => source.diff("s1", { path, side: "unstaged" });
    expect(value(await request("p.bin"))).toEqual({
      diff: { change: "modified", path: "p.bin", binary: true, linesOmitted: 0 },
      shown: "binary",
      added: null,
      removed: null,
    });
    expect(value(await request("big.json"))).toMatchObject({
      diff: { binary: true },
      shown: "too-large",
      added: 40000,
      removed: 2,
    });
    expect(value(await request("big.sql"))).toMatchObject({
      diff: { change: "added", binary: true },
      shown: "too-large",
      added: null,
      removed: null,
    });
    expect(value(await request("latin.txt"))).toMatchObject({
      shown: "not-utf8",
      added: 3,
      removed: 1,
    });
  });

  test("a path with no change on that side has no hunks and counts of 0", async () => {
    const source = make();
    for (const request of [
      { path: "a.txt", side: "staged" },
      { path: "c.txt", side: "unstaged" },
      { path: "nothing.txt", side: "unstaged" },
    ] as const) {
      expect(value(await source.diff("s1", request))).toEqual({
        diff: { change: "modified", path: request.path, binary: false, hunks: [], linesOmitted: 0 },
        shown: true,
        added: 0,
        removed: 0,
      });
    }
  });

  test("a conflicted file has no staged lines, and its working lines against the HEAD", async () => {
    const source = make({
      files: [{ path: "z.txt", head: "q\n", worktree: "<<<<<<<\nq\n", conflict: "both-modified" }],
    });
    expect(value(await source.diff("s1", { path: "z.txt", side: "staged" })).diff.hunks).toEqual(
      [],
    );
    expect(value(await source.diff("s1", { path: "z.txt", side: "unstaged" }))).toMatchObject({
      shown: true,
      added: 1,
      removed: 0,
    });
  });
});

describe("failures a test asks for", () => {
  const failure = {
    code: errorCode.gitBusy,
    message: "Another Git action is running in this folder.",
  };

  test("an action gives the failure, and changes nothing", async () => {
    const source = make({}, { failures: [{ action: "commit", ...failure }] });
    expect(await source.commit("s1", "Message")).toEqual({ ok: false, failure });
    expect((await read(source)).counts.staged).toBe(3);
    expect(value(await source.stage("s1", { all: true }))).toBeTruthy();
  });

  test("a failure for a session leaves the others alone, and a one-off is used once", async () => {
    const source = make(
      {},
      { failures: [{ action: "push", session: "s2", ...failure, once: true }] },
    );
    expect(await source.push("s1")).toMatchObject({ ok: true });
    expect(await source.push("s2")).toEqual({ ok: false, failure });
    expect(await source.push("s2")).toMatchObject({ ok: true });
  });

  test("a failure added later can be taken away", async () => {
    const source = make();
    const remove = source.fail({ action: "status", ...failure });
    expect(await source.status("s1")).toEqual({ ok: false, failure });
    remove();
    expect(await source.status("s1")).toMatchObject({ ok: true });
  });
});

describe("held calls", () => {
  test("wait until released, in any order, and act only when released", async () => {
    const source = make({}, { hold: true });
    const first = source.stage("s1", { paths: ["b.txt"] });
    const second = source.commit("s1", "Message");
    const third = source.status("s1");
    const settled = vi.fn();
    void Promise.all([first, second, third]).then(settled);
    expect(source.pending().map((call) => call.action)).toEqual(["stage", "commit", "status"]);
    source.setHold(false);
    expect((await source.status("s1")).ok).toBe(true);
    expect((await read(source)).counts.staged).toBe(3);
    const [stage, commit, status] = source.pending();
    commit!.release();
    expect(value(await second).commit).toMatch(/^[0-9a-f]{40}$/);
    stage!.release();
    expect(value(await first).status!.repository!.counts).toMatchObject({
      staged: 1,
      untracked: 0,
    });
    status!.release();
    expect(value(await third).repository).not.toBeNull();
    expect(source.pending()).toEqual([]);
    await Promise.resolve();
    expect(settled).toHaveBeenCalled();
  });

  test("releasing a call twice does not release another", async () => {
    const source = make({}, { hold: true });
    void source.stage("s1", { all: true });
    const [stage] = source.pending();
    stage!.release();
    void source.status("s1");
    void source.fetch("s1");
    stage!.release();
    expect(source.pending().map((call) => call.action)).toEqual(["status", "fetch"]);
  });

  test("hold only the actions named", async () => {
    const source = make({}, { hold: ["push"] });
    expect((await source.status("s1")).ok).toBe(true);
    const pushing = source.push("s1");
    expect(source.pending()).toMatchObject([{ action: "push", session: "s1", params: {} }]);
    source.pending()[0]!.release();
    expect(value(await pushing)).toMatchObject({ remote: "origin" });
  });
});

describe("calls and connection", () => {
  test("records every call with its session and params", async () => {
    const source = make();
    await source.status("s1");
    await source.diff("s2", { path: "a.txt", side: "unstaged" });
    await source.stage("s1", { paths: ["a.txt"] });
    await source.unstage("s1", { all: true });
    await source.commit("s1", "Message");
    await source.fetch("s2");
    await source.pull("s2");
    await source.push("s1");
    expect(source.calls).toEqual([
      { action: "status", session: "s1", params: {} },
      { action: "diff", session: "s2", params: { path: "a.txt", side: "unstaged" } },
      { action: "stage", session: "s1", params: { paths: ["a.txt"] } },
      { action: "unstage", session: "s1", params: { all: true } },
      { action: "commit", session: "s1", params: { message: "Message" } },
      { action: "fetch", session: "s2", params: {} },
      { action: "pull", session: "s2", params: {} },
      { action: "push", session: "s1", params: {} },
    ]);
  });

  test("is connected on connection 1 until a test changes it, and reconnecting gives a new number", () => {
    const source = make();
    const listener = vi.fn();
    source.subscribeConnection(listener);
    expect(source.connection()).toBe(1);
    source.setConnected(true);
    expect(listener).not.toHaveBeenCalled();
    source.setConnected(false);
    expect(source.connection()).toBeNull();
    source.setConnected(true);
    expect(source.connection()).toBe(2);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(make({}, { connected: false }).connection()).toBeNull();
  });

  test("while not connected every action fails without a code, and a held one is lost", async () => {
    const source = make({}, { hold: true });
    const held = source.push("s1");
    source.setConnected(false);
    expect(await held).toEqual({ ok: false, failure: { message: appFailures.connection_lost } });
    expect(source.pending()).toEqual([]);
    expect(await source.commit("s1", "Message")).toEqual({
      ok: false,
      failure: { message: appFailures.not_connected },
    });
    expect(source.pending()).toEqual([]);
    expect(source.calls.map((call) => call.action)).toEqual(["push", "commit"]);
    source.setConnected(true);
    source.setHold(false);
    expect((await read(source)).upstream).toMatchObject({ ahead: 1 });
  });

  test("a test can change a session's repository as an agent would", async () => {
    const source = make();
    source.edit("s1", (state) => {
      state.files.push({ path: "agent.txt", worktree: "made\n" });
      state.operation = "rebase";
    });
    const status = await read(source);
    expect(entries(status)).toContain("agent.txt untracked");
    expect(status.operation).toBe("rebase");
    expect(() => source.edit("nobody", () => {})).toThrow();
  });
});

describe("the sample repositories", () => {
  const ids = ["s01", "s02", "s03"];
  const source = createMockGitSource({ repositories: sampleGitRepositories(ids) });

  test("each is on main with its upstream one commit ahead, and the first is mid-merge with conflicts", async () => {
    const [first, second] = await Promise.all(ids.map((id) => source.status(id))).then((all) =>
      all.map((outcome) => value(outcome).repository!),
    );
    for (const status of [first!, second!]) {
      expect(status).toMatchObject({
        branch: "main",
        upstream: { name: "origin/main", gone: false, ahead: 1, behind: 0 },
      });
    }
    expect(first).toMatchObject({ operation: "merge", counts: { conflicted: 2 } });
    expect(second).toMatchObject({ operation: null, counts: { conflicted: 0 } });
  });

  test("each holds staged, changed and untracked files, a rename, and a file in both lists", async () => {
    const status = value(await source.status("s02")).repository!;
    expect(entries(status)).toEqual([
      "assets/banner.png modified/-",
      "docs/guide.md modified/-",
      "src/app.ts modified/modified",
      "src/legacy.ts deleted/-",
      "src/session-name.ts renamed/-",
      "src/status.ts added/-",
      "assets/logo.png -/modified",
      "data/export.json -/modified",
      "data/notes.txt -/modified",
      "package.json -/modified",
      "src/theme.css -/deleted",
      "assets/icon.png untracked",
      "data/dump.sql untracked",
      "scripts/new-script.ts untracked",
    ]);
    expect(status.counts).toEqual({ conflicted: 0, staged: 6, unstaged: 6, untracked: 3 });
  });

  test("every status and every diff of each session is one the protocol accepts", async () => {
    for (const id of ids) {
      const status = value(await source.status(id));
      expect(gitStatusResultSchema.safeParse(status).success).toBe(true);
      for (const entry of status.repository!.entries) {
        for (const side of ["staged", "unstaged"] as const) {
          const oldPath = entry.kind === "changed" ? entry.oldPath : undefined;
          const diff = value(
            await source.diff(id, {
              path: entry.path,
              ...(oldPath === undefined || side === "unstaged" ? {} : { oldPath }),
              side,
            }),
          );
          expect(gitDiffResultSchema.safeParse(diff).success, `${entry.path} ${side}`).toBe(true);
        }
      }
    }
  });

  test("the diffs include each kind", async () => {
    const shown = async (path: string, side: "staged" | "unstaged") =>
      value(await source.diff("s02", { path, side })).shown;
    expect(await shown("src/app.ts", "unstaged")).toBe(true);
    expect(await shown("assets/logo.png", "unstaged")).toBe("binary");
    expect(await shown("data/export.json", "unstaged")).toBe("too-large");
    expect(await shown("data/dump.sql", "unstaged")).toBe("too-large");
    expect(await shown("data/notes.txt", "unstaged")).toBe("not-utf8");
    expect(
      value(await source.diff("s02", { path: "data/dump.sql", side: "unstaged" })),
    ).toMatchObject({
      added: null,
      removed: null,
    });
    expect(
      value(await source.diff("s02", { path: "data/export.json", side: "unstaged" })),
    ).toMatchObject({
      added: 12000,
      removed: 3000,
    });
  });

  test("a session of the sample can be committed, pushed and pulled", async () => {
    const own = createMockGitSource({ repositories: sampleGitRepositories(["s01", "s02"]) });
    const committed = value(await own.commit("s02", "Sample commit"));
    expect(committed.status!.repository!.upstream).toMatchObject({ ahead: 2 });
    expect(value(await own.push("s02")).branch).toBe("main");
    expect(value(await own.pull("s02")).updated).toBe(false);
    expect(await own.commit("s01", "Blocked")).toMatchObject({
      ok: false,
      failure: { code: errorCode.operationInProgress },
    });
  });
});

describe("sample pull requests", () => {
  const fields = { title: "My change", body: "Details", draft: true };
  test("the sample covers the five starting points and reports Publish and Refresh to the directory", async () => {
    const onPullRequest = vi.fn();
    const source = createMockGitSource({
      repositories: sampleGitRepositories(["a", "b", "c", "d", "e"]),
      onPullRequest,
    });
    const get = async (id: string) => value(await source.getPullRequest(id));
    expect((await get("a")).pullRequest?.checks.summary).toBe("pending");
    expect((await get("b")).pullRequest).toBeNull();
    expect((await get("c")).pullRequest?.checks.summary).toBe("failed");
    expect((await get("d")).pullRequest?.state).toBe("merged");
    expect((await get("e")).repository).toBeNull();
    expect(value(await source.refreshPullRequest("a")).pullRequest?.checks.summary).toBe("pending");
    expect(value(await source.refreshPullRequest("a", true)).pullRequest?.checks.summary).toBe(
      "passed",
    );
    expect(onPullRequest).toHaveBeenLastCalledWith(
      "a",
      expect.objectContaining({ checks: "passed", pending: 0 }),
      { forge: "github", owner: "sample", name: "whaleshark" },
    );
    const result = value(
      await source.publish("b", { ...fields, commit: { message: "Save", all: false } }),
    );
    expect(result).toMatchObject({
      created: true,
      commit: expect.any(String),
      pullRequest: { title: fields.title, state: "draft" },
    });
    expect((await get("b")).pullRequest).toEqual(result.pullRequest);
    expect(onPullRequest).toHaveBeenLastCalledWith(
      "b",
      expect.objectContaining({ state: "draft", number: result.pullRequest.number }),
      { forge: "github", owner: "sample", name: "whaleshark" },
    );
    expect(value(await source.publish("b", { ...fields, title: "Other" }))).toMatchObject({
      created: false,
      pullRequest: { title: fields.title },
    });
  });
  test("tests can hold and fail each action", async () => {
    const source = make({}, { hold: true });
    const answers = [
      source.account(),
      source.getPullRequest("s1"),
      source.refreshPullRequest("s1"),
      source.publish("s1", fields),
    ];
    expect(source.pending().map((call) => call.action)).toEqual([
      "account",
      "getPullRequest",
      "refreshPullRequest",
      "publish",
    ]);
    for (const call of source.pending()) {
      source.fail({ action: call.action, code: "failure", message: "Try later" });
      call.release();
    }
    for (const answer of answers)
      expect(await answer).toEqual({
        ok: false,
        failure: { code: "failure", message: "Try later" },
      });
  });
});

test("the sample summary caps pending and failed separately at 99,999", async () => {
  const repositories = sampleGitRepositories(["s1"]);
  const counts = repositories.s1!.pullRequest!.checks.counts;
  counts.pending = 99_999;
  counts.failed = 100_000;
  const onPullRequest = vi.fn();
  const git = createMockGitSource({ repositories, onPullRequest });
  expect(onPullRequest).toHaveBeenCalledWith(
    "s1",
    expect.objectContaining({ pending: 99_999, failed: 99_999 }),
    { forge: "github", owner: "sample", name: "whaleshark" },
  );
  git.edit("s1", (repo) => {
    const checks = repo.pullRequest!.checks;
    checks.summary = "failed";
    checks.counts.failed = 99_998;
    checks.counts.pending = 100_000;
  });
  await git.refreshPullRequest("s1", true);
  expect(onPullRequest).toHaveBeenLastCalledWith(
    "s1",
    expect.objectContaining({ pending: 99_999, failed: 99_998 }),
    { forge: "github", owner: "sample", name: "whaleshark" },
  );
});

test("suggestions use the mock's sample, overrides, failures and held calls", async () => {
  const params = { base: "dev", includeChanges: true };
  const git = make();
  expect(value(await git.generate("s1", params))).toEqual({
    title: "Update the project",
    body: "Revise the examples and their tests.",
    base: "dev",
    generated: true,
    cut: false,
  });
  expect(git.calls).toStrictEqual([{ action: "generate", session: "s1", params }]);
  const failure = { code: "unsupported", message: "No suggestion." };
  git.fail({ action: "generate", ...failure, once: true });
  expect(await git.generate("s1", params)).toEqual({ ok: false, failure });
  git.setHold(["generate"]);
  const done = vi.fn();
  void git.generate("s1", params).then(done);
  await Promise.resolve();
  expect(done).not.toHaveBeenCalled();
  expect(git.pending()).toMatchObject([{ action: "generate", session: "s1", params }]);
  const suggestion = { title: "Plain", body: "", base: "main", generated: false, cut: true };
  expect(value(await make({}, { suggestion }).generate("s1", { includeChanges: false }))).toEqual(
    suggestion,
  );
});

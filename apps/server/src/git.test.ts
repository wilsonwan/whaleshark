import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  encodeMessage,
  errorCode,
  maxFrameLength,
  methods,
  type GitStatusEntry,
} from "@whaleshark/protocol";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { GitReader, maxDiffAnswerBytes } from "./git.ts";
import { gitRunner, type RunGit } from "./git-run.ts";
import { GitTargets } from "./git-target.ts";
import {
  commitAll,
  git,
  gitExitCode,
  initRepository,
  pathWith,
  shell,
  testGitEnvironment,
  write,
  writeGitWrapper,
  type GitEnvironment,
} from "./git-test-support.ts";
import { MethodError } from "./method-error.ts";
import { TestClock } from "./test-sessions.ts";
import { systemSessionClock } from "./timeline.ts";
import { memoryDatabase } from "./test-connection.ts";

vi.setConfig({ testTimeout: 120_000 });

let root: string;
let env: GitEnvironment;
let repo: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "ws-")));
  env = testGitEnvironment(root);
  repo = join(root, "repo");
  initRepository(env, repo);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

interface HarnessOptions {
  clock?: TestClock;
  environment?: GitEnvironment;
  wrap?: (run: RunGit) => RunGit;
}

type Side = "staged" | "unstaged";

const db = memoryDatabase();
const sharedRun = gitRunner({ environment: () => Promise.resolve(env), clock: systemSessionClock });

function projectId(folder: string): string {
  const found = db.prepare("SELECT id FROM projects WHERE path = ?").get(folder) as
    | { id: string }
    | undefined;
  if (found !== undefined) return found.id;
  const id = randomUUID();
  db.prepare("INSERT INTO projects (id, name, path) VALUES (?, 'Project', ?)").run(id, folder);
  return id;
}

function open(path = repo, options: HarnessOptions = {}) {
  const paths = new Map<string, string>();
  const logs: string[] = [];
  const { environment } = options;
  const run =
    environment === undefined && options.clock === undefined
      ? sharedRun
      : gitRunner({
          environment: () => Promise.resolve(environment ?? env),
          clock: options.clock ?? systemSessionClock,
        });
  const reader = new GitReader({
    runGit: options.wrap?.(run) ?? run,
    clock: options.clock ?? systemSessionClock,
    targets: new GitTargets({
      db,
      projects: {
        get: (id) => {
          const found = paths.get(id);
          return found === undefined ? undefined : { id, name: "Project", path: found };
        },
      },
    }),
    log: (line) => logs.push(line),
  });
  const projectFor = (folder: string): string => {
    const id = projectId(folder);
    paths.set(id, folder);
    return id;
  };
  const project = projectFor(path);
  const sessionIn = (id: string): string => {
    const session = randomUUID();
    db.prepare(
      "INSERT INTO sessions (id, project_id, agent, title, state, created, last_activity, seq) VALUES (?, ?, 'fake', 'Session', 'idle', 0, 0, 0)",
    ).run(session, id);
    return session;
  };
  const status = async (target: { project: string } | { session: string } = { project }) => {
    const result = await reader.status({ target });
    methods["git.status"].result.parse(result);
    return result;
  };
  const repository = async () => {
    const { repository: found } = await status();
    if (found === null) throw new Error("The folder is not in a repository");
    return found;
  };
  const diff = async (
    file: string,
    side: Side,
    oldPath?: string,
    target: { project: string } | { session: string } = { project },
  ) => {
    const result = await reader.diff({
      target,
      path: file,
      side,
      ...(oldPath === undefined ? {} : { oldPath }),
    } as Parameters<GitReader["diff"]>[0]);
    methods["git.diff"].result.parse(result);
    return result;
  };
  return { reader, logs, project, projectFor, sessionIn, status, repository, diff };
}

async function failure(promise: Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof MethodError) return { code: error.code, message: error.message };
    throw error;
  }
  throw new Error("The call did not fail");
}

const MiB = 1024 * 1024;

const context = (text: string) => ({ kind: "context", text });
const added = (text: string) => ({ kind: "added", text });
const removed = (text: string) => ({ kind: "removed", text });
const numbered = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => `${prefix}${index + 1}\n`).join("");

function paths(entries: readonly GitStatusEntry[]): string[] {
  return entries.map((entry) => entry.path);
}

function conflict(left: string, right: string): void {
  write(repo, "x.txt", "base\n");
  commitAll(env, repo, "base");
  git(env, repo, "checkout", "-q", "-b", "other");
  write(repo, "x.txt", `${right}\n`);
  commitAll(env, repo, "other");
  git(env, repo, "checkout", "-q", "main");
  write(repo, "x.txt", `${left}\n`);
  commitAll(env, repo, "main");
}

function countDiffs(folder: string) {
  let diffs = 0;
  const scene = open(folder, {
    wrap: (run) => (command) => {
      if (command.args.includes("diff")) diffs++;
      return run(command);
    },
  });
  return { scene, diffCount: () => diffs };
}

const latin1 = (text: string) => Buffer.from(text).toString("latin1");

function remoteWithClone(): { remote: string; work: string } {
  const remote = join(root, "remote.git");
  git(env, root, "init", "-q", "--bare", remote);
  const work = join(root, "work");
  git(env, root, "clone", "-q", remote, work);
  write(work, "a.txt", "one\n");
  commitAll(env, work, "first");
  git(env, work, "push", "-q", "-u", "origin", "main");
  return { remote, work };
}

describe("status of the repository", () => {
  test("a project folder inside a repository gives the repository's root and paths from it", async () => {
    write(repo, "sub/inner.txt", "one\n");
    write(repo, "top.txt", "one\n");
    commitAll(env, repo);
    write(repo, "sub/inner.txt", "two\n");
    write(repo, "top.txt", "two\n");
    const scene = open(join(repo, "sub"));
    const { folder, repository } = await scene.status();
    expect(folder).toBe(join(repo, "sub"));
    expect(repository?.root).toBe(repo);
    expect(repository?.entries).toEqual([
      {
        kind: "changed",
        path: "sub/inner.txt",
        staged: null,
        unstaged: "modified",
        submodule: false,
      },
      { kind: "changed", path: "top.txt", staged: null, unstaged: "modified", submodule: false },
    ]);
    expect((await scene.diff("sub/inner.txt", "unstaged")).diff.path).toBe("sub/inner.txt");
  });

  test("a new repository with no commit has its branch, no head and staged files as added", async () => {
    write(repo, "a.txt", "one\n");
    write(repo, "b.txt", "two\n");
    git(env, repo, "add", "a.txt", "b.txt");
    write(repo, "c.txt", "three\n");
    const scene = open();
    const repository = await scene.repository();
    expect(repository).toMatchObject({
      root: repo,
      branch: "main",
      head: null,
      upstream: null,
      operation: null,
      counts: { conflicted: 0, staged: 2, unstaged: 0, untracked: 1 },
      complete: true,
      truncated: false,
      unlisted: 0,
    });
    expect(repository.entries).toEqual([
      { kind: "changed", path: "a.txt", staged: "added", unstaged: null, submodule: false },
      { kind: "changed", path: "b.txt", staged: "added", unstaged: null, submodule: false },
      { kind: "untracked", path: "c.txt", submodule: false },
    ]);
    expect(await scene.diff("a.txt", "staged")).toEqual({
      diff: {
        change: "added",
        path: "a.txt",
        binary: false,
        hunks: [{ oldStart: 0, newStart: 1, lines: [added("one")] }],
        linesOmitted: 0,
      },
      shown: true,
      added: 1,
      removed: 0,
    });
    expect(await scene.diff("a.txt", "unstaged")).toMatchObject({
      diff: { change: "modified", hunks: [] },
      shown: true,
      added: 0,
      removed: 0,
    });
  });

  test("a detached HEAD has no branch and no upstream, and gives the commit", async () => {
    write(repo, "a.txt", "one\n");
    commitAll(env, repo, "one");
    write(repo, "a.txt", "two\n");
    commitAll(env, repo, "two");
    git(env, repo, "checkout", "-q", "--detach", "HEAD~1");
    const repository = await open().repository();
    expect(repository.branch).toBeNull();
    expect(repository.upstream).toBeNull();
    expect(repository.head).toBe(git(env, repo, "rev-parse", "HEAD").trim());
    expect(repository.head).toMatch(/^[0-9a-f]{40}$/);
  });

  test("an upstream gives its name and how far the branch is ahead and behind", async () => {
    const { remote, work } = remoteWithClone();
    const other = join(root, "other");
    git(env, root, "clone", "-q", remote, other);
    write(other, "b.txt", "remote\n");
    commitAll(env, other, "remote");
    git(env, other, "push", "-q");
    write(work, "a.txt", "two\n");
    commitAll(env, work, "local one");
    write(work, "a.txt", "three\n");
    commitAll(env, work, "local two");
    git(env, work, "fetch", "-q");
    const repository = await open(work).repository();
    expect(repository.upstream).toEqual({ name: "origin/main", gone: false, ahead: 2, behind: 1 });
  });

  test("an upstream whose branch was deleted on the remote is gone, with no counts", async () => {
    const { remote, work } = remoteWithClone();
    git(env, work, "checkout", "-q", "-b", "feature");
    write(work, "a.txt", "two\n");
    commitAll(env, work, "feature");
    git(env, work, "push", "-q", "-u", "origin", "feature");
    git(env, remote, "update-ref", "-d", "refs/heads/feature");
    git(env, work, "fetch", "-q", "--prune");
    const repository = await open(work).repository();
    expect(repository.branch).toBe("feature");
    expect(repository.upstream).toEqual({
      name: "origin/feature",
      gone: true,
      ahead: null,
      behind: null,
    });
  });
});

describe("status of an operation", () => {
  function mergeWithEveryConflict(): void {
    write(repo, "f.txt", numbered("line ", 20));
    write(repo, "m.txt", numbered("", 5));
    write(repo, "d1.txt", "d1\n");
    write(repo, "d2.txt", "d2\n");
    commitAll(env, repo, "base");
    git(env, repo, "checkout", "-q", "-b", "theirs");
    git(env, repo, "mv", "f.txt", "b.txt");
    write(repo, "m.txt", `${numbered("", 5)}X\n`);
    write(repo, "aa.txt", "theirs\n");
    write(repo, "d1.txt", "d1\nchanged\n");
    write(repo, "0extra.txt", "extra\n");
    git(env, repo, "rm", "-q", "d2.txt");
    commitAll(env, repo, "theirs");
    git(env, repo, "checkout", "-q", "main");
    git(env, repo, "mv", "f.txt", "a.txt");
    write(repo, "m.txt", `${numbered("", 5)}Y\n`);
    write(repo, "aa.txt", "ours\n");
    git(env, repo, "rm", "-q", "d1.txt");
    write(repo, "d2.txt", "d2\nchanged\n");
    commitAll(env, repo, "ours");
    expect(gitExitCode(env, repo, "merge", "-q", "theirs")).toBe(1);
  }

  test("a merge with conflicts lists the conflicts first, each with its kind", async () => {
    mergeWithEveryConflict();
    const repository = await open().repository();
    expect(repository.operation).toBe("merge");
    expect(repository.branch).toBe("main");
    expect(repository.entries).toEqual([
      { kind: "conflicted", path: "a.txt", conflict: "added-by-us", submodule: false },
      { kind: "conflicted", path: "aa.txt", conflict: "both-added", submodule: false },
      { kind: "conflicted", path: "b.txt", conflict: "added-by-them", submodule: false },
      { kind: "conflicted", path: "d1.txt", conflict: "deleted-by-us", submodule: false },
      { kind: "conflicted", path: "d2.txt", conflict: "deleted-by-them", submodule: false },
      { kind: "conflicted", path: "f.txt", conflict: "both-deleted", submodule: false },
      { kind: "conflicted", path: "m.txt", conflict: "both-modified", submodule: false },
      { kind: "changed", path: "0extra.txt", staged: "added", unstaged: null, submodule: false },
    ]);
    expect(repository.counts).toEqual({ conflicted: 7, staged: 1, unstaged: 0, untracked: 0 });
  });

  test("a conflicted file has no staged diff, and its unstaged diff holds the combined lines", async () => {
    mergeWithEveryConflict();
    const scene = open();
    expect(await scene.diff("m.txt", "staged")).toMatchObject({
      diff: { binary: false, hunks: [] },
      shown: true,
      added: 0,
      removed: 0,
    });
    const unstaged = await scene.diff("m.txt", "unstaged");
    expect(unstaged.shown).toBe(true);
    expect(unstaged.diff.hunks).toHaveLength(1);
    const lines = unstaged.diff.hunks?.[0]?.lines ?? [];
    expect(lines.filter((line) => line.kind === "added").map((line) => line.text)).toEqual([
      "<<<<<<< HEAD",
      "Y",
      "=======",
      "X",
      ">>>>>>> theirs",
    ]);
    expect(lines.filter((line) => line.kind === "removed")).toEqual([]);
    expect(lines.slice(0, 3)).toEqual([context("3"), context("4"), context("5")]);
  });

  test("a rebase stopped on a conflict is a rebase on no branch", async () => {
    conflict("main", "topic");
    git(env, repo, "checkout", "-q", "other");
    expect(gitExitCode(env, repo, "rebase", "-q", "main")).toBe(1);
    const repository = await open().repository();
    expect(repository.operation).toBe("rebase");
    expect(repository.branch).toBeNull();
    expect(repository.entries[0]).toMatchObject({ kind: "conflicted", path: "x.txt" });
  });

  test("a cherry-pick, a revert and a bisect are found", async () => {
    conflict("main", "topic");
    expect(gitExitCode(env, repo, "cherry-pick", "other")).toBe(1);
    const scene = open();
    expect((await scene.repository()).operation).toBe("cherry-pick");
    git(env, repo, "cherry-pick", "--abort");

    write(repo, "x.txt", "three\n");
    commitAll(env, repo, "three");
    write(repo, "x.txt", "four\n");
    commitAll(env, repo, "four");
    expect(gitExitCode(env, repo, "revert", "--no-edit", "HEAD~1")).toBe(1);
    expect((await scene.repository()).operation).toBe("revert");
    git(env, repo, "revert", "--abort");

    git(env, repo, "bisect", "start");
    git(env, repo, "bisect", "bad");
    git(env, repo, "bisect", "good", "HEAD~3");
    expect((await scene.repository()).operation).toBe("bisect");
  });

  test("an operation in a linked working tree is found in that tree's own Git folder", async () => {
    write(repo, "x.txt", "base\n");
    commitAll(env, repo, "base");
    const linked = join(root, "linked");
    git(env, repo, "worktree", "add", "-q", "-b", "linked", linked);
    write(linked, "x.txt", "linked\n");
    commitAll(env, linked, "linked");
    write(repo, "x.txt", "main\n");
    commitAll(env, repo, "main");
    expect(gitExitCode(env, linked, "merge", "-q", "main")).toBe(1);
    const mainRepository = await open().repository();
    expect(mainRepository.operation).toBeNull();
    const linkedRepository = await open(linked).repository();
    expect(linkedRepository.operation).toBe("merge");
    expect(linkedRepository.root).toBe(linked);
  });
});

describe("status of the files", () => {
  test("each kind of staged and unstaged change is told apart, and counted once per side", async () => {
    for (const name of ["modified", "deleted", "renamed", "typed", "both", "unstaged-deleted"]) {
      write(repo, `${name}.txt`, numbered(`${name} `, 10));
    }
    commitAll(env, repo, "base");
    write(repo, "modified.txt", "changed\n");
    git(env, repo, "rm", "-q", "deleted.txt");
    git(env, repo, "mv", "renamed.txt", "moved.txt");
    write(repo, "added.txt", "new\n");
    rmSync(join(repo, "typed.txt"));
    symlinkSync("modified.txt", join(repo, "typed.txt"));
    write(repo, "both.txt", "staged\n");
    git(env, repo, "add", "modified.txt", "added.txt", "both.txt");
    write(repo, "both.txt", "staged and again\n");
    rmSync(join(repo, "unstaged-deleted.txt"));
    write(repo, "untracked.txt", "u\n");
    const repository = await open().repository();
    expect(repository.entries).toEqual([
      { kind: "changed", path: "added.txt", staged: "added", unstaged: null, submodule: false },
      {
        kind: "changed",
        path: "both.txt",
        staged: "modified",
        unstaged: "modified",
        submodule: false,
      },
      { kind: "changed", path: "deleted.txt", staged: "deleted", unstaged: null, submodule: false },
      {
        kind: "changed",
        path: "modified.txt",
        staged: "modified",
        unstaged: null,
        submodule: false,
      },
      {
        kind: "changed",
        path: "moved.txt",
        oldPath: "renamed.txt",
        staged: "renamed",
        unstaged: null,
        submodule: false,
      },
      {
        kind: "changed",
        path: "typed.txt",
        staged: null,
        unstaged: "type-changed",
        submodule: false,
      },
      {
        kind: "changed",
        path: "unstaged-deleted.txt",
        staged: null,
        unstaged: "deleted",
        submodule: false,
      },
      { kind: "untracked", path: "untracked.txt", submodule: false },
    ]);
    expect(repository.counts).toEqual({ conflicted: 0, staged: 5, unstaged: 3, untracked: 1 });
  });

  test("ignored files are never listed, and cannot be diffed", async () => {
    write(repo, ".gitignore", "ignored.txt\nbuild/\n");
    commitAll(env, repo);
    write(repo, "ignored.txt", "x\n");
    write(repo, "build/out.txt", "x\n");
    const scene = open();
    const repository = await scene.repository();
    expect(repository.entries).toEqual([]);
    expect(repository.counts.untracked).toBe(0);
    expect((await failure(scene.diff("ignored.txt", "unstaged"))).code).toBe(errorCode.notFound);
    expect((await failure(scene.diff("build/out.txt", "unstaged"))).code).toBe(errorCode.notFound);
  });

  test("a submodule is marked, its new commit is a change and its dirty files are ignored", async () => {
    const origin = join(root, "origin");
    initRepository(env, origin);
    write(origin, "s.txt", "1\n");
    commitAll(env, origin);
    git(env, repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", origin, "vendor");
    commitAll(env, repo, "add the submodule");
    const vendor = join(repo, "vendor");
    write(vendor, "s.txt", "dirty\n");
    write(vendor, "untracked.txt", "u\n");
    const scene = open();
    expect((await scene.repository()).entries).toEqual([]);
    write(vendor, "s.txt", "2\n");
    commitAll(env, vendor, "two");
    const repository = await scene.repository();
    expect(repository.entries).toEqual([
      { kind: "changed", path: "vendor", staged: null, unstaged: "modified", submodule: true },
    ]);
    const unstaged = await scene.diff("vendor", "unstaged");
    const lines = unstaged.diff.hunks?.flatMap((hunk) => hunk.lines) ?? [];
    expect(lines).toEqual([
      { kind: "removed", text: expect.stringMatching(/^Subproject commit [0-9a-f]{40}$/) },
      { kind: "added", text: expect.stringMatching(/^Subproject commit [0-9a-f]{40}$/) },
    ]);
    expect(unstaged).toMatchObject({ shown: true, added: 1, removed: 1 });
    git(env, repo, "add", "vendor");
    expect((await scene.repository()).entries).toEqual([
      { kind: "changed", path: "vendor", staged: "modified", unstaged: null, submodule: true },
    ]);
    expect((await scene.diff("vendor", "staged")).shown).toBe(true);

    git(env, repo, "config", "diff.ignoreSubmodules", "all");
    write(repo, "other.txt", "reviewed");
    git(env, repo, "add", "other.txt");
    const reviewed = await scene.repository();
    write(vendor, "s.txt", "3\n");
    commitAll(env, vendor, "three");
    git(env, repo, "add", "vendor");
    expect((await scene.repository()).index).not.toBe(reviewed.index);
  });

  test("an untracked folder that holds a repository of its own is listed as one entry", async () => {
    const nested = join(repo, "nested");
    initRepository(env, nested);
    write(nested, "inner.txt", "secret inner text\n");
    const scene = open();
    const repository = await scene.repository();
    expect(repository.entries).toEqual([{ kind: "untracked", path: "nested", submodule: false }]);
    const refused = await failure(scene.diff("nested", "unstaged"));
    expect(refused.code).toBe(errorCode.notFound);
    expect(refused.message).not.toContain("secret inner text");
    expect((await failure(scene.diff("nested/inner.txt", "unstaged"))).code).toBe(
      errorCode.notFound,
    );
  });

  test("a cut list keeps conflicts, then staged files, then other changes, then untracked files", async () => {
    for (let index = 0; index < 1100; index++) {
      writeFileSync(join(repo, `t${String(index).padStart(4, "0")}.txt`), "x\n");
    }
    write(repo, "zc.txt", "base\n");
    write(repo, "zs.txt", "base\n");
    commitAll(env, repo, "base");
    git(env, repo, "checkout", "-q", "-b", "other");
    write(repo, "zc.txt", "theirs\n");
    commitAll(env, repo, "other");
    git(env, repo, "checkout", "-q", "main");
    write(repo, "zc.txt", "ours\n");
    commitAll(env, repo, "main");
    expect(gitExitCode(env, repo, "merge", "-q", "other")).toBe(1);
    for (let index = 0; index < 1100; index++) {
      writeFileSync(join(repo, `t${String(index).padStart(4, "0")}.txt`), "y\n");
    }
    write(repo, "zs.txt", "staged\n");
    git(env, repo, "add", "zs.txt");
    for (let index = 0; index < 100; index++) {
      writeFileSync(join(repo, `a${String(index).padStart(4, "0")}.txt`), "u\n");
    }
    const scene = open();
    const repository = await scene.repository();
    const page = await scene.reader.status({
      target: { project: scene.project },
      after: { group: 2, path: "t0997.txt" },
    });
    expect(page.repository?.entries).toHaveLength(202);
    expect(page.repository?.entries[0]?.path).toBe("t0998.txt");
    expect(page.repository?.entries.at(-1)?.path).toBe("a0099.txt");
    expect(repository.entries).toHaveLength(1000);
    expect(paths(repository.entries).slice(0, 4)).toEqual([
      "zc.txt",
      "zs.txt",
      "t0000.txt",
      "t0001.txt",
    ]);
    expect(repository.entries[0]).toMatchObject({ kind: "conflicted" });
    expect(repository.entries[1]).toMatchObject({ kind: "changed", staged: "modified" });
    expect(repository.entries.at(-1)).toMatchObject({ kind: "changed", path: "t0997.txt" });
    expect(repository.entries.some((entry) => entry.kind === "untracked")).toBe(false);
    expect(repository.truncated).toBe(true);
    expect(repository.counts).toEqual({
      conflicted: 1,
      staged: 1,
      unstaged: 1100,
      untracked: 100,
    });
  });

  test("untracked files come in the order of the bytes of their paths", async () => {
    for (const name of [
      "b.txt",
      "B.txt",
      "a/z.txt",
      "a.txt",
      "é.txt",
      "Z.txt",
      "10.txt",
      "9.txt",
    ]) {
      write(repo, name, "x\n");
    }
    expect(paths((await open().repository()).entries)).toEqual([
      "10.txt",
      "9.txt",
      "B.txt",
      "Z.txt",
      "a.txt",
      "a/z.txt",
      "b.txt",
      "é.txt",
    ]);
  });

  describe("a name with an odd character", () => {
    const names = [
      "new\nline.txt",
      "tab\there.txt",
      'quote"mark.txt',
      "back\\slash.txt",
      "-leading-dash.txt",
      ":leading-colon.txt",
      "glob*.txt",
      "café 日本語 \u{1f40b}.txt",
      "a dir/with space.txt",
    ];

    function writeNames(content: (name: string) => string): void {
      for (const name of names) write(repo, name, content(name));
    }

    test("is listed exactly when untracked, and its diff is readable", async () => {
      write(repo, "a.txt", "tracked a\n");
      write(repo, "b.txt", "tracked b\n");
      commitAll(env, repo);
      write(repo, "a.txt", "changed a\n");
      write(repo, "b.txt", "changed b\n");
      writeNames((name) => `content of ${JSON.stringify(name)}\n`);
      const scene = open();
      const repository = await scene.repository();
      const untracked = repository.entries.filter((entry) => entry.kind === "untracked");
      expect(new Set(paths(untracked))).toEqual(new Set(names));
      expect(untracked).toHaveLength(names.length);
      expect(repository.counts.untracked).toBe(names.length);
      for (const name of names) {
        expect(await scene.diff(name, "unstaged"), name).toEqual({
          diff: {
            change: "added",
            path: name,
            binary: false,
            hunks: [
              {
                oldStart: 0,
                newStart: 1,
                lines: [added(`content of ${JSON.stringify(name)}`)],
              },
            ],
            linesOmitted: 0,
          },
          shown: true,
          added: 1,
          removed: 0,
        });
      }
    });

    test("is listed exactly when changed, and its staged and unstaged diffs are readable", async () => {
      writeNames(() => "old\n");
      commitAll(env, repo);
      writeNames(() => "staged\n");
      git(env, repo, "add", "-A");
      writeNames(() => "unstaged\n");
      const scene = open();
      const repository = await scene.repository();
      expect(new Set(paths(repository.entries))).toEqual(new Set(names));
      expect(repository.entries).toHaveLength(names.length);
      for (const entry of repository.entries) {
        expect(entry).toMatchObject({ kind: "changed", staged: "modified", unstaged: "modified" });
      }
      for (const name of names) {
        const staged = await scene.diff(name, "staged");
        expect(staged.diff.hunks?.[0]?.lines, name).toEqual([removed("old"), added("staged")]);
        expect(staged.diff.path).toBe(name);
        const unstaged = await scene.diff(name, "unstaged");
        expect(unstaged.diff.hunks?.[0]?.lines, name).toEqual([
          removed("staged"),
          added("unstaged"),
        ]);
      }
    });
  });

  test("a name that is not UTF-8 is counted in unlisted and never listed", async () => {
    const badName = (name: string) =>
      Buffer.concat([Buffer.from(`${repo}/`), Buffer.from(name, "latin1")]);
    write(repo, "tracked.txt", "old\n");
    writeFileSync(badName("bad-\xff-tracked"), "old\n");
    writeFileSync(badName("from-\xff"), "x\n");
    commitAll(env, repo);
    write(repo, "tracked.txt", "new\n");
    writeFileSync(badName("bad-\xff-tracked"), "new\n");
    writeFileSync(badName("bad-\xfe-untracked"), "x\n");
    write(repo, "untracked.txt", "x\n");
    shell(env, repo, 'git mv "$(printf "from-\\377")" renamed.txt');
    const repository = await open().repository();
    expect(paths(repository.entries)).toEqual(["tracked.txt", "untracked.txt"]);
    expect(repository.unlisted).toBe(3);
    expect(repository.counts).toEqual({ conflicted: 0, staged: 1, unstaged: 2, untracked: 2 });
  });

  test("a status with a path of 4,000 characters of control characters cuts the list before 8 MiB and fits one frame", async () => {
    const folderName = "\u0001".repeat(250);
    const deep = Array.from({ length: 15 }, () => folderName).join("/");
    mkdirSync(join(repo, deep), { recursive: true });
    for (let index = 0; index < 1000; index++) {
      writeFileSync(
        join(repo, deep, `${"\u0001".repeat(200)}${String(index).padStart(4, "0")}`),
        "x\n",
      );
    }
    const scene = open();
    const { folder, repository } = await scene.status();
    if (repository === null) throw new Error("no repository");
    const entriesBytes = Buffer.byteLength(JSON.stringify(repository.entries));
    expect(entriesBytes).toBeLessThanOrEqual(8 * MiB);
    expect(entriesBytes).toBeGreaterThan(8 * MiB - 2 * 25_000);
    expect(repository.entries.length).toBeLessThan(1000);
    expect(repository.entries.length).toBeGreaterThan(300);
    expect(repository.truncated).toBe(true);
    expect(repository.counts.untracked).toBe(1000);
    expect(repository.entries[0]?.path.length).toBeGreaterThan(3900);
    const frame = encodeMessage({ type: "reply", id: 1, result: { folder, repository } });
    expect(frame.length).toBeLessThan(maxFrameLength);
    expect(frame.length).toBeLessThan(9 * 1024 * 1024);
  });
});

describe("diff of a file", () => {
  test("each side compares its own pair: the index with the HEAD, the folder with the index", async () => {
    write(repo, "f.txt", numbered("", 10));
    commitAll(env, repo);
    write(repo, "f.txt", numbered("", 10).replace("2\n", "two\n"));
    git(env, repo, "add", "f.txt");
    write(repo, "f.txt", numbered("", 10).replace("2\n", "two\n").replace("9\n", "nine\n"));
    const scene = open();
    expect(await scene.diff("f.txt", "staged")).toEqual({
      diff: {
        change: "modified",
        path: "f.txt",
        binary: false,
        hunks: [
          {
            oldStart: 1,
            newStart: 1,
            lines: [
              context("1"),
              removed("2"),
              added("two"),
              context("3"),
              context("4"),
              context("5"),
            ],
          },
        ],
        linesOmitted: 0,
      },
      shown: true,
      added: 1,
      removed: 1,
    });
    expect(await scene.diff("f.txt", "unstaged")).toEqual({
      diff: {
        change: "modified",
        path: "f.txt",
        binary: false,
        hunks: [
          {
            oldStart: 6,
            newStart: 6,
            lines: [
              context("6"),
              context("7"),
              context("8"),
              removed("9"),
              added("nine"),
              context("10"),
            ],
          },
        ],
        linesOmitted: 0,
      },
      shown: true,
      added: 1,
      removed: 1,
    });
  });

  test("deleted, added and type-changed files give their kind of change", async () => {
    write(repo, "gone.txt", "a\nb\n");
    write(repo, "kept.txt", "k\n");
    commitAll(env, repo);
    rmSync(join(repo, "gone.txt"));
    rmSync(join(repo, "kept.txt"));
    symlinkSync("elsewhere", join(repo, "kept.txt"));
    write(repo, "new.txt", "n\n");
    git(env, repo, "add", "new.txt");
    const scene = open();
    const deleted = await scene.diff("gone.txt", "unstaged");
    expect(deleted).toMatchObject({
      diff: { change: "deleted" },
      shown: true,
      added: 0,
      removed: 2,
    });
    expect(deleted.diff.hunks?.[0]?.lines).toEqual([removed("a"), removed("b")]);
    expect((await scene.diff("new.txt", "staged")).diff.change).toBe("added");
    expect((await scene.diff("kept.txt", "unstaged")).diff.change).toBe("modified");
    git(env, repo, "rm", "-q", "--cached", "gone.txt");
    expect((await scene.diff("gone.txt", "staged")).diff.change).toBe("deleted");
  });

  test("a path that names a folder of two changed files is not found on either side", async () => {
    write(repo, "src/a.txt", "a\n");
    write(repo, "src/b.txt", "b\n");
    commitAll(env, repo);
    write(repo, "src/a.txt", "a\nstaged\n");
    write(repo, "src/b.txt", "b\nstaged\n");
    git(env, repo, "add", "src");
    write(repo, "src/a.txt", "a\nstaged\nunstaged\n");
    write(repo, "src/b.txt", "b\nstaged\nunstaged\n");
    const scene = open();
    for (const side of ["staged", "unstaged"] as const) {
      expect((await failure(scene.diff("src", side))).code).toBe(errorCode.notFound);
      expect(await scene.diff("src/a.txt", side)).toMatchObject({ added: 1, removed: 0 });
    }
  });

  test("searching 500 tracked changes reads Git diffs by batch and finds the last file", async () => {
    const paths = Array.from({ length: 500 }, (_, i) => `file-${i}.txt`);
    for (const path of paths) write(repo, path, "before\n");
    commitAll(env, repo);
    for (const path of paths) write(repo, path, path === paths.at(-1) ? "needle\n" : "after\n");
    const { scene, diffCount } = countDiffs(repo);
    const ordinary = await scene.diff(paths[0]!, "unstaged");
    const match = await scene.diff(paths.at(-1)!, "unstaged");
    expect(match.diff.hunks?.[0]?.lines).toContainEqual(added("needle"));
    const before = diffCount();
    for (let at = 0; at < paths.length; at += 16) {
      const batch = paths.slice(at, at + 16);
      const { more, ...first } = await scene.reader.diff({
        target: { project: scene.project },
        path: batch[0]!,
        side: "unstaged",
        more: batch.slice(1).map((path) => ({ path })),
      });
      expect([first, ...(more ?? [])]).toEqual(
        batch.map((path) =>
          path === paths.at(-1) ? match : { ...ordinary, diff: { ...ordinary.diff, path } },
        ),
      );
    }
    expect(diffCount() - before).toBe(Math.ceil(paths.length / 16));
  });

  test("a batch keeps patches, counts and limits with their paths in request order", async () => {
    const paths = ["z ü.txt", "heavy", "binary", "spaces", "a"];
    for (const path of paths) write(repo, path, "before\n");
    commitAll(env, repo);
    write(repo, "z ü.txt", "diff --git a/a b/a\nlast\n");
    write(repo, "heavy", ("x".repeat(150) + "\n").repeat(7000));
    write(repo, "binary", "a\0b");
    write(repo, "spaces", "  before\n");
    write(repo, "a", "first\n");
    const {
      scene: { reader, project },
      diffCount,
    } = countDiffs(repo);
    for (const side of ["unstaged", "staged"] as const) {
      if (side === "staged") git(env, repo, "add", ".");
      const params = { target: { project }, side, ignoreWhitespace: side === "staged" };
      const alone = [];
      for (const path of paths) alone.push(await reader.diff({ ...params, path }));
      const before = diffCount();
      const { more, ...first } = await reader.diff({
        ...params,
        path: paths[0]!,
        more: paths.slice(1).map((path) => ({ path })),
      });
      expect([first, ...(more ?? [])]).toEqual(alone);
      if (side === "unstaged") expect(diffCount() - before).toBe(1);
    }
  });

  test("several files in one request get the answers they get alone, with one lookup and one listing", async () => {
    write(repo, "a.txt", "a\n");
    write(repo, "src/b.txt", "b\n");
    write(repo, "src/c.txt", "c\n");
    commitAll(env, repo);
    write(repo, "a.txt", "a\nstaged\n");
    git(env, repo, "add", "a.txt");
    write(repo, "a.txt", "a\nstaged\nunstaged\n");
    write(repo, "src/b.txt", "b\nunstaged\n");
    write(repo, "src/c.txt", "c\nunstaged\n");
    write(repo, "new.txt", "new\n");
    const commands: string[] = [];
    const scene = open(repo, {
      wrap: (run) => (command) => {
        commands.push(
          command.args.find(
            (arg) => !arg.startsWith("-") && arg !== "diff.autoRefreshIndex=false",
          ) ?? "",
        );
        return run(command);
      },
    });
    const files = ["a.txt", "new.txt", "src", "missing.txt", "src/b.txt"];
    for (const side of ["staged", "unstaged"] as const) {
      const alone: unknown[] = [];
      for (const path of files) {
        alone.push(
          await scene.diff(path, side).catch((error: unknown) => {
            if (!(error instanceof MethodError)) throw error;
            return { error: { code: error.code, message: error.message } };
          }),
        );
      }
      commands.length = 0;
      const together = await scene.reader.diff({
        target: { project: scene.project },
        path: files[0]!,
        side,
        more: files.slice(1).map((path) => ({ path })),
      });
      methods["git.diff"].result.parse(together);
      const { more, ...first } = together;
      expect([first, ...(more ?? [])]).toEqual(alone);
      expect(commands.filter((command) => command === "rev-parse")).toHaveLength(1);
      expect(commands.filter((command) => command === "ls-files")).toHaveLength(
        side === "staged" ? 4 : 1,
      );
    }
  });

  test("an answer stops before its JSON passes 8 MiB, and the files left out are answered when asked again", async () => {
    const names = Array.from(
      { length: 12 },
      (_, index) => `big${String(index).padStart(2, "0")}.txt`,
    );
    for (const name of names) write(repo, name, "x\n");
    commitAll(env, repo);
    const line = "a".repeat(500) + "\n";
    for (const name of names) write(repo, name, "x\n" + line.repeat(1900));
    const scene = open();
    const ask = (paths: string[]) =>
      scene.reader.diff({
        target: { project: scene.project },
        path: paths[0]!,
        side: "unstaged",
        more: paths.slice(1).map((path) => ({ path })),
      });
    const answer = await ask(names);
    methods["git.diff"].result.parse(answer);
    expect(Buffer.byteLength(JSON.stringify(answer))).toBeLessThanOrEqual(maxDiffAnswerBytes);
    const more = answer.more ?? [];
    expect(more.length).toBeGreaterThan(0);
    expect(more.length).toBeLessThan(names.length - 1);
    expect(more.map((file) => ("diff" in file ? file.diff.path : null))).toEqual(
      names.slice(1, 1 + more.length),
    );
    const left = names.slice(1 + more.length);
    const again = await ask(left);
    expect([
      again.diff.path,
      ...(again.more ?? []).map((file) => ("diff" in file ? file.diff.path : null)),
    ]).toEqual(left);
    expect(again).toMatchObject({ added: 1900, removed: 0 });
  });

  test("an untracked file is all added lines, and an empty one has none", async () => {
    write(repo, "new.txt", "one\ntwo\n");
    write(repo, "empty.txt", "");
    const scene = open();
    expect(await scene.diff("new.txt", "unstaged")).toEqual({
      diff: {
        change: "added",
        path: "new.txt",
        binary: false,
        hunks: [{ oldStart: 0, newStart: 1, lines: [added("one"), added("two")] }],
        linesOmitted: 0,
      },
      shown: true,
      added: 2,
      removed: 0,
    });
    expect(await scene.diff("empty.txt", "unstaged")).toMatchObject({
      diff: { change: "added", hunks: [] },
      shown: true,
      added: 0,
      removed: 0,
    });
  });

  test("a binary file is shown as binary with no counts, on every side", async () => {
    const bytes = Buffer.from([1, 2, 0, 3, 4, 0, 5]);
    write(repo, "tracked.bin", bytes);
    commitAll(env, repo);
    write(repo, "tracked.bin", Buffer.from([9, 0, 9, 0]));
    write(repo, "untracked.bin", bytes);
    write(repo, "staged.bin", bytes);
    git(env, repo, "add", "staged.bin");
    const scene = open();
    for (const [file, side] of [
      ["tracked.bin", "unstaged"],
      ["untracked.bin", "unstaged"],
      ["staged.bin", "staged"],
    ] as const) {
      expect(await scene.diff(file, side), file).toEqual({
        diff: {
          change: file === "tracked.bin" ? "modified" : "added",
          path: file,
          binary: true,
          linesOmitted: 0,
        },
        shown: "binary",
        added: null,
        removed: null,
      });
    }
  });

  test("a line break missing at the end of a file is not a line of the diff", async () => {
    write(repo, "f.txt", "a\nb");
    commitAll(env, repo);
    write(repo, "f.txt", "a\nc");
    expect((await open().diff("f.txt", "unstaged")).diff.hunks).toEqual([
      { oldStart: 1, newStart: 1, lines: [context("a"), removed("b"), added("c")] },
    ]);
  });

  test("a file in Latin-1 is not shown, and its counts are read", async () => {
    write(repo, "latin.txt", "plain\n");
    commitAll(env, repo);
    write(repo, "latin.txt", Buffer.from("plain\ncaf\xe9\n", "latin1"));
    write(repo, "untracked.txt", Buffer.from("caf\xe9\n", "latin1"));
    const scene = open();
    expect(await scene.diff("latin.txt", "unstaged")).toEqual({
      diff: { change: "modified", path: "latin.txt", binary: true, linesOmitted: 0 },
      shown: "not-utf8",
      added: 1,
      removed: 0,
    });
    expect(await scene.diff("untracked.txt", "unstaged")).toMatchObject({
      shown: "not-utf8",
      added: 1,
      removed: 0,
    });
  });

  test("a patch of 20,000 lines is shown, and one of 20,001 is too large", async () => {
    const headerLines = 6;
    write(repo, "edge.txt", numbered("x", 20_000 - headerLines));
    write(repo, "over.txt", numbered("x", 20_001 - headerLines));
    const scene = open();
    const edge = await scene.diff("edge.txt", "unstaged");
    expect(edge.shown).toBe(true);
    expect(edge.diff.hunks?.[0]?.lines).toHaveLength(20_000 - headerLines);
    expect(await scene.diff("over.txt", "unstaged")).toMatchObject({
      shown: "too-large",
      added: 20_001 - headerLines,
    });
  });

  test("a line of 20,000 characters is too large, and a shorter one is shown", async () => {
    write(repo, "wide.txt", `${"x".repeat(20_000)}\n`);
    write(repo, "over.txt", `${"y".repeat(10_001)}\n`);
    write(repo, "edge.txt", `${"y".repeat(9_999)}\n`);
    const scene = open();
    for (const file of ["wide.txt", "over.txt"]) {
      expect(await scene.diff(file, "unstaged"), file).toMatchObject({
        shown: "too-large",
        added: 1,
        removed: 0,
      });
    }
    const edge = await scene.diff("edge.txt", "unstaged");
    expect(edge.shown).toBe(true);
    expect(edge.diff.hunks?.[0]?.lines[0]?.text).toHaveLength(9_999);
  });

  test("a patch that passes 1 MiB is too large, even with short lines", async () => {
    const line = `${"z".repeat(149)}\n`;
    const count = Math.ceil((1.5 * MiB) / line.length);
    expect(count).toBeLessThan(20_000);
    write(repo, "heavy.txt", line.repeat(count));
    expect(await open().diff("heavy.txt", "unstaged")).toMatchObject({
      shown: "too-large",
      added: count,
      removed: 0,
    });
  });

  test("a diff of the most control characters Git's output can hold fits the 8 MiB bound", async () => {
    const line = `${"\u0001".repeat(9_999)}\n`;
    write(repo, "controls.txt", line.repeat(104));
    write(repo, "over.txt", line.repeat(105));
    const scene = open();
    const result = await scene.diff("controls.txt", "unstaged");
    expect(result.shown).toBe(true);
    const frame = encodeMessage({ type: "reply", id: 1, result });
    expect(frame.length).toBeGreaterThan(6_000_000);
    expect(frame.length).toBeLessThan(8 * 1024 * 1024);
    expect((await scene.diff("over.txt", "unstaged")).shown).toBe("too-large");
  });

  test("an untracked file over 50 MiB is too large with no counts, and Git never reads it", async () => {
    const log = join(root, "git.log");
    writeGitWrapper(join(root, "bin"), env, `printf '%s\\n' "$*" >> '${log}'`);
    write(repo, "huge.bin");
    truncateSync(join(repo, "huge.bin"), 50 * MiB + 1);
    const scene = open(repo, { environment: { ...env, PATH: pathWith(env, join(root, "bin")) } });
    expect(await scene.diff("huge.bin", "unstaged")).toEqual({
      diff: { change: "added", path: "huge.bin", binary: true, linesOmitted: 0 },
      shown: "too-large",
      added: null,
      removed: null,
    });
    const commands = readFileSync(log, "utf8");
    expect(commands).toContain("ls-files");
    expect(commands).not.toMatch(/(^| )diff /m);
  });
});

describe("paths", () => {
  const params = (path: string, extra: Record<string, unknown> = {}) => ({
    target: { project: randomUUID() },
    path,
    side: "staged",
    ...extra,
  });

  test("the methods' schemas reject a path, an old path or a target that breaks the rules", () => {
    const accepts = (params: Record<string, unknown>) =>
      methods["git.diff"].params.safeParse(params).success;
    for (const path of [
      "../x",
      "/etc/passwd",
      "a//b",
      "a/./b",
      ".git/config",
      "A/.GIT/config",
      "a/.Git",
      "a/",
      "",
      ".",
      "..",
      "a/..",
      "a\u0000b",
      "a".repeat(4097),
    ]) {
      expect(accepts(params(path)), path).toBe(false);
      expect(accepts(params("ok", { oldPath: path })), path).toBe(false);
    }
    for (const path of [
      "a",
      "a/b",
      ".github/x",
      ".gitignore",
      "..a",
      "a/.gitkeep",
      "-x",
      ":x",
      "a".repeat(4096),
    ]) {
      expect(accepts(params(path)), path).toBe(true);
    }
    expect(accepts(params("a".repeat(4096), { oldPath: "b".repeat(4096) }))).toBe(true);
    expect(accepts(params("a", { oldPath: "b", side: "unstaged" }))).toBe(false);
    const more = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ path: `f${index}.txt` }));
    expect(accepts(params("a", { side: "unstaged", more: more(31) }))).toBe(true);
    expect(accepts(params("a", { side: "unstaged", more: more(32) }))).toBe(false);
    expect(accepts(params("a", { side: "unstaged", more: [{ path: "b", oldPath: "c" }] }))).toBe(
      false,
    );
    const id = randomUUID();
    for (const target of [
      {},
      { project: id, session: id },
      { project: "" },
      { session: "" },
      { project: 5 },
      { project: "a".repeat(201) },
    ]) {
      expect(
        methods["git.status"].params.safeParse({ target }).success,
        JSON.stringify(target),
      ).toBe(false);
    }
  });

  test("a linked folder inside the repository that leads outside is not found, and nothing outside is read", async () => {
    const outside = join(root, "outside");
    write(outside, "secret", "outside secret text\n");
    symlinkSync(outside, join(repo, "link"));
    const scene = open();
    const refused = await failure(scene.diff("link/secret", "unstaged"));
    expect(refused.code).toBe(errorCode.notFound);
    expect(JSON.stringify(refused)).not.toContain("outside secret text");
    git(env, repo, "add", "link");
    commitAll(env, repo);
    for (const side of ["unstaged", "staged"] as const) {
      const again = await failure(scene.diff("link/secret", side));
      expect(again.code).toBe(errorCode.notFound);
      expect(JSON.stringify(again)).not.toContain("outside secret text");
    }
  });

  test("a tracked folder replaced by a link that leads outside does not show what is outside", async () => {
    write(repo, "dir/secret.txt", "inside text\n");
    commitAll(env, repo);
    const outside = join(root, "outside");
    write(outside, "secret.txt", "outside secret text\n");
    rmSync(join(repo, "dir"), { recursive: true });
    symlinkSync(outside, join(repo, "dir"));
    const scene = open();
    for (const side of ["unstaged", "staged"] as const) {
      const result = await scene.diff("dir/secret.txt", side).catch((error: unknown) => error);
      expect(JSON.stringify(result, Object.getOwnPropertyNames(Object(result)))).not.toContain(
        "outside secret text",
      );
    }
  });

  test("an untracked link to a folder is the link's text, and nothing it leads to is read", async () => {
    const outside = join(root, "outside");
    write(outside, "secret", "outside secret text\n");
    symlinkSync(outside, join(repo, "link"));
    symlinkSync(join(outside, "secret"), join(repo, "filelink"));
    const scene = open();
    const repository = await scene.repository();
    expect(paths(repository.entries)).toEqual(["filelink", "link"]);
    const result = await scene.diff("link", "unstaged");
    expect(result).toEqual({
      diff: {
        change: "added",
        path: "link",
        binary: false,
        hunks: [{ oldStart: 0, newStart: 1, lines: [added(outside)] }],
        linesOmitted: 0,
      },
      shown: true,
      added: 1,
      removed: 0,
    });
    const fileLink = await scene.diff("filelink", "unstaged");
    expect(JSON.stringify(fileLink)).not.toContain("outside secret text");
    expect(fileLink.diff.hunks?.[0]?.lines).toEqual([added(join(outside, "secret"))]);
  });

  test("a file that is not there is not found, on either side", async () => {
    write(repo, "a.txt", "x\n");
    commitAll(env, repo);
    const scene = open();
    expect((await failure(scene.diff("missing.txt", "unstaged"))).code).toBe(errorCode.notFound);
    expect((await failure(scene.diff("dir/missing.txt", "unstaged"))).code).toBe(
      errorCode.notFound,
    );
    expect((await failure(scene.diff("other.txt", "staged"))).code).toBe(errorCode.notFound);
  });
});

test.each(["edit", "type change", "directory replacement"])(
  "shows only the staged copy (%s)",
  async (scenario) => {
    git(env, repo, "config", "status.renames", "copies");
    write(repo, "a", "original\n");
    if (scenario === "directory replacement") write(repo, "b/file", "deleted\n");
    commitAll(env, repo);
    if (scenario === "directory replacement") rmSync(join(repo, "b"), { recursive: true });
    write(repo, "b", "original\n");
    if (scenario === "type change") {
      rmSync(join(repo, "a"));
      symlinkSync("b", join(repo, "a"));
    } else write(repo, "a", "original\nextra\n");
    git(env, repo, "add", "-A");
    const scene = open();
    expect((await scene.repository()).entries).toContainEqual(
      expect.objectContaining({ path: "b", oldPath: "a", staged: "copied" }),
    );
    const copy = await scene.diff("b", "staged");
    expect(copy).toMatchObject({
      added: 1,
      removed: 0,
      diff: { change: "added", hunks: [{ lines: [added("original")] }] },
    });
    expect(await scene.diff("b", "staged", "a")).toEqual(copy);
  },
);

describe("a configuration that turns rename detection off", () => {
  test("does not change the staged diff of a rename, which asks for it", async () => {
    write(repo, "old.txt", numbered("line ", 30));
    commitAll(env, repo);
    git(env, repo, "mv", "old.txt", "new.txt");
    write(repo, "new.txt", `${numbered("line ", 30)}more\n`);
    git(env, repo, "add", "new.txt");
    const expected = await open().diff("new.txt", "staged", "old.txt");
    writeFileSync(
      join(env.HOME, ".gitconfig"),
      `${readFileSync(join(env.HOME, ".gitconfig"), "utf8")}[diff]\n\trenames = false\n`,
    );
    const actual = await open().diff("new.txt", "staged", "old.txt");
    expect(actual).toEqual(expected);
    expect(actual.diff.change).toBe("renamed");
  });
});

describe("a failing diff", () => {
  test.skipIf(process.getuid?.() === 0)(
    "gives a message that never holds the path the client sent",
    async () => {
      const name = "private name\nwith newline.txt";
      write(repo, "tracked-secret.txt", "old\n");
      commitAll(env, repo);
      write(repo, "tracked-secret.txt", "new\n");
      write(repo, name, "x\n");
      chmodSync(join(repo, "tracked-secret.txt"), 0);
      chmodSync(join(repo, name), 0);
      const scene = open();
      for (const file of ["tracked-secret.txt", name]) {
        const refused = await failure(scene.diff(file, "unstaged"));
        expect(refused.code, file).toBe(errorCode.gitFailed);
        expect(refused.message, file).not.toContain("tracked-secret");
        expect(refused.message, file).not.toContain("private name");
        expect(refused.message, file).not.toContain(repo);
        expect(refused.message.length).toBeLessThanOrEqual(500);
      }
    },
  );
});

describe("the folder and the repository", () => {
  test("staging outside the server replaces the index behind the next page", async () => {
    for (let i = 0; i < 1001; i++) write(repo, String(i), "file");
    const { reader, project, status } = open(repo, { clock: new TestClock() });
    const first = await status();
    expect(first.next).toBeDefined();
    git(env, repo, "add", "0");
    const last = await reader.status({ target: { project }, after: first.next });
    expect(last.repository?.head).toBe(first.repository?.head);
    expect(last.repository?.index).not.toBe(first.repository?.index);
    expect(last.repository?.counts.staged).toBe(1);
  });

  test("a commit outside the server replaces the status behind the next page", async () => {
    for (let i = 0; i < 1002; i++) write(repo, String(i), "original");
    commitAll(env, repo);
    for (let i = 0; i < 1002; i++) write(repo, String(i), "changed");
    const { reader, project, status } = open();
    const first = await status();
    expect(first.next).toBeDefined();
    commitAll(env, repo);
    const last = await reader.status({ target: { project }, after: first.next });
    expect(last.repository?.head).not.toBe(first.repository?.head);
    expect(last.repository?.entries).toEqual([]);
  });

  test("another repository can read status between pages", async () => {
    const other = join(root, "other");
    initRepository(env, other);
    let listings = 0;
    const { reader, project, projectFor, status } = open(repo, {
      wrap: (run) => (command) => {
        if (command.args[0] === "status" && command.cwd === repo) listings++;
        return run(command);
      },
    });
    for (const folder of [repo, other])
      for (let i = 0; i < 1001; i++) write(folder, String(i), "file");
    const first = await status();
    await status({ project: projectFor(other) });
    const last = await reader.status({ target: { project }, after: first.next });
    expect(last.repository?.entries).toHaveLength(1);
    expect(listings).toBe(1);
  });

  test("successive status pages reuse one listing until a refresh or expiry", async () => {
    const clock = new TestClock();
    let listings = 0;
    const stdout = Buffer.from(
      Array.from(
        { length: 100_000 },
        (_, i) => `1 .M N... 100644 100644 100644 a b file${String(i).padStart(5, "0")}\0`,
      ).join(""),
    );
    const { reader, project, status } = open(repo, {
      clock,
      wrap: (run) => (command) => {
        if (command.args[0] !== "status") return run(command);
        listings++;
        return Promise.resolve({ code: 0, stdout, stderr: "", cut: false });
      },
    });
    const target = { project };
    let page = await status();
    for (let i = 1; i < 100; i++) {
      page = await reader.status({ target, after: page.next });
      expect(page.repository?.entries[0]?.path).toBe(`file${String(i * 1000).padStart(5, "0")}`);
      expect(listings).toBe(1);
    }
    expect(page.next).toBeUndefined();
    await status();
    const first = await status();
    expect(listings).toBe(3);
    clock.advance(60_000);
    await reader.status({ target, after: first.next });
    expect(listings).toBe(4);
  });

  test("status pages list all new files before the first commit", async () => {
    for (let i = 0; i < 1001; i++) write(repo, "new" + String(i).padStart(4, "0"), "new");
    const { reader, project, status } = open();
    const first = await status();
    expect(first.repository?.entries).toHaveLength(1000);
    expect(first.next).toEqual({ group: 3, path: "new0999" });
    const second = await reader.status({ target: { project }, after: first.next });
    expect(second.repository?.entries.map((entry) => entry.path)).toEqual(["new1000"]);
    expect(second.repository?.truncated).toBe(false);
    expect(second.next).toBeUndefined();
  });
  test("a folder that is not in a repository has no repository for a status and an error for a diff", async () => {
    const plain = join(root, "plain");
    write(plain, "a.txt", "x\n");
    const scene = open(plain);
    expect(await scene.status()).toEqual({ folder: plain, repository: null });
    expect((await failure(scene.diff("a.txt", "unstaged"))).code).toBe(errorCode.notARepository);
  });

  test("a bare repository and a folder inside a .git folder are not working trees", async () => {
    write(repo, "a.txt", "x\n");
    commitAll(env, repo);
    const bare = join(root, "bare.git");
    git(env, root, "clone", "-q", "--bare", repo, bare);
    for (const folder of [bare, join(repo, ".git"), join(repo, ".git", "refs")]) {
      const scene = open(folder);
      expect(await scene.status(), folder).toEqual({
        folder,
        repository: null,
        gitDirectory: true,
      });
      expect((await failure(scene.diff("a.txt", "staged"))).code, folder).toBe(
        errorCode.notARepository,
      );
    }
  });

  test("a project folder that was removed is not found, and the message names no path", async () => {
    const scene = open();
    rmSync(repo, { recursive: true });
    for (const refused of [
      await failure(scene.status()),
      await failure(scene.diff("a.txt", "staged")),
    ]) {
      expect(refused.code).toBe(errorCode.notFound);
      expect(refused.message).not.toContain(repo);
      expect(refused.message).not.toContain(root);
    }
  });

  test.skipIf(process.getuid?.() === 0)(
    "a project folder the server cannot enter is permission denied",
    async () => {
      const closed = join(root, "closed");
      initRepository(env, closed);
      const scene = open(closed);
      chmodSync(closed, 0);
      try {
        const refused = await failure(scene.status());
        expect(refused.code).toBe(errorCode.permissionDenied);
        expect(refused.message).not.toContain(closed);
      } finally {
        chmodSync(closed, 0o755);
      }
    },
  );

  test("a repository Git refuses is git_failed with Git's reason, naming neither folder", async () => {
    write(repo, "a.txt", "x\n");
    write(repo, "sub/b.txt", "x\n");
    commitAll(env, repo);
    writeGitWrapper(
      join(root, "bin"),
      env,
      "GIT_TEST_ASSUME_DIFFERENT_OWNER=1\nexport GIT_TEST_ASSUME_DIFFERENT_OWNER",
    );
    const environment = { ...env, PATH: pathWith(env, join(root, "bin")) };
    for (const folder of [repo, join(repo, "sub")]) {
      const scene = open(folder, { environment });
      for (const refused of [
        await failure(scene.status()),
        await failure(scene.diff("a.txt", "staged")),
      ]) {
        expect(refused.code).toBe(errorCode.gitFailed);
        expect(refused.message).toBe(
          "fatal: detected dubious ownership in repository at 'the folder'",
        );
        expect(refused.message).not.toContain(root);
      }
    }
  });
});

describe("the log", () => {
  test("a failing call logs its method, target, outcome and duration, and no path", async () => {
    const plain = join(root, "plain-private-name");
    mkdirSync(plain);
    const scene = open(plain);
    const session = scene.sessionIn(scene.project);
    await failure(scene.diff("secret-file-name.txt", "staged"));
    await failure(scene.diff("secret-file-name.txt", "staged", undefined, { session }));
    const missing = randomUUID();
    await failure(scene.status({ project: missing }));
    expect(scene.logs).toEqual([
      expect.stringMatching(
        new RegExp(
          `^git\\.diff on project "${scene.project}" failed with not_a_repository after \\d+ ms$`,
        ),
      ),
      expect.stringMatching(
        new RegExp(
          `^git\\.diff on session "${session}" failed with not_a_repository after \\d+ ms$`,
        ),
      ),
      expect.stringMatching(
        new RegExp(`^git\\.status on project "${missing}" failed with not_found after \\d+ ms$`),
      ),
    ]);
    const text = scene.logs.join("\n");
    expect(text).not.toContain("secret-file-name");
    expect(text).not.toContain("plain-private-name");
    expect(text).not.toContain(root);
  });
});

describe("a repository Git cannot read", () => {
  test("gives git_failed with Git's reason on a status and on a diff", async () => {
    write(repo, "a.txt", "x\n");
    commitAll(env, repo);
    writeFileSync(join(repo, ".git", "index"), "this is not an index");
    const scene = open();
    for (const refused of [
      await failure(scene.status()),
      await failure(scene.diff("a.txt", "staged")),
    ]) {
      expect(refused.code).toBe(errorCode.gitFailed);
      expect(refused.message).toMatch(/^(fatal|error): .*index/);
      expect(refused.message).not.toContain(repo);
    }
  });
});

describe("a read", () => {
  test("neither rewrites the index nor runs the hook an index rewrite runs", async () => {
    write(repo, "a.txt", "x\n");
    commitAll(env, repo);
    const hookRan = join(root, "hook-ran");
    const hook = join(repo, ".git", "hooks", "post-index-change");
    writeFileSync(hook, `#!/bin/sh\necho ran >> '${hookRan}'\n`, { mode: 0o755 });
    const file = join(repo, "a.txt");
    let tick = 1_700_000_000;
    const touch = () => utimesSync(file, tick, ++tick);

    touch();
    git(env, repo, "status", "--short");
    expect(existsSync(hookRan)).toBe(true);
    rmSync(hookRan);

    touch();
    const index = readFileSync(join(repo, ".git", "index"));
    const scene = open();
    await scene.status();
    await scene.diff("a.txt", "unstaged");
    await scene.diff("a.txt", "staged");
    expect(existsSync(hookRan)).toBe(false);
    expect(readFileSync(join(repo, ".git", "index")).equals(index)).toBe(true);
  });

  test("is answered while the user's own Git holds the index lock, and leaves the lock alone", async () => {
    write(repo, "a.txt", "x\n");
    commitAll(env, repo);
    write(repo, "a.txt", "y\n");
    const lock = join(repo, ".git", "index.lock");
    writeFileSync(lock, "held by someone else");
    const scene = open();
    expect((await scene.repository()).entries).toHaveLength(1);
    expect((await scene.diff("a.txt", "unstaged")).added).toBe(1);
    expect((await scene.diff("a.txt", "staged")).shown).toBe(true);
    expect(readFileSync(lock, "utf8")).toBe("held by someone else");
  });
});

describe("the configuration", () => {
  const markers = ["external", "textconv", "pager", "fsmonitor"] as const;

  function marker(name: string): string {
    return join(root, "markers", name);
  }

  function program(name: (typeof markers)[number], body: string): string {
    const file = join(root, "programs", name);
    mkdirSync(join(root, "programs"), { recursive: true });
    mkdirSync(join(root, "markers"), { recursive: true });
    writeFileSync(file, `#!/bin/sh\necho ran >> '${marker(name)}'\n${body}\n`, { mode: 0o755 });
    return file;
  }

  function polluted(): string {
    return `[diff]
	external = ${program("external", "echo external diff output")}
	noprefix = true
	mnemonicPrefix = true
	context = 1
	relative = true
[color]
	ui = always
[core]
	pager = ${program("pager", "cat")}
	quotePath = true
	fsmonitor = ${program("fsmonitor", "")}
[pager]
	status = true
	diff = true
[status]
	relativePaths = true
	showUntrackedFiles = no
	short = true
	branch = true
[diff "marked"]
	textconv = ${program("textconv", 'tr a-z A-Z < "$1"')}
`;
  }

  test("the user's and the repository's configuration change neither the status nor the diffs, and run no program", async () => {
    write(repo, ".gitattributes", "*.txt diff=marked\n");
    write(repo, "plain.txt", numbered("line ", 12));
    write(repo, "old.txt", numbered("keep ", 30));
    write(repo, "sub/inner.txt", "inner\n");
    commitAll(env, repo);
    write(repo, "plain.txt", numbered("line ", 12).replace("line 6\n", "changed\n"));
    git(env, repo, "mv", "old.txt", "moved.txt");
    write(repo, "moved.txt", `${numbered("keep ", 30)}more\n`);
    git(env, repo, "add", "moved.txt");
    write(repo, "sub/inner.txt", "inner changed\n");
    write(repo, "nine.txt", "new file\n");
    write(repo, "café 日本.txt", "x\n");

    const read = async (scene: ReturnType<typeof open>) => ({
      status: await scene.status(),
      plain: await scene.diff("plain.txt", "unstaged"),
      moved: await scene.diff("moved.txt", "staged", "old.txt"),
      inner: await scene.diff("sub/inner.txt", "unstaged"),
      untracked: await scene.diff("nine.txt", "unstaged"),
    });
    const subfolder = join(repo, "sub");
    const before = { root: await read(open()), sub: await read(open(subfolder)) };

    const config = polluted();
    writeFileSync(
      join(env.HOME, ".gitconfig"),
      `${readFileSync(join(env.HOME, ".gitconfig"), "utf8")}${config}`,
    );
    writeFileSync(
      join(repo, ".git", "config"),
      `${readFileSync(join(repo, ".git", "config"), "utf8")}${config}`,
    );

    git(env, repo, "diff", "--", "plain.txt");
    git(env, repo, "status", "--short");
    expect(existsSync(marker("external"))).toBe(true);
    expect(existsSync(marker("fsmonitor"))).toBe(true);
    for (const name of markers) rmSync(marker(name), { force: true });

    const after = { root: await read(open()), sub: await read(open(subfolder)) };
    expect(after).toEqual(before);
    for (const name of markers) expect(existsSync(marker(name)), name).toBe(false);
    expect(JSON.stringify(after)).not.toContain("external diff output");
    expect(JSON.stringify(after)).not.toContain("\u001b");
    expect(JSON.stringify(after)).not.toContain("LINE");
  });
});

describe("variables inherited from whatever started the server", () => {
  test("GIT_DIR and GIT_INDEX_FILE that point at another repository do not change the status", async () => {
    write(repo, "a.txt", "x\n");
    commitAll(env, repo);
    write(repo, "a.txt", "y\n");
    write(repo, "own.txt", "own\n");
    const other = join(root, "other");
    initRepository(env, other);
    write(other, "other.txt", "other\n");
    commitAll(env, other);
    write(other, "foreign.txt", "foreign\n");
    const marker = join(root, "external-ran");
    const external = join(root, "external");
    writeFileSync(external, `#!/bin/sh\necho ran > '${marker}'\n`, { mode: 0o755 });
    const expected = await open().status();
    const inherited = open(repo, {
      environment: {
        ...env,
        GIT_DIR: join(other, ".git"),
        GIT_INDEX_FILE: join(other, ".git", "index"),
        GIT_WORK_TREE: other,
        GIT_EXTERNAL_DIFF: external,
      },
    });
    const actual = await inherited.status();
    expect(actual).toEqual(expected);
    expect(actual.repository?.root).toBe(repo);
    expect(paths(actual.repository?.entries ?? [])).toEqual(["a.txt", "own.txt"]);
    expect((await inherited.diff("a.txt", "unstaged")).diff.hunks?.[0]?.lines).toEqual([
      removed("x"),
      added("y"),
    ]);
    expect(existsSync(marker)).toBe(false);
  });
});

test("a mode change survives without line edits", async () => {
  git(env, repo, "config", "core.filemode", "true");
  write(repo, "build.sh", "echo hello\n");
  chmodSync(join(repo, "build.sh"), 0o644);
  commitAll(env, repo);
  chmodSync(join(repo, "build.sh"), 0o755);
  const { diff } = open();
  const answer = await diff("build.sh", "unstaged");
  expect(methods["git.diff"].result.parse(answer)).toMatchObject({
    mode: { before: "100644", after: "100755" },
    diff: { hunks: [] },
  });
});

describe("changes against the base branch", () => {
  test("the comparison follows the fetch remote, even with a fork called origin", async () => {
    const { work } = remoteWithClone();
    const { reader, project } = open(work);
    const target = { project };
    const base = async () => (await reader.baseFiles({ target })).base;
    git(env, work, "remote", "rename", "origin", "team");
    expect(await base()).toBe("team/main");
    expect(await reader.commits({ target, comparison: "auto", offset: 0 })).toMatchObject({
      scope: "history",
      base: "team/main",
    });
    git(env, work, "update-ref", "refs/remotes/team/trunk", "HEAD");
    git(env, work, "remote", "set-head", "team", "trunk");
    git(env, work, "remote", "add", "origin", "fork");
    git(env, work, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(env, work, "config", "branch.main.pushRemote", "origin");
    expect(await base()).toBe("team/trunk");
    expect((await reader.baseFiles({ target, comparison: "auto" })).base).toBe("team/trunk");
    expect(
      await reader.commits({ target, comparison: { remote: "origin", name: "main" }, offset: 0 }),
    ).toMatchObject({
      base: "origin/main",
      scope: "branch",
      commits: [],
    });
    expect((await reader.commits({ target, offset: 0 })).base).toBe("team/trunk");
    git(env, work, "remote", "rename", "origin", "fork");
    git(env, work, "switch", "--detach");
    expect(await base()).toBeNull();
  });

  test("a large message body leaves the first line and neighbouring commits readable", async () => {
    const { work } = remoteWithClone();
    const { reader, project } = open(work);
    git(env, work, "commit", "--allow-empty", "-qm", "Earlier");
    const message = join(root, "message");
    writeFileSync(message, "First line\nsecond line\n\n" + "body".repeat(300000));
    git(env, work, "commit", "--allow-empty", "-qF", message);
    const commit = git(env, work, "rev-parse", "HEAD").trim();
    await expect(reader.baseFiles({ target: { project }, commit, details: true })).rejects.toThrow(
      /too large to display/,
    );
    git(env, work, "commit", "--allow-empty", "-qm", "Later");
    const page = await reader.commits({ target: { project }, offset: 0 });
    expect(page.commits.map((item) => item.subject)).toEqual(["Later", "First line", "Earlier"]);
  });

  test("looks up an ancestor by full or abbreviated id without a remote or base", async () => {
    write(repo, "one", "1");
    commitAll(env, repo, "Local root");
    const id = git(env, repo, "rev-parse", "HEAD").trim();
    const at = Number(git(env, repo, "log", "-1", "--format=%ct")) * 1000;
    write(repo, "one", "2");
    commitAll(env, repo, "Current");
    const head = git(env, repo, "rev-parse", "HEAD").trim();
    const { reader, project } = open();
    for (const lookup of [id, id.slice(0, 7)]) {
      const result = await reader.commits({ target: { project }, offset: 0, lookup });
      expect(result).toEqual({
        base: null,
        commits: [{ id, subject: "Local root", at }],
        more: false,
      });
    }
    expect(git(env, repo, "rev-parse", "HEAD").trim()).toBe(head);
    const other = git(env, repo, "commit-tree", "HEAD^{tree}", "-m", "Unrelated").trim();
    for (const lookup of [other, "1".repeat(40)])
      await expect(
        reader.commits({ target: { project }, offset: 0, lookup }),
      ).rejects.toMatchObject({ code: "not_found" });
  });

  test("an ambiguous abbreviation never selects the first object", async () => {
    write(repo, "one", "1");
    commitAll(env, repo, "First");
    const lookup = git(env, repo, "rev-parse", "HEAD").slice(0, 7);
    const { reader, project } = open(repo, {
      wrap: (run) => async (command) => {
        const result = await run(command);
        if (!command.args.includes("--disambiguate=" + lookup)) return result;
        return {
          ...result,
          stdout: Buffer.concat([result.stdout, Buffer.from(lookup + "0".repeat(33) + "\n")]),
        };
      },
    });
    await expect(reader.commits({ target: { project }, offset: 0, lookup })).rejects.toMatchObject({
      code: "not_found",
    });
  });

  test("lists only branch commits, newest first, fifty at a time", async () => {
    const { work } = remoteWithClone();
    const { reader, project } = open(work);
    const page = (offset: number) => reader.commits({ target: { project }, offset });
    expect(await page(0)).toEqual({ base: "origin/main", commits: [], more: false });
    const lookup = git(env, work, "rev-parse", "HEAD").trim();
    expect(await reader.commits({ target: { project }, offset: 0, lookup })).toMatchObject({
      base: null,
      commits: [{ id: lookup }],
      more: false,
    });
    const dated = { ...env, GIT_COMMITTER_DATE: "1700000000 +0000" };
    for (let n = 1; n <= 51; n++)
      git(dated, work, "commit", "--allow-empty", "-qm", `Step ${n}\nsecond line`);
    const first = await page(0);
    methods["git.commits"].result.parse(first);
    expect(first.more).toBe(true);
    expect(first.commits).toHaveLength(50);
    expect(first.commits[0]).toEqual({
      id: git(env, work, "rev-parse", "HEAD").trim(),
      subject: "Step 51",
      at: 1700000000000,
    });
    expect(await page(50)).toMatchObject({ commits: [{ subject: "Step 1" }], more: false });
  });
  test("a batch reads the original addition and deletion even if the paths have traded places on disk", async () => {
    const { work } = remoteWithClone();
    const { reader, project } = open(work);
    const target = { project };
    git(env, work, "rm", "-q", "a.txt");
    write(work, "new.txt", "new\n");
    commitAll(env, work, "Replace file");
    const commit = git(env, work, "rev-parse", "HEAD").trim();
    rmSync(join(work, "new.txt"));
    write(work, "a.txt", "untracked\n");
    expect((await reader.baseFiles({ target, commit })).files).toEqual([
      { path: "a.txt", change: "deleted" },
      { path: "new.txt", change: "added" },
    ]);
    const result = await reader.diff({
      target,
      side: "commit",
      commit,
      path: "a.txt",
      more: [{ path: "new.txt" }],
    });
    expect(result.diff.hunks?.[0]?.lines).toEqual([removed("one")]);
    expect(result.more).toMatchObject([{ diff: { hunks: [{ lines: [added("new")] }] } }]);
  });

  test("reads the merge against its first parent, independently of later commits and disk", async () => {
    const { work } = remoteWithClone();
    const { reader, project } = open(work);
    const target = { project };
    git(env, work, "checkout", "-qb", "topic");
    write(work, "topic", "first parent\n");
    commitAll(env, work, "topic");
    git(env, work, "checkout", "-qb", "other", "origin/main");
    write(work, "other", "merged\n");
    commitAll(env, work, "other");
    git(env, work, "checkout", "-q", "topic");
    git(env, work, "merge", "-q", "--no-edit", "other");
    const commit = git(env, work, "rev-parse", "HEAD").trim();
    write(work, "other", "later\n");
    commitAll(env, work, "later");
    write(work, "extra", "disk\n");
    expect((await reader.baseFiles({ target, commit })).files).toEqual([
      { path: "other", change: "added" },
    ]);
    const diff = await reader.diff({ target, commit, side: "commit", path: "other" });
    expect(diff.diff.hunks?.[0]?.lines).toEqual([added("merged")]);
  });
  test("an origin/HEAD that names a missing branch falls back to origin/main, and no shared history is said plainly", async () => {
    const { work } = remoteWithClone();
    const harness = open(work);
    const listed = () => harness.reader.baseFiles({ target: { project: harness.project } });
    git(env, work, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/gone");
    expect((await listed()).base).toBe("origin/main");
    git(env, work, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/heads/main");
    expect((await listed()).base).toBe("origin/main");
    git(env, work, "checkout", "-q", "--orphan", "other");
    commitAll(env, work, "unrelated");
    const unrelated = await failure(listed());
    expect(unrelated.message).toBe("This branch shares no history with origin/main.");
    const diffed = await failure(harness.diff("a.txt", "base" as Side));
    expect(diffed.message).toBe("This branch shares no history with origin/main.");
  });

  test("a repository with no remote names no base", async () => {
    write(repo, "a.txt", "one\n");
    commitAll(env, repo);
    const harness = open();
    expect(
      await harness.reader.commits({ target: { project: harness.project }, offset: 0 }),
    ).toEqual({ base: null, commits: [], more: false });
    expect(await harness.reader.baseFiles({ target: { project: harness.project } })).toEqual({
      base: null,
      files: [],
      more: false,
    });
    expect((await failure(harness.diff("a.txt", "base" as Side))).code).toBe(errorCode.notFound);
  });

  test("a base comparison reads 500 committed deletions by batch", async () => {
    const { work } = remoteWithClone();
    const paths = Array.from({ length: 500 }, (_, i) => `file-${i}.txt`).sort();
    for (const path of paths) write(work, path, path + "\n");
    commitAll(env, work);
    git(env, work, "push", "origin", "main");
    git(env, work, "switch", "-c", "remove-files");
    git(env, work, "rm", ...paths);
    commitAll(env, work);
    const {
      scene: { reader, project },
      diffCount,
    } = countDiffs(work);
    const target = { project };
    const { files } = await reader.baseFiles({ target });
    expect(files).toEqual(paths.map((path) => ({ path, change: "deleted" })));
    const before = diffCount();
    for (let at = 0; at < paths.length; at += 16) {
      const batch = paths.slice(at, at + 16);
      const { more, ...first } = await reader.diff({
        target,
        side: "base",
        path: batch[0]!,
        more: batch.slice(1).map((path) => ({ path })),
      });
      expect([first, ...(more ?? [])]).toMatchObject(
        batch.map((path) => ({
          diff: { path, change: "deleted", hunks: [{ lines: [removed(path)] }] },
          added: 0,
          removed: 1,
        })),
      );
    }
    expect(diffCount() - before).toBe(Math.ceil(paths.length / 16));
  });

  test("a base batch resolves the merge base once for sixteen files", async () => {
    const { work } = remoteWithClone();
    const paths = Array.from({ length: 16 }, (_, i) => "file-" + i);
    for (const path of paths) write(work, path, "new\n");
    git(env, work, "add", ...paths);
    let merges = 0;
    const { reader, project } = open(work, {
      wrap: (run) => (command) => {
        if (command.args[0] === "merge-base") merges++;
        return run({ ...command, startedAt: command.startedAt - merges * 2000 });
      },
    });
    const answer = await reader.diff({
      target: { project },
      side: "base",
      path: paths[0]!,
      more: paths.slice(1).map((path) => ({ path })),
    });
    expect(merges).toBe(1);
    expect(answer.more).toHaveLength(15);
    expect(answer.more?.every((file) => "diff" in file && file.added === 1)).toBe(true);
  });

  test("lists a recreated base file once as modified even when identical", async () => {
    const { work } = remoteWithClone();
    const { reader, project } = open(work);
    git(env, work, "rm", "--cached", "a.txt");
    const list = () => reader.baseFiles({ target: { project } });
    const expected = [{ path: "a.txt", change: "modified" }];
    expect((await list()).files).toEqual(expected);
    write(work, "a.txt", "two\n");
    expect((await list()).files).toEqual(expected);
  });

  test("opening a recreated base file compares it with the original within the size limit", async () => {
    const { work } = remoteWithClone();
    const { reader, project } = open(work);
    const target = { project };
    git(env, work, "rm", "a.txt");
    write(work, "a.txt", "two\n");
    const { diff } = await reader.diff({ target, path: "a.txt", side: "base" });
    expect(diff).toMatchObject({
      change: "modified",
      hunks: [
        {
          lines: [
            { kind: "removed", text: "one" },
            { kind: "added", text: "two" },
          ],
        },
      ],
    });
    write(work, "a.txt", "one\n");
    const identical = await reader.diff({ target, path: "a.txt", side: "base" });
    expect(identical.diff.hunks).toEqual([]);
    truncateSync(join(work, "a.txt"), 50 * MiB + 1);
    expect(await reader.diff({ target, path: "a.txt", side: "base" })).toMatchObject({
      diff: { change: "modified" },
      shown: "too-large",
      added: null,
      removed: null,
    });
    const staged = await reader.diff({ target, path: "a.txt", side: "staged" });
    expect(staged.diff.change).toBe("deleted");
  });

  test("lists what differs from where the branch left the default branch, and diffs it", async () => {
    const { work } = remoteWithClone();
    const harness = open(work);
    expect(await harness.reader.baseFiles({ target: { project: harness.project } })).toEqual({
      base: "origin/main",
      files: [],
      more: false,
    });
    git(env, work, "remote", "set-head", "origin", "main");
    git(env, work, "checkout", "-q", "-b", "topic");
    write(work, "a.txt", "one\ntwo\n");
    write(work, "b.txt", "new\n");
    commitAll(env, work, "topic");
    write(work, "a.txt", "one  \ntwo\n");
    write(work, "c.txt", "untracked\n");
    const listed = await harness.reader.baseFiles({ target: { project: harness.project } });
    methods["git.baseFiles"].result.parse(listed);
    expect(listed).toEqual({
      base: "origin/main",
      files: [
        { path: "a.txt", change: "modified" },
        { path: "b.txt", change: "added" },
        { path: "c.txt", change: "added" },
      ],
      more: false,
    });
    const created = await harness.diff("c.txt", "base" as Side);
    expect(created.diff.change).toBe("added");
    expect(created.added).toBe(1);
    const full = await harness.diff("a.txt", "base" as Side);
    expect(full.added).toBe(2);
    expect(full.removed).toBe(1);
    const spaced = await harness.reader.diff({
      target: { project: harness.project },
      path: "a.txt",
      side: "base",
      ignoreWhitespace: true,
    });
    expect(spaced.added).toBe(1);
    expect(spaced.removed).toBe(0);
  });
});

describe("files with only whitespace changes", () => {
  type AnySide = "staged" | "unstaged" | "base" | "commit";
  const text = "if (a) {\n  b();\n}\n";
  const spaced = {
    "indent.ts": "if (a) {\n      b();\n}\n",
    "tabs.ts": "if (a) {\n\tb();\n}\n",
    "ends.ts": "if (a) {\r\n  b();\r\n}\r\n",
    "after.ts": "if (a) {   \n  b();\n}\n",
    "inside.ts": "if ( a ) {\n  b( );\n}\n",
    "mixed.ts": "if (a) {\r\n\t b();  \r\n} \r\n",
    "odd names/ü \t\"'\n#.ts": "if (a) {\n    b();\n}\n",
    ":(glob)*.ts": "if (a) {\n    b();\n}\n",
  };
  const wanted = Object.keys(spaced).sort();

  /** Every way a file leaves the list, each together with a change of whitespace. */
  function others(work: string, stage: "before" | "after") {
    if (stage === "before") {
      for (const name of ["real.ts", "gone.ts", "from.ts", "mode.ts", "line.ts", "unline.ts"])
        write(work, name, text);
      write(work, "same.ts", text);
      write(work, "bytes.bin", new Uint8Array([0, 1, 32, 2]));
      write(work, "unline.ts", text + "\n");
      symlinkSync("a  b", join(work, "link"));
      write(work, "type.ts", text);
      return;
    }
    write(work, "real.ts", "if (a) {\n    c();\n}\n");
    rmSync(join(work, "gone.ts"));
    rmSync(join(work, "from.ts"));
    write(work, "to.ts", "if (a) {\n    b();\n}\n");
    write(work, "new.ts", " \n");
    write(work, "mode.ts", "if (a) {\n    b();\n}\n");
    chmodSync(join(work, "mode.ts"), 0o755);
    write(work, "line.ts", "if (a) {\n\n    b();\n}\n");
    write(work, "unline.ts", "if (a) {\n    b();\n}\n");
    write(work, "bytes.bin", new Uint8Array([0, 1, 32, 32, 2]));
    rmSync(join(work, "link"));
    symlinkSync("a b", join(work, "link"));
    rmSync(join(work, "type.ts"));
    symlinkSync("a", join(work, "type.ts"));
  }

  function started() {
    const { work } = remoteWithClone();
    for (const name of wanted) write(work, name, text);
    others(work, "before");
    commitAll(env, work, "Before");
    git(env, work, "push", "-q");
    return work;
  }

  function change(work: string) {
    for (const [name, content] of Object.entries(spaced)) write(work, name, content);
    others(work, "after");
  }

  function askIn(work: string, options?: HarnessOptions) {
    const scene = open(work, options);
    const target = { project: scene.project };
    const ask = async (side: AnySide, commit?: string) => {
      const answer = await scene.reader.whitespaceOnly({ target, side, commit });
      methods["git.whitespaceOnly"].result.parse(answer);
      return answer;
    };
    return { ...scene, target, ask };
  }
  const headOf = (work: string) => git(env, work, "rev-parse", "HEAD").trim();

  test.each<AnySide>(["unstaged", "staged", "base", "commit"])(
    "the %s side names every kind of whitespace and nothing else, as git.diff shows them",
    async (side) => {
      const work = started();
      change(work);
      if (side === "staged") git(env, work, "add", "-A");
      if (side === "commit") commitAll(env, work, "After");
      const { ask, reader, target } = askIn(work);
      const commit = side === "commit" ? headOf(work) : undefined;
      expect(await ask(side, commit)).toEqual({ paths: wanted, more: false });
      const lines = async (path: string) => {
        const { diff } = await reader.diff({
          target,
          path,
          side,
          ignoreWhitespace: true,
          ...(commit && { commit }),
        });
        return diff.hunks?.flatMap((hunk) => hunk.lines).filter((l) => l.kind !== "context");
      };
      for (const path of wanted) expect(await lines(path), path).toEqual([]);
      for (const path of ["real.ts", "line.ts", "unline.ts"])
        expect(await lines(path), path).not.toEqual([]);
    },
  );

  test("staged and later edits of one file are told apart", async () => {
    const work = started();
    write(work, "indent.ts", spaced["indent.ts"]);
    git(env, work, "add", "-A");
    write(work, "indent.ts", spaced["indent.ts"] + "more();\n");
    write(work, "tabs.ts", spaced["tabs.ts"]);
    const { ask } = askIn(work);
    expect((await ask("staged")).paths).toEqual(["indent.ts"]);
    expect((await ask("unstaged")).paths).toEqual(["tabs.ts"]);
    expect((await ask("base")).paths).toEqual(["tabs.ts"]);
  });

  test("a file that was only touched, and one in a conflict, are not named", async () => {
    conflict("one  two", "one   two");
    write(repo, "same.txt", "same\n");
    commitAll(env, repo, "same");
    expect(gitExitCode(env, repo, "merge", "other")).toBe(1);
    write(repo, "x.txt", "one two\n");
    utimesSync(join(repo, "same.txt"), 1, 1);
    const { ask } = askIn(repo);
    for (const side of ["staged", "unstaged"] as const)
      expect(await ask(side)).toEqual({ paths: [], more: false });
  });

  test("a submodule with other whitespace is not named", async () => {
    const { work } = remoteWithClone();
    const inner = join(root, "inner");
    initRepository(env, inner);
    write(inner, "a.txt", "a b\n");
    commitAll(env, inner);
    git(env, work, "-c", "protocol.file.allow=always", "submodule", "add", "-q", inner, "sub");
    commitAll(env, work, "Add it");
    write(work, "sub/a.txt", "a  b\n");
    commitAll(env, join(work, "sub"), "Space");
    expect(await askIn(work).ask("unstaged")).toEqual({ paths: [], more: false });
  });

  test("a folder with no commit, no default branch or no such commit", async () => {
    write(repo, "a.txt", "a b\n");
    git(env, repo, "add", "-A");
    write(repo, "a.txt", "a  b\n");
    const { ask } = askIn(repo);
    expect(await ask("staged")).toEqual({ paths: [], more: false });
    expect(await ask("unstaged")).toEqual({ paths: ["a.txt"], more: false });
    expect(await ask("base")).toEqual({ paths: [], more: false });
    commitAll(env, repo);
    expect(await ask("base")).toEqual({ paths: [], more: false });
    expect(await ask("commit", headOf(repo))).toEqual({ paths: [], more: false });
    expect(await failure(ask("commit", "f".repeat(40)))).toEqual({
      code: errorCode.notFound,
      message: "This commit is no longer on the branch.",
    });
    const folder = join(root, "plain");
    mkdirSync(folder);
    const plain = askIn(folder);
    expect((await failure(plain.ask("staged"))).code).toBe(errorCode.notARepository);
    expect(plain.logs).toEqual([
      expect.stringMatching(/^git\.whitespaceOnly on project .* failed/),
    ]);
  });

  test("a merge is compared with its first parent", async () => {
    const work = started();
    git(env, work, "switch", "-qc", "side");
    write(work, "tabs.ts", spaced["tabs.ts"]);
    commitAll(env, work, "Side");
    git(env, work, "switch", "-q", "main");
    write(work, "indent.ts", spaced["indent.ts"]);
    commitAll(env, work, "Main");
    git(env, work, "merge", "-q", "--no-edit", "side");
    expect((await askIn(work).ask("commit", headOf(work))).paths).toEqual(["tabs.ts"]);
  });

  test("a folder inside the repository names the files of all of it", async () => {
    const work = started();
    write(work, "deep/x.ts", text);
    commitAll(env, work, "Deep");
    write(work, "deep/x.ts", spaced["tabs.ts"]);
    write(work, "tabs.ts", spaced["tabs.ts"]);
    git(env, work, "config", "diff.relative", "true");
    expect((await askIn(join(work, "deep")).ask("unstaged")).paths).toEqual([
      "deep/x.ts",
      "tabs.ts",
    ]);
  });

  test("the list stops at 2,000 files and says that there may be more", async () => {
    const name = (index: number) => `src/${String(index).padStart(4, "0")}.ts`;
    for (let index = 0; index < 2001; index++) write(repo, name(index), "a b\n");
    commitAll(env, repo);
    for (let index = 0; index < 2001; index++) write(repo, name(index), "a  b\n");
    const { ask } = askIn(repo);
    const answer = await ask("unstaged");
    expect(answer.more).toBe(true);
    expect(answer.paths).toEqual(Array.from({ length: 2000 }, (_, index) => name(index)));
    git(env, repo, "checkout", name(2000));
    expect(await ask("unstaged")).toEqual({ paths: answer.paths, more: false });
  });

  test.each(["files", "counts", "other changes"])(
    "a cut list of the %s leaves out what is not certain",
    async (which) => {
      const work = started();
      for (const [name, content] of Object.entries(spaced)) write(work, name, content);
      for (const name of ["line.ts", "real.ts", "same.ts", "type.ts", "unline.ts"])
        write(work, name, "other\n");
      const cuts = (args: readonly string[]) =>
        which === "files"
          ? args.includes("--raw")
          : args.includes("--numstat") &&
            args.includes("--ignore-all-space") === (which === "other changes");
      const maxStdout = which === "files" ? 190 : 45;
      const { ask } = askIn(work, {
        wrap: (run) => (command) => run(cuts(command.args) ? { ...command, maxStdout } : command),
      });
      const answer = await ask("unstaged");
      expect(answer.more).toBe(true);
      expect(answer.paths.length).toBeGreaterThan(0);
      expect(answer.paths.length).toBeLessThan(wanted.length);
      expect(wanted).toEqual(expect.arrayContaining(answer.paths));
    },
  );

  test("a Git that gives such a file no counts and one that gives it zeroes answer the same", async () => {
    const work = started();
    change(work);
    const answers = [];
    for (const zeroes of [false, true]) {
      const { ask } = askIn(work, {
        wrap: (run) => async (command) => {
          const output = await run(command);
          if (!command.args.includes("--ignore-all-space")) return output;
          const kept = output.stdout
            .toString("latin1")
            .split("\0")
            .filter((record) => record && !record.startsWith("0\t0\t"));
          const more = zeroes ? wanted.map((path) => `0\t0\t${latin1(path)}`) : [];
          const records = [...kept, ...more].map((record) => `${record}\0`).join("");
          return { ...output, stdout: Buffer.from(records, "latin1") };
        },
      });
      answers.push(await ask("unstaged"));
    }
    expect(answers).toEqual([
      { paths: wanted, more: false },
      { paths: wanted, more: false },
    ]);
  });

  test("it asks Git a few times for the whole folder, and leaves the index alone", async () => {
    const work = started();
    change(work);
    const index = readFileSync(join(work, ".git", "index"));
    let runs = 0;
    const { ask } = askIn(work, {
      wrap: (run) => (command) => {
        runs++;
        return run(command);
      },
    });
    await ask("unstaged");
    expect(runs).toBeLessThan(6);
    expect(readFileSync(join(work, ".git", "index"))).toEqual(index);
  });
});

test("blank context keeps the following edits even when Git suppresses its space", async () => {
  write(repo, "a", "one\n\nbefore\n");
  commitAll(env, repo);
  git(env, repo, "config", "diff.suppressBlankEmpty", "true");
  write(repo, "a", "one\n\nafter\n");
  const { diff } = await open().diff("a", "unstaged");
  expect(diff.hunks?.[0]?.lines).toEqual([
    context("one"),
    context(""),
    removed("before"),
    added("after"),
  ]);
});

test("a directory replacing a file keeps the parent deletion separate from its children", async () => {
  const { work } = remoteWithClone();
  git(env, work, "rm", "a.txt");
  write(work, "a.txt/index", "child\n");
  git(env, work, "add", ".");
  const { reader, project } = open(work);
  for (const side of ["base", "staged"] as const) {
    const read = (path: string) => reader.diff({ target: { project }, path, side });
    expect(await read("a.txt")).toMatchObject({
      added: 0,
      removed: 1,
      diff: { change: "deleted", hunks: [{ lines: [removed("one")] }] },
    });
    expect(await read("a.txt/index")).toMatchObject({
      added: 1,
      removed: 0,
      diff: { change: "added", hunks: [{ lines: [added("child")] }] },
    });
  }
});

test("a commit replacing a directory with a file shows only the new file at its literal path", async () => {
  const path = "config[1]";
  write(repo, path + "/index", "old\n");
  commitAll(env, repo);
  git(env, repo, "rm", "-r", "--", path);
  write(repo, path, "new\n");
  commitAll(env, repo);
  const commit = git(env, repo, "rev-parse", "HEAD").trim();
  const { reader, project } = open();
  expect(await reader.diff({ target: { project }, path, side: "commit", commit })).toMatchObject({
    added: 1,
    removed: 0,
    diff: { change: "added", hunks: [{ lines: [added("new")] }] },
  });
});

test("a staged rename can leave a directory behind at the old path", async () => {
  write(repo, "config", "original\n");
  commitAll(env, repo);
  git(env, repo, "mv", "config", "settings");
  write(repo, "config/index", "child\n");
  git(env, repo, "add", ".");
  expect(await open().diff("settings", "staged", "config")).toMatchObject({
    added: 0,
    removed: 0,
    diff: { change: "renamed", oldPath: "config", hunks: [] },
  });
});

test("a staged file and directory swap keeps each rename separate", async () => {
  write(repo, "settings", "settings\n");
  write(repo, "config/index", "index\n");
  commitAll(env, repo);
  git(env, repo, "mv", "settings", "temp");
  git(env, repo, "mv", "config", "settings");
  git(env, repo, "mv", "temp", "config");
  const scene = open();
  for (const [path, oldPath] of [
    ["config", "settings"],
    ["settings/index", "config/index"],
  ] as const) {
    expect(await scene.diff(path, "staged", oldPath)).toMatchObject({
      added: 0,
      removed: 0,
      diff: { change: "renamed", oldPath, path, hunks: [] },
    });
  }
});

describe("branch review in a partial clone", () => {
  function partialClone() {
    write(repo, "old", numbered("line", 10));
    write(repo, "text", "hello\n");
    write(repo, "logo.png", Buffer.from([0, 1]));
    commitAll(env, repo);
    git(env, repo, "switch", "-c", "topic");
    git(env, repo, "mv", "old", "new");
    write(repo, "new", numbered("line", 10) + "extra\n");
    write(repo, "text", " hello\n");
    write(repo, "logo.png", Buffer.from([0, 2]));
    commitAll(env, repo, "Move and edit");
    git(env, repo, "switch", "main");
    git(env, repo, "config", "uploadpack.allowFilter", "true");
    const work = join(root, "partial");
    git(
      env,
      root,
      "clone",
      "-q",
      "--filter=blob:none",
      "-b",
      "topic",
      pathToFileURL(repo).href,
      work,
    );
    const missing = git(env, work, "rev-list", "--objects", "--missing=print", "HEAD");
    expect(missing).toContain("?" + git(env, repo, "rev-parse", "main:old").trim());
    const { reader, project, sessionIn } = open(work);
    const commit = git(env, work, "rev-parse", "HEAD").trim();
    return { reader, target: { session: sessionIn(project) }, commit, work };
  }

  const rename = { path: "new", oldPath: "old", change: "renamed" };
  test.each(["base", "commit"])("%s files recognise an edited rename", async (side) => {
    const { reader, target, commit } = partialClone();
    const result =
      side === "base"
        ? await reader.baseFiles({ target, comparison: "auto" })
        : await reader.baseFiles({ target, commit, details: true });
    expect(result.base).toBe(side === "base" ? "origin/main" : commit);
    expect(result.files).toContainEqual(rename);
    if (side === "commit") expect(result.details?.message.trim()).toBe("Move and edit");
  });

  test.each(["base", "commit"] as const)("%s diffs read the previous blob", async (side) => {
    const { reader, target, commit } = partialClone();
    const file = { target, path: "new", oldPath: "old" };
    const result =
      side === "base"
        ? await reader.diff({ ...file, side, comparison: "auto" })
        : await reader.diff({ ...file, side, commit });
    expect(result.diff).toMatchObject(rename);
    expect(result.diff.hunks?.[0]?.lines).toContainEqual(added("extra"));
  });

  test("a recreated file compares against its original blob", async () => {
    const { reader, target, work } = partialClone();
    git(env, work, "rm", "--cached", "text");
    const result = await reader.diff({ target, side: "base", comparison: "auto", path: "text" });
    expect(result.diff.hunks?.[0]?.lines).toEqual([removed("hello"), added(" hello")]);
  });

  test("whitespace review reads the original text", async () => {
    const { reader, target } = partialClone();
    const result = await reader.whitespaceOnly({ target, side: "base", comparison: "auto" });
    expect(result.paths).toEqual(["text"]);
  });

  test("the before image can be read directly from the chosen base", async () => {
    const { reader, target } = partialClone();
    const source = {
      kind: "change",
      ...target,
      path: "logo.png",
      side: "base",
      end: "before",
    } as const;
    const result = await reader.changedFile(
      { ...source, comparison: { remote: "origin", name: "main" } },
      100,
      () => new MethodError(errorCode.tooLarge, "Too large"),
    );
    expect(result).toEqual({ kind: "bytes", bytes: Buffer.from([0, 1]) });
  });
});

describe("local branch review", () => {
  test("automatic uses the fork point and includes all open edits once, and explicit bases never fall back", async () => {
    const { reader, project } = open();
    const target = { project };
    const comparison = "auto" as const;
    const local = { name: "start", remote: null };
    const files = () => reader.baseFiles({ target, comparison });
    expect(await files()).toEqual({ base: null, files: [], more: false });
    write(repo, "a", "one\n");
    commitAll(env, repo);
    expect(await files()).toEqual({ base: "main", files: [], more: false });
    expect(await reader.baseFiles({ target })).toEqual({ base: null, files: [], more: false });
    git(env, repo, "branch", "topic");
    write(repo, "base-only", "main");
    commitAll(env, repo);
    git(env, repo, "switch", "topic");
    expect(await reader.commits({ target, comparison, offset: 0 })).toMatchObject({
      scope: "branch",
      commits: [],
    });
    write(repo, "a", "two\n");
    commitAll(env, repo);
    git(env, repo, "branch", "start");
    write(repo, "staged", "hello");
    git(env, repo, "add", "staged");
    write(repo, "staged", "changed again");
    write(repo, "a", "three\n");
    write(repo, "new", "text");
    expect((await files()).files.map((f) => f.path)).toEqual(["a", "new", "staged"]);
    const diff = (base: "auto" | typeof local) =>
      reader.diff({ target, comparison: base, path: "a", side: "base" });
    expect((await diff(comparison)).diff.hunks?.[0]?.lines).toEqual([
      removed("one"),
      added("three"),
    ]);
    expect((await diff(local)).diff.hunks?.[0]?.lines).toEqual([removed("two"), added("three")]);
    expect((await reader.commits({ target, comparison: local, offset: 0 })).commits).toEqual([]);
    git(env, repo, "branch", "-m", "start", "renamed");
    await expect(diff(local)).rejects.toThrow(/no longer available/);
    const tree = git(env, repo, "rev-parse", "HEAD^{tree}").trim();
    const rootId = git(env, repo, "commit-tree", tree, "-m", "Unrelated").trim();
    git(env, repo, "branch", "start", rootId);
    await expect(reader.commits({ target, comparison: local, offset: 0 })).rejects.toThrow(
      /no history/,
    );
    git(env, repo, "branch", "-m", "main", "master");
    expect((await files()).base).toBe("master");
    git(env, repo, "branch", "-m", "master", "original");
    expect((await files()).base).toBe("HEAD");
    expect((await reader.commits({ target, comparison, offset: 0 })).scope).toBe("history");
  });
  test("whitespace and image reads use the selected base", async () => {
    const { reader, project, sessionIn } = open();
    const session = sessionIn(project);
    write(repo, "text", "original");
    write(repo, "logo.png", Buffer.from([0, 1]));
    commitAll(env, repo);
    git(env, repo, "switch", "-c", "topic");
    write(repo, "text", "next");
    write(repo, "logo.png", Buffer.from([0, 2]));
    commitAll(env, repo);
    write(repo, "text", " next");
    write(repo, "logo.png", Buffer.from([0, 3]));
    const selected = { name: "topic", remote: null };
    for (const comparison of ["auto", selected] as const) {
      const side = "base" as const;
      const hidden = await reader.whitespaceOnly({ target: { session }, side, comparison });
      expect(hidden.paths).toEqual(comparison === "auto" ? [] : ["text"]);
      const image = await reader.changedFile(
        { kind: "change", path: "logo.png", session, side, comparison, end: "before" },
        100,
        () => new MethodError(errorCode.tooLarge, "Too large"),
      );
      expect(image).toEqual({
        kind: "bytes",
        bytes: Buffer.from([0, comparison === "auto" ? 1 : 2]),
      });
    }
  });
  test.each(["base", "commit"] as const)(
    "%s reviews a rename into the old path's new directory",
    async (side) => {
      const { reader, project } = open();
      const target = { project };
      write(repo, "notes", "original line\n");
      commitAll(env, repo);
      git(env, repo, "switch", "-c", "topic");
      git(env, repo, "rm", "notes");
      write(repo, "notes/main", "original line\nextra\n");
      write(repo, "notes/other", "child\n");
      commitAll(env, repo);
      const commit = git(env, repo, "rev-parse", "HEAD").trim();
      const list =
        side === "base"
          ? await reader.baseFiles({ target, comparison: "auto" })
          : await reader.baseFiles({ target, commit, details: true });
      const file = { path: "notes/main", oldPath: "notes" };
      const child = { path: "notes/other" };
      expect(list.files).toContainEqual({ ...file, change: "renamed" });
      expect(list.files).toContainEqual({ ...child, change: "added" });
      const request =
        side === "base" ? { target, side, comparison: "auto" as const } : { target, side, commit };
      const result = await reader.diff({ ...request, ...file, more: [child] });
      expect(result).toMatchObject({
        added: 1,
        removed: 0,
        diff: {
          ...file,
          change: "renamed",
          hunks: [{ lines: [context("original line"), added("extra")] }],
        },
      });
      expect(result.more).toMatchObject([
        {
          added: 1,
          removed: 0,
          diff: { ...child, change: "added", hunks: [{ lines: [added("child")] }] },
        },
      ]);
      await expect(reader.diff({ ...request, ...child, oldPath: "notes" })).rejects.toThrow(
        /rename/,
      );
    },
  );

  test("a rename without line edits and its full message are read from the commit", async () => {
    const { reader, project } = open();
    const target = { project };
    write(repo, "first", "hello\n");
    commitAll(env, repo);
    git(env, repo, "switch", "-c", "topic");
    git(env, repo, "mv", "first", "last");
    const message = "Rename\n\n" + "explanation ".repeat(500);
    git(env, repo, "commit", "-qm", message);
    const commit = git(env, repo, "rev-parse", "HEAD").trim();
    const renamed = { path: "last", oldPath: "first", change: "renamed" };
    expect((await reader.baseFiles({ target, comparison: "auto" })).files).toEqual([renamed]);
    const baseFile = { target, side: "base" as const, comparison: "auto" as const, path: "last" };
    expect((await reader.diff({ ...baseFile, oldPath: "first" })).diff).toMatchObject(renamed);
    await expect(reader.diff({ ...baseFile, oldPath: "wrong" })).rejects.toThrow(/rename/);
    write(repo, "last", "later");
    const result = await reader.baseFiles({ target, commit, details: true });
    expect(result.files).toEqual([renamed]);
    expect(result.details?.message.trim()).toBe(message.trim());
    expect(result.details?.author).toContain("Ada Test");
    expect(result.details?.authoredAt).toBe(
      Number(git(env, repo, "log", "-1", "--format=%at")) * 1000,
    );
    expect(
      (await reader.diff({ target, side: "commit", commit, path: "last", oldPath: "first" })).diff,
    ).toMatchObject({ ...renamed, hunks: [] });
  });
  test("automatic history reads 205 commits across five pages without gaps", async () => {
    const { reader, project } = open();
    const target = { project };
    for (let n = 1; n <= 205; n++) git(env, repo, "commit", "--allow-empty", "-qm", "Step " + n);
    const all: string[] = [];
    for (let page = 0; page < 5; page++) {
      const result = await reader.commits({ target, comparison: "auto", offset: all.length });
      expect(result.scope).toBe("history");
      expect(result.more).toBe(page !== 4);
      all.push(...result.commits.map((c) => c.id));
    }
    expect(all).toHaveLength(205);
    expect(all).toEqual(git(env, repo, "rev-list", "HEAD").trim().split("\n"));
  });
});

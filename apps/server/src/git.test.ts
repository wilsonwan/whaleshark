import { spawnSync } from "node:child_process";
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
import {
  encodeMessage,
  errorCode,
  maxFrameLength,
  methods,
  type GitStatusEntry,
} from "@whaleshark/protocol";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { GitReader, maxDiffAnswerBytes } from "./git.ts";
import { gitOptions, gitRunner, type RunGit } from "./git-run.ts";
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
  environment?: GitEnvironment;
  wrap?: (run: RunGit) => RunGit;
}

type Side = "staged" | "unstaged";

function open(path = repo, options: HarnessOptions = {}) {
  const db = memoryDatabase();
  const paths = new Map<string, string>();
  const logs: string[] = [];
  const environment = options.environment ?? env;
  const run = gitRunner({
    environment: () => Promise.resolve(environment),
    clock: systemSessionClock,
  });
  const reader = new GitReader({
    runGit: options.wrap?.(run) ?? run,
    clock: systemSessionClock,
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
    const id = randomUUID();
    db.prepare("INSERT INTO projects (id, name, path) VALUES (?, 'Project', ?)").run(id, folder);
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

  test("a repository with SHA-256 ids gives a head of 64 characters", async () => {
    const wide = join(root, "wide");
    git(env, root, "init", "-q", "--object-format=sha256", wide);
    write(wide, "a.txt", "x\n");
    commitAll(env, wide);
    expect((await open(wide).repository()).head).toMatch(/^[0-9a-f]{64}$/);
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

  test("a branch named outside ASCII is given as it is", async () => {
    write(repo, "a.txt", "x\n");
    commitAll(env, repo);
    git(env, repo, "checkout", "-q", "-b", "f\u00e9e/\u65e5\u672c");
    expect((await open().repository()).branch).toBe("f\u00e9e/\u65e5\u672c");
  });

  test("a branch up to date with its upstream is ahead and behind by nothing", async () => {
    const { work } = remoteWithClone();
    expect((await open(work).repository()).upstream).toEqual({
      name: "origin/main",
      gone: false,
      ahead: 0,
      behind: 0,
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

  test("a conflict where one side removed lines counts those lines as removed", async () => {
    write(repo, "x.txt", "keep\ngone\nend\n");
    commitAll(env, repo, "base");
    git(env, repo, "checkout", "-q", "-b", "other");
    write(repo, "x.txt", "keep\ngone\nend\ntheirs\n");
    commitAll(env, repo, "other");
    git(env, repo, "checkout", "-q", "main");
    write(repo, "x.txt", "keep\nend\nours\n");
    commitAll(env, repo, "main");
    expect(gitExitCode(env, repo, "merge", "-q", "other")).toBe(1);
    write(repo, "x.txt", "keep\nresolved\nend\n");
    const unstaged = await open().diff("x.txt", "unstaged");
    expect(unstaged.shown).toBe(true);
    const lines = unstaged.diff.hunks?.flatMap((hunk) => hunk.lines) ?? [];
    expect(lines.some((line) => line.kind === "removed")).toBe(true);
    expect(lines.some((line) => line.kind === "added" && line.text === "resolved")).toBe(true);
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

  test("a rebase with the apply backend is a rebase too", async () => {
    conflict("main", "topic");
    git(env, repo, "checkout", "-q", "other");
    expect(gitExitCode(env, repo, "rebase", "-q", "--apply", "main")).toBe(1);
    expect(existsSync(join(repo, ".git", "rebase-apply"))).toBe(true);
    const repository = await open().repository();
    expect(repository.operation).toBe("rebase");
    expect(repository.branch).toBeNull();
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

  test("5,000 untracked files give 1,000 entries, the first by path, and all 5,000 in the counts", async () => {
    for (let index = 0; index < 5000; index++) {
      writeFileSync(join(repo, `u${String(index).padStart(4, "0")}.txt`), "x\n");
    }
    const repository = await open().repository();
    expect(repository.entries).toHaveLength(1000);
    expect(paths(repository.entries)).toEqual(
      Array.from({ length: 1000 }, (_, index) => `u${String(index).padStart(4, "0")}.txt`),
    );
    expect(repository.truncated).toBe(true);
    expect(repository.complete).toBe(true);
    expect(repository.counts.untracked).toBe(5000);
  });

  test("a cut list keeps conflicts, then staged files, then other changes, then untracked files", async () => {
    for (let index = 0; index < 2500; index++) {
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
    for (let index = 0; index < 2500; index++) {
      writeFileSync(join(repo, `t${String(index).padStart(4, "0")}.txt`), "y\n");
    }
    write(repo, "zs.txt", "staged\n");
    git(env, repo, "add", "zs.txt");
    for (let index = 0; index < 1200; index++) {
      writeFileSync(join(repo, `a${String(index).padStart(4, "0")}.txt`), "u\n");
    }
    const repository = await open().repository();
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
      unstaged: 2500,
      untracked: 1200,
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
      "with space.txt",
      "new\nline.txt",
      "tab\there.txt",
      'quote"mark.txt',
      "back\\slash.txt",
      "-leading-dash.txt",
      ":leading-colon.txt",
      "glob*.txt",
      "[ab].txt",
      "café 日本語 \u{1f40b}.txt",
      "a dir/with space.txt",
      "'single'.txt",
      "back`tick$dollar.txt",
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

    test("is read as it is for a rename, in the old path and the new", async () => {
      const oldName = "old name\nwith newline.txt";
      const newName = ":-new\ttab.txt";
      write(repo, oldName, numbered("line ", 20));
      commitAll(env, repo);
      git(env, repo, "mv", oldName, newName);
      write(repo, newName, `${numbered("line ", 20)}more\n`);
      git(env, repo, "--literal-pathspecs", "add", newName);
      const scene = open();
      const repository = await scene.repository();
      expect(repository.entries).toEqual([
        {
          kind: "changed",
          path: newName,
          oldPath: oldName,
          staged: "renamed",
          unstaged: null,
          submodule: false,
        },
      ]);
      const diff = await scene.diff(newName, "staged", oldName);
      expect(diff.diff).toMatchObject({ change: "renamed", path: newName, oldPath: oldName });
      expect(
        diff.diff.hunks?.flatMap((hunk) => hunk.lines).filter((line) => line.kind !== "context"),
      ).toEqual([added("more")]);
      expect(diff).toMatchObject({ added: 1, removed: 0 });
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

  test("a status whose output passes 32 MiB is cut, incomplete, and answered", async () => {
    const deep = Array.from({ length: 15 }, () => "d".repeat(250)).join("/");
    mkdirSync(join(repo, deep), { recursive: true });
    const total = 9000;
    for (let index = 0; index < total; index++) {
      writeFileSync(join(repo, deep, `${"f".repeat(240)}${String(index).padStart(5, "0")}`), "");
    }
    const repository = await open().repository();
    expect(repository.complete).toBe(false);
    expect(repository.entries).toHaveLength(1000);
    expect(repository.truncated).toBe(true);
    expect(repository.counts.untracked).toBeGreaterThan(8000);
    expect(repository.counts.untracked).toBeLessThan(total);
    const recordBytes = 2 + deep.length + 1 + 245 + 1;
    expect(repository.counts.untracked * recordBytes).toBeLessThanOrEqual(32 * MiB);
    expect((repository.counts.untracked + 1) * recordBytes).toBeGreaterThan(32 * MiB - 4096);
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

  test("a request names at most 31 more files", () => {
    const params = (count: number) => ({
      target: { project: "p" },
      path: "a.txt",
      side: "unstaged",
      more: Array.from({ length: count }, (_, index) => ({ path: `f${index}.txt` })),
    });
    expect(methods["git.diff"].params.safeParse(params(31)).success).toBe(true);
    expect(methods["git.diff"].params.safeParse(params(32)).success).toBe(false);
    expect(
      methods["git.diff"].params.safeParse({ ...params(1), more: [{ path: "b", oldPath: "c" }] })
        .success,
    ).toBe(false);
  });

  test("a staged path that names a folder of one changed file is not found", async () => {
    write(repo, "src/a.txt", "a\n");
    commitAll(env, repo);
    write(repo, "src/a.txt", "a\nstaged\n");
    git(env, repo, "add", "src");
    expect((await failure(open().diff("src", "staged"))).code).toBe(errorCode.notFound);
  });

  test("a staged path that is neither changed nor in the index is not found", async () => {
    write(repo, "f.txt", "x\n");
    commitAll(env, repo);
    expect((await failure(open().diff("other.txt", "staged"))).code).toBe(errorCode.notFound);
  });

  test("a path with no change on a side gives no hunks and zero counts", async () => {
    write(repo, "f.txt", "x\n");
    commitAll(env, repo);
    const scene = open();
    for (const side of ["staged", "unstaged"] as const) {
      expect(await scene.diff("f.txt", side)).toEqual({
        diff: { change: "modified", path: "f.txt", binary: false, hunks: [], linesOmitted: 0 },
        shown: true,
        added: 0,
        removed: 0,
      });
    }
  });

  test("a staged rename with changes shows the rename and the changed lines", async () => {
    write(repo, "old.txt", numbered("line ", 30));
    commitAll(env, repo);
    git(env, repo, "mv", "old.txt", "new.txt");
    write(repo, "new.txt", numbered("line ", 30).replace("line 15\n", "line fifteen\n"));
    git(env, repo, "add", "new.txt");
    const scene = open();
    const repository = await scene.repository();
    expect(repository.entries).toEqual([
      {
        kind: "changed",
        path: "new.txt",
        oldPath: "old.txt",
        staged: "renamed",
        unstaged: null,
        submodule: false,
      },
    ]);
    const diff = await scene.diff("new.txt", "staged", "old.txt");
    expect(diff).toEqual({
      diff: {
        change: "renamed",
        path: "new.txt",
        oldPath: "old.txt",
        binary: false,
        hunks: [
          {
            oldStart: 12,
            newStart: 12,
            lines: [
              context("line 12"),
              context("line 13"),
              context("line 14"),
              removed("line 15"),
              added("line fifteen"),
              context("line 16"),
              context("line 17"),
              context("line 18"),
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

  test("a byte order mark and a carriage return are kept in the text of a line", async () => {
    write(repo, "f.txt", "\ufeffone\r\ntwo\r\n");
    expect((await open().diff("f.txt", "unstaged")).diff.hunks?.[0]?.lines).toEqual([
      added("\ufeffone\r"),
      added("two\r"),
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

  test("a file of 30,000 changed lines is too large, with its counts", async () => {
    write(repo, "long.txt", numbered("old ", 30_000));
    commitAll(env, repo);
    write(repo, "long.txt", numbered("new ", 30_000));
    write(repo, "added.txt", numbered("line ", 30_000));
    const scene = open();
    expect(await scene.diff("added.txt", "unstaged")).toEqual({
      diff: { change: "added", path: "added.txt", binary: true, linesOmitted: 0 },
      shown: "too-large",
      added: 30_000,
      removed: 0,
    });
    expect(await scene.diff("long.txt", "unstaged")).toMatchObject({
      shown: "too-large",
      added: 30_000,
      removed: 30_000,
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
    write(repo, "edge.bin");
    truncateSync(join(repo, "edge.bin"), 50 * MiB);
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
    expect((await scene.diff("edge.bin", "unstaged")).shown).toBe("binary");
    expect(readFileSync(log, "utf8")).toMatch(/(^| )diff /m);
  });

  test("a diff asks Git with the fixed options, then the paths after --", async () => {
    const log = join(root, "git.log");
    writeGitWrapper(join(root, "bin"), env, `printf '%s\\n' "$*" >> '${log}'`);
    write(repo, "f.txt", "x\n");
    commitAll(env, repo);
    write(repo, "f.txt", "y\n");
    const scene = open(repo, { environment: { ...env, PATH: pathWith(env, join(root, "bin")) } });
    await scene.diff("f.txt", "unstaged");
    await scene.diff("f.txt", "staged");
    const lines = readFileSync(log, "utf8")
      .split("\n")
      .filter((line) => line !== "");
    const commands = lines.filter((line) => line.startsWith(`${gitOptions.join(" ")} `));
    expect(commands).toHaveLength(lines.length);
    const diffs = commands.filter((line) => line.includes(" diff "));
    expect(diffs).toHaveLength(4);
    for (const line of diffs) {
      expect(line).toContain("--no-color --no-ext-diff --no-textconv --no-relative --find-renames");
      expect(line).toContain("--src-prefix=a/ --dst-prefix=b/");
      expect(line).toMatch(/ -- f\.txt$/);
    }
    const patches = diffs.filter((line) => line.includes("--unified=3"));
    expect(patches).toHaveLength(2);
    expect(diffs.filter((line) => line.includes("--raw --numstat -z"))).toHaveLength(2);
    expect(diffs.filter((line) => line.includes(" --cached "))).toHaveLength(2);
  });
});

describe("paths", () => {
  const params = (path: string, extra: Record<string, unknown> = {}) => ({
    target: { project: randomUUID() },
    path,
    side: "staged",
    ...extra,
  });

  test.each([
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
  ])("the path %j is rejected by the method's schema", (path) => {
    expect(methods["git.diff"].params.safeParse(params(path)).success).toBe(false);
    expect(methods["git.diff"].params.safeParse(params("ok", { oldPath: path })).success).toBe(
      false,
    );
  });

  test("a path of 4,096 characters is accepted and one of 4,097 is not", () => {
    for (const [length, accepted] of [
      [4096, true],
      [4097, false],
    ] as const) {
      const path = "a".repeat(length);
      expect(methods["git.diff"].params.safeParse(params(path)).success).toBe(accepted);
      expect(methods["git.diff"].params.safeParse(params("ok", { oldPath: path })).success).toBe(
        accepted,
      );
    }
  });

  test.each(["a", "a/b", ".github/x", ".gitignore", "..a", "a/.gitkeep", "-x", ":x"])(
    "the path %j is accepted",
    (path) => {
      expect(methods["git.diff"].params.safeParse(params(path)).success).toBe(true);
    },
  );

  test("an old path is accepted only on the staged side", () => {
    expect(methods["git.diff"].params.safeParse(params("a", { oldPath: "b" })).success).toBe(true);
    expect(
      methods["git.diff"].params.safeParse(params("a", { oldPath: "b", side: "unstaged" })).success,
    ).toBe(false);
  });

  test("a target with both or neither of project and session is rejected", () => {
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

  test("an untracked link whose text is not UTF-8 is not shown", async () => {
    shell(env, repo, 'ln -s "$(printf "to-\\377")" odd');
    expect(await open().diff("odd", "unstaged")).toMatchObject({ shown: "not-utf8" });
  });

  test("a file that is not there is not found", async () => {
    write(repo, "a.txt", "x\n");
    commitAll(env, repo);
    const scene = open();
    expect((await failure(scene.diff("missing.txt", "unstaged"))).code).toBe(errorCode.notFound);
    expect((await failure(scene.diff("dir/missing.txt", "unstaged"))).code).toBe(
      errorCode.notFound,
    );
  });
});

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
      expect(await scene.status(), folder).toEqual({ folder, repository: null });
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

  test("a project folder that is now a file is not found", async () => {
    const scene = open();
    rmSync(repo, { recursive: true });
    writeFileSync(repo, "x");
    expect((await failure(scene.status())).code).toBe(errorCode.notFound);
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

  test("a session works in its project's folder", async () => {
    write(repo, "a.txt", "x\n");
    const scene = open();
    const session = scene.sessionIn(scene.project);
    const byProject = await scene.status();
    const bySession = await scene.status({ session });
    expect(bySession).toEqual(byProject);
    expect(bySession.repository?.entries).toEqual([
      { kind: "untracked", path: "a.txt", submodule: false },
    ]);
    expect(await scene.diff("a.txt", "unstaged", undefined, { session })).toEqual(
      await scene.diff("a.txt", "unstaged"),
    );
  });

  test("a project or a session that does not exist is not found, and its id is not in the message", async () => {
    const scene = open();
    const missing = randomUUID();
    for (const target of [{ project: missing }, { session: missing }]) {
      for (const refused of [
        await failure(scene.status(target)),
        await failure(scene.diff("a.txt", "staged", undefined, target)),
      ]) {
        expect(refused.code).toBe(errorCode.notFound);
        expect(refused.message).not.toContain(missing);
      }
    }
  });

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

  test("a call that succeeds logs nothing", async () => {
    write(repo, "a.txt", "x\n");
    const scene = open();
    await scene.status();
    await scene.diff("a.txt", "unstaged");
    expect(scene.logs).toEqual([]);
  });
});

describe("the parser of a status", () => {
  test("reads a million records within an 80 MiB heap, because it keeps only the entries it may list", () => {
    const script = `
      const { parseStatus } = await import(process.argv[1]);
      const count = 1_000_000;
      const head = "# branch.head main\\0";
      const output = Buffer.alloc(head.length + count * 10);
      let at = output.write(head);
      for (let index = 0; index < count; index++) {
        at += output.write("? f" + String(index).padStart(6, "0") + "\\0", at);
      }
      const status = parseStatus(output, false);
      console.log(JSON.stringify([status.entries.length, status.counts.untracked, status.truncated]));
    `;
    const parser = new URL("./git-status.ts", import.meta.url).href;
    const run = spawnSync(
      process.execPath,
      ["--max-old-space-size=80", "--input-type=module", "-e", script, parser],
      { encoding: "utf8", env: { PATH: env.PATH }, timeout: 30_000, killSignal: "SIGKILL" },
    );
    expect(run.stderr.slice(0, 300)).toBe("");
    expect(JSON.parse(run.stdout)).toEqual([1000, 1_000_000, true]);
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

describe("changes against the base branch", () => {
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
    expect(await harness.reader.baseFiles({ target: { project: harness.project } })).toEqual({
      base: null,
      files: [],
      more: false,
    });
    expect((await failure(harness.diff("a.txt", "base" as Side))).code).toBe(errorCode.notFound);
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

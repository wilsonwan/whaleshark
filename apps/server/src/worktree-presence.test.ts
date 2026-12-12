import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import {
  commitAll,
  git,
  initRepository,
  testGitEnvironment,
  write,
  type GitEnvironment,
} from "./git-test-support.ts";
import { TestClock } from "./test-sessions.ts";
import {
  markFile,
  presenceLimitMs,
  systemPresenceFiles,
  WorktreePresence,
} from "./worktree-presence.ts";

let root: string;
let env: GitEnvironment;
let repo: string;
let worktree: { id: string; folder: string; sessionFolder: string; repository: string };

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "ws-")));
  env = testGitEnvironment(root);
  repo = join(root, "repo");
  initRepository(env, repo);
  write(repo, "a.txt", "one\n");
  commitAll(env, repo, "first");
  const folder = join(root, "worktrees", "linked");
  git(env, repo, "worktree", "add", "-q", "-b", "linked", folder);
  worktree = { id: "w1", folder, sessionFolder: folder, repository: join(repo, ".git") };
  writeFileSync(join(worktree.repository, "worktrees", "linked", markFile), worktree.id);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function presence(files = systemPresenceFiles) {
  const clock = new TestClock();
  const logs: string[] = [];
  return {
    clock,
    logs,
    presence: new WorktreePresence({ clock, log: (line) => logs.push(line), files }),
  };
}

describe("whether a worktree is present", () => {
  test("a linked worktree of the repository is present", async () => {
    expect(await presence().presence.present(worktree)).toBe(true);
  });

  test("one made again at the same path, with no mark or another's, is not", async () => {
    const { presence: check } = presence();
    git(env, repo, "worktree", "remove", worktree.folder);
    git(env, repo, "worktree", "add", "-q", worktree.folder, "linked");
    const mark = join(worktree.repository, "worktrees", "linked", markFile);
    expect(existsSync(mark)).toBe(false);
    expect(await check.present(worktree)).toBe(false);
    writeFileSync(mark, "w2");
    expect(await check.present(worktree)).toBe(false);
    writeFileSync(mark, "w1");
    expect(await check.present(worktree)).toBe(true);
  });

  test("one moved with Git, with its old .git file in a new folder at the old path, is not", async () => {
    const { presence: check } = presence();
    const link = readFileSync(join(worktree.folder, ".git"));
    git(env, repo, "worktree", "move", worktree.folder, join(root, "moved"));
    write(worktree.folder, ".git", link);
    expect(await check.present(worktree)).toBe(false);
  });

  test("one whose session folder is gone, is a file, or is reached through a link, is not", async () => {
    const { presence: check } = presence();
    write(worktree.folder, "app/web/main.ts", "export {};\n");
    const app = join(worktree.folder, "app");
    const inApp = { ...worktree, sessionFolder: join(app, "web") };
    expect(await check.present(inApp)).toBe(true);
    const away = join(root, "away");
    renameSync(app, away);
    expect(await check.present(inApp)).toBe(false);
    symlinkSync(away, app);
    expect(await check.present(inApp)).toBe(false);
    rmSync(app);
    write(app, "web", "a file\n");
    expect(await check.present(inApp)).toBe(false);
  });

  test("one deleted, moved, or removed with Git outside the server is not", async () => {
    const { presence: check } = presence();
    const moved = join(root, "moved");
    renameSync(worktree.folder, moved);
    expect(await check.present(worktree)).toBe(false);
    renameSync(moved, worktree.folder);
    expect(await check.present(worktree)).toBe(true);
    git(env, repo, "worktree", "remove", worktree.folder);
    expect(await check.present(worktree)).toBe(false);
    git(env, repo, "worktree", "prune");
    expect(await check.present(worktree)).toBe(false);
  });

  test("one whose .git names another repository's worktree, or is no file, is not", async () => {
    const { presence: check } = presence();
    const other = join(root, "other");
    initRepository(env, other);
    write(other, "o.txt", "o\n");
    commitAll(env, other, "other");
    const otherFolder = join(root, "worktrees", "other-linked");
    git(env, other, "worktree", "add", "-q", "-b", "o", otherFolder);
    const link = join(worktree.folder, ".git");
    writeFileSync(link, `gitdir: ${join(other, ".git", "worktrees", "other-linked")}\n`);
    expect(await check.present(worktree)).toBe(false);
    writeFileSync(link, "not a link to anything\n");
    expect(await check.present(worktree)).toBe(false);
    rmSync(link);
    mkdirSync(link);
    expect(await check.present(worktree)).toBe(false);
  });

  test("a link in place of the folder, or of its .git file, is not followed", async () => {
    const { presence: check } = presence();
    const real = join(root, "real");
    renameSync(worktree.folder, real);
    symlinkSync(real, worktree.folder);
    expect(await check.present(worktree)).toBe(false);
    rmSync(worktree.folder);
    renameSync(real, worktree.folder);
    const gitFile = join(worktree.folder, ".git");
    renameSync(gitFile, join(root, "git-file"));
    symlinkSync(join(root, "git-file"), gitFile);
    expect(await check.present(worktree)).toBe(false);
  });

  test("a .git file that names its folder relative to the worktree is read from there", async () => {
    git(env, repo, "-c", "worktree.useRelativePaths=true", "worktree", "repair", worktree.folder);
    expect(readFileSync(join(worktree.folder, ".git"), "utf8")).toMatch(/^gitdir: \.\.\//);
    expect(await presence().presence.present(worktree)).toBe(true);
  });

  test("a check that takes longer than 2 seconds counts as present, and is logged", async () => {
    const slow = presence({ ...systemPresenceFiles, isFolder: () => new Promise(() => {}) });
    let answer: boolean | undefined;
    const checking = slow.presence.present(worktree).then((present) => (answer = present));
    slow.clock.advance(presenceLimitMs - 1);
    await new Promise((resolve) => setImmediate(resolve));
    expect(answer).toBeUndefined();
    slow.clock.advance(1);
    await checking;
    expect(answer).toBe(true);
    expect(slow.logs).toEqual([
      `The check of the worktree ${worktree.id} took more than 2 seconds, so it counts as present`,
    ]);
    expect(slow.clock.pending).toBe(0);
  });

  test("a quick check leaves no timer behind", async () => {
    const quick = presence();
    expect(await quick.presence.present(worktree)).toBe(true);
    expect(quick.clock.pending).toBe(0);
    expect(quick.logs).toEqual([]);
  });
});

import { CleanupWindow } from "./cleanup-window.ts";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorCode, type WorktreeBase } from "@whaleshark/protocol";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { Programs } from "./program.ts";
import { testWorktreeFiles } from "./test-worktree-files.ts";
import { Directory } from "./directory.ts";
import { systemFiles } from "./files-system.ts";
import { gitRunner } from "./git-run.ts";
import { GitTargets } from "./git-target.ts";
import {
  commitAll,
  git,
  initRepository,
  pathWith,
  shell,
  testGitEnvironment,
  write,
  writeGitWrapper,
  type GitEnvironment,
} from "./git-test-support.ts";
import { GitWriter, GitWriteSlots, writeBusyMessage } from "./git-write.ts";
import { MethodError } from "./method-error.ts";
import { Projects } from "./projects.ts";
import { memoryDatabase } from "./test-connection.ts";
import { endProcessesWith } from "./test-processes.ts";
import { TestClock } from "./test-sessions.ts";
import { systemSessionClock, type SessionClock } from "./timeline.ts";
import { steppedGit as gitSteps, waitForStep, watchedClock } from "./worktree-test-support.ts";
import {
  fetchTimedOutMessage,
  notARepositoryMessage,
  submodulesMessage,
  Worktrees,
  type CreatedWorktree,
  type PlannedWorktree,
  type WorktreeRecord,
} from "./worktrees.ts";

vi.setConfig({ testTimeout: 120_000 });

let root: string;
let env: GitEnvironment;
let repo: string;
let dataDir: string;
let pids: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "ws-")));
  env = testGitEnvironment(root);
  repo = join(root, "repo");
  dataDir = join(root, "data");
  pids = join(root, "pids");
  mkdirSync(pids);
  initRepository(env, repo);
  write(repo, ".gitignore", ".env\n.env.*\nbuild/\n");
  write(repo, "a.txt", "one\n");
  commitAll(env, repo, "first");
});

afterEach(async () => {
  await endProcessesWith(root);
  rmSync(root, { recursive: true, force: true });
});

interface SceneOptions {
  windowsFiles?: ReturnType<typeof testWorktreeFiles>;
  environment?: GitEnvironment;
  clock?: SessionClock;
}

function open(options: SceneOptions = {}) {
  const db = memoryDatabase();
  const logs: string[] = [];
  const projects = new Projects({
    db,
    directory: new Directory(),
    log: () => {},
    limit: 100,
    defaultTrust: () => "ask",
  });
  const clock = options.clock ?? systemSessionClock;
  const runGit = gitRunner({
    environment: () => Promise.resolve(options.environment ?? env),
    clock,
  });
  const system = options.windowsFiles
    ? new Programs(true, { isFile: vi.fn(), readLauncher: vi.fn(), checkExecute: vi.fn() })
    : undefined;
  const targets = new GitTargets({ db, projects, system });
  const slots = new GitWriteSlots();
  const settings: { worktreeFolder: string | null; branchPrefix: string } = {
    worktreeFolder: null,
    branchPrefix: "ws/",
  };
  const held = { folders: new Set<string>(), branches: new Map<string, string>() };
  const commands: string[][] = [];
  const worktrees = new Worktrees({
    system,
    windowsFiles: options.windowsFiles,
    runGit: (command) => {
      commands.push([...command.args]);
      return runGit(command);
    },
    clock,
    targets,
    slots,
    files: systemFiles,
    projects,
    settings: () => settings,
    held: {
      folder: (folder) => held.folders.has(folder),
      branch: (repository, branch, except) => {
        const holder = held.branches.get(`${repository}:${branch}`);
        return holder !== undefined && holder !== except;
      },
    },
    dataDir,
    log: (line) => logs.push(line),
  });
  const writer = new GitWriter({
    dataDir,
    runGit,
    clock,
    targets,
    slots,
    log: () => {},
    branchNaming: () => settings,
  });
  const add = (path: string) => projects.add(realpathSync(path)).id;
  return { worktrees, projects, settings, held, logs, writer, add, project: add(repo), commands };
}

type Scene = ReturnType<typeof open>;

async function failure(promise: Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof MethodError) return { code: error.code, message: error.message };
    throw error;
  }
  throw new Error("The call did not fail");
}

function create(
  scene: Scene,
  fields: { base?: WorktreeBase; branch?: string; hint?: string; project?: string } = {},
): Promise<CreatedWorktree> {
  return scene.worktrees.create({
    id: randomUUID(),
    project: fields.project ?? scene.project,
    base: fields.base ?? { kind: "current" },
    ...(fields.branch === undefined ? {} : { branch: fields.branch }),
    ...(fields.hint === undefined ? {} : { hint: fields.hint }),
  });
}

function head(dir: string, revision = "HEAD"): string {
  return git(env, dir, "rev-parse", revision).trim();
}

function branches(dir = repo): string[] {
  return git(env, dir, "for-each-ref", "--format=%(refname:short)", "refs/heads/")
    .split("\n")
    .filter((line) => line !== "");
}

function worktreeList(dir = repo): string[] {
  return git(env, dir, "worktree", "list", "--porcelain")
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length));
}

function record(made: CreatedWorktree): WorktreeRecord {
  return { id: made.id, folder: made.folder, branch: made.branch, repository: made.repository };
}

function remoteWithClone(): { remote: string; work: string } {
  const remote = join(root, "remote.git");
  git(env, root, "init", "-q", "--bare", remote);
  git(env, repo, "remote", "add", "origin", remote);
  git(env, repo, "push", "-q", "-u", "origin", "main");
  git(env, repo, "remote", "set-head", "origin", "main");
  return { remote, work: repo };
}

function commitToRemote(remote: string, branch = "main"): string {
  const other = join(root, `other-${randomUUID()}`);
  git(env, root, "clone", "-q", "-b", branch, remote, other);
  write(other, `${randomUUID()}.txt`, "from the other clone\n");
  commitAll(env, other, "other");
  git(env, other, "push", "-q", "origin", "HEAD");
  return head(other);
}

function replacing(made: CreatedWorktree): string {
  return `"$real" -C '${repo}' worktree remove --force '${made.folder}' >/dev/null 2>&1
"$real" -C '${repo}' worktree add -q '${made.folder}' '${made.branch}' >/dev/null 2>&1
echo mine > '${made.folder}/.env'`;
}

function expectReplacement(made: CreatedWorktree): void {
  expect(readFileSync(join(made.folder, ".env"), "utf8")).toBe("mine\n");
  expect(worktreeList()).toEqual([repo, made.folder]);
  expect(branches()).toEqual(["main", made.branch]);
}

describe("which repository a project is in", () => {
  test("worktree bases distinguish a plain folder from Git data", async () => {
    const plain = join(root, "plain");
    mkdirSync(plain);
    const bare = join(root, "bare.git");
    git(env, root, "init", "-q", "--bare", bare);
    const scene = open();
    for (const folder of [plain, bare, join(repo, ".git")]) {
      const project = scene.add(folder);
      expect(await failure(scene.worktrees.bases({ project }))).toEqual(
        folder === plain
          ? {
              code: errorCode.notARepository,
              message: notARepositoryMessage,
            }
          : {
              code: errorCode.gitFailed,
              message:
                "This is Git’s own folder. Choose the folder that contains your project files.",
            },
      );
      expect(await failure(create(scene, { project }))).toEqual({
        code: errorCode.notARepository,
        message: notARepositoryMessage,
      });
    }
  });

  test("a subfolder project gets a worktree of the whole repository, and its session folder is the same subfolder", async () => {
    write(repo, "app/src/main.ts", "export {};\n");
    commitAll(env, repo, "app");
    const scene = open();
    const project = scene.add(join(repo, "app"));
    const made = await create(scene, { project, hint: "app work" });
    expect(made.sessionFolder).toBe(join(made.folder, "app"));
    expect(existsSync(join(made.folder, "a.txt"))).toBe(true);
    expect(existsSync(join(made.sessionFolder, "src", "main.ts"))).toBe(true);
    expect(made.repository).toBe(join(repo, ".git"));
  });
});

describe("branch and folder names", () => {
  test("a formed name is the prefix and a slug of the hint, and the folder is named after the repository and the branch", async () => {
    const scene = open();
    const made = await create(scene, { hint: "Fix the login page" });
    expect(made.branch).toBe("ws/fix-the-login-page");
    expect(made.folder).toBe(join(dataDir, "worktrees", "repo", "ws-fix-the-login-page"));
    const again = await create(scene, { hint: "Fix the login page" });
    expect(again.branch).toBe("ws/fix-the-login-page-2");
    expect(again.folder).toBe(join(dataDir, "worktrees", "repo", "ws-fix-the-login-page-2"));
  });

  test("a name that exists only on a remote is taken: ws/fix-login on origin gives ws/fix-login-2", async () => {
    const { remote } = remoteWithClone();
    git(env, repo, "push", "-q", "origin", "main:refs/heads/ws/fix-login");
    git(env, repo, "fetch", "-q", "origin");
    expect(branches()).not.toContain("ws/fix-login");
    const scene = open();
    expect((await create(scene, { hint: "fix login" })).branch).toBe("ws/fix-login-2");
    expect(existsSync(remote)).toBe(true);
  });

  test("a given name is used as it is; an invalid one gives invalid_branch and an existing one branch_exists", async () => {
    const scene = open();
    expect((await create(scene, { branch: "feature/Ünïcode", hint: "ignored" })).branch).toBe(
      "feature/Ünïcode",
    );
    expect(await failure(create(scene, { branch: "bad..name" }))).toEqual({
      code: errorCode.invalidBranch,
      message: "fatal: 'bad..name' is not a valid branch name",
    });
    expect(await failure(create(scene, { branch: "-dash" }))).toMatchObject({
      code: errorCode.invalidBranch,
    });
    expect(await failure(create(scene, { branch: "x".repeat(201) }))).toMatchObject({
      code: errorCode.invalidBranch,
    });
    expect(await failure(create(scene, { branch: "main" }))).toEqual({
      code: errorCode.branchExists,
      message: "A branch is already named main.",
    });
  });

  test("a branch or folder a record holds is not used again, though neither exists", async () => {
    const scene = open();
    const place = join(dataDir, "worktrees", "repo");
    scene.held.branches.set(`${join(repo, ".git")}:ws/held`, randomUUID());
    scene.held.folders.add(join(place, "ws-held-2"));
    const made = await create(scene, { hint: "held" });
    expect(made.branch).toBe("ws/held-2");
    expect(made.folder).toBe(join(place, "ws-held-2-2"));
    expect(await failure(create(scene, { branch: "ws/held" }))).toEqual({
      code: errorCode.branchExists,
      message: "The branch ws/held belongs to another session's worktree.",
    });
    expect(branches()).toEqual(["main", "ws/held-2"]);
  });

  test("a worktree folder inside the repository or a project is refused and nothing is made", async () => {
    const scene = open();
    scene.settings.worktreeFolder = join(repo, "worktrees");
    expect(await failure(create(scene, { hint: "inside" }))).toMatchObject({
      code: errorCode.notAllowed,
    });
    const other = join(root, "other-project");
    mkdirSync(other);
    scene.add(other);
    scene.settings.worktreeFolder = join(other, "worktrees");
    expect(await failure(create(scene, { hint: "inside" }))).toMatchObject({
      code: errorCode.notAllowed,
    });
    expect(existsSync(join(repo, "worktrees"))).toBe(false);
    expect(existsSync(join(other, "worktrees"))).toBe(false);
    expect(branches()).toEqual(["main"]);
  });

  test("the default worktree folder is made with mode 0700, and a chosen one is used as it is", async () => {
    const scene = open();
    const made = await create(scene, { hint: "mode" });
    expect(readdirSync(join(dataDir, "worktrees"))).toEqual(["repo"]);
    const mode = statSync(join(dataDir, "worktrees")).mode & 0o777;
    expect(mode).toBe(0o700);
    const chosen = join(root, "chosen");
    scene.settings.worktreeFolder = chosen;
    const second = await create(scene, { hint: "chosen" });
    expect(second.folder).toBe(join(chosen, "repo", "ws-chosen"));
    expect(made.folder.startsWith(join(dataDir, "worktrees"))).toBe(true);
  });
});

function refsAt(commit: string, names: readonly string[]): void {
  const input = names.map((name) => `create ${name} ${commit}\n`).join("");
  const file = join(root, `refs-${randomUUID()}`);
  writeFileSync(file, input);
  shell(env, repo, `git update-ref --stdin < '${file}'`);
}

function commitAt(dir: string, message: string, date: number): void {
  write(dir, `${randomUUID()}.txt`, message);
  git(env, dir, "add", "-A");
  shell(
    env,
    dir,
    `GIT_COMMITTER_DATE='@${date} +0000' GIT_AUTHOR_DATE='@${date} +0000' git commit -q -m '${message}'`,
  );
}

describe("worktrees.bases", () => {
  test("lists the current branch, local branches and remote-tracking branches, newest commit first", async () => {
    const { remote } = remoteWithClone();
    for (const [index, name] of ["older", "newest", "middle"].entries()) {
      git(env, repo, "checkout", "-q", "-b", name, "main");
      commitAt(repo, name, [2_000_000_000, 2_000_000_300, 2_000_000_200][index] ?? 0);
    }
    git(env, repo, "checkout", "-q", "main");
    git(env, repo, "push", "-q", "origin", "newest", "older");
    git(env, repo, "branch", "-q", `it's-"é"`);
    const scene = open();
    const bases = await scene.worktrees.bases({ project: scene.project });
    expect(bases.current).toEqual({ branch: "main", commit: head(repo).slice(0, 7) });
    expect(bases.local.map((base) => base.branch)).toEqual([
      "newest",
      "middle",
      "older",
      `it's-"é"`,
      "main",
    ]);
    expect(bases.remote).toEqual([
      { remote: "origin", branch: "newest" },
      { remote: "origin", branch: "older" },
      { remote: "origin", branch: "main" },
    ]);
    expect(bases.default).toEqual({
      kind: "remote",
      remote: "origin",
      branch: "main",
      fetch: true,
    });
    expect(bases.truncated).toBe(false);
    expect(bases.omitted).toBe(0);
    expect(bases.defaults).toEqual({
      copyIgnored: [".env", ".env.*"],
      worktreeByDefault: false,
      worktreeByDefaultSource: "default",
      defaultBase: null,
    });
    expect(existsSync(remote)).toBe(true);
  });

  test("a detached HEAD has no branch, and a repository with no commit has no commit", async () => {
    git(env, repo, "checkout", "-q", "--detach");
    const empty = join(root, "empty");
    initRepository(env, empty);
    const scene = open();
    expect((await scene.worktrees.bases({ project: scene.project })).current).toEqual({
      branch: null,
      commit: head(repo).slice(0, 7),
    });
    const project = scene.add(empty);
    const bases = await scene.worktrees.bases({ project });
    expect(bases.current).toEqual({ branch: "main", commit: null });
    expect(bases.default).toEqual({ kind: "current" });
    expect(await failure(create(scene, { project }))).toEqual({
      code: errorCode.notFound,
      message: "The folder has no commit yet, so a worktree cannot start from it.",
    });
  });

  test("keeps 200 local and 500 remote branches, and says the lists were cut", async () => {
    const commit = head(repo);
    refsAt(commit, [
      ...Array.from({ length: 200 }, (_, index) => `refs/heads/b${String(index).padStart(3, "0")}`),
      ...Array.from(
        { length: 501 },
        (_, index) => `refs/remotes/origin/r${String(index).padStart(3, "0")}`,
      ),
    ]);
    const scene = open();
    const bases = await scene.worktrees.bases({ project: scene.project });
    expect(bases.local).toHaveLength(200);
    expect(bases.remote).toHaveLength(500);
    expect(bases.truncated).toBe(true);
    expect(bases.omitted).toBe(0);
  });

  test("the default base: the project's own while it exists, else origin's HEAD, else the only remote's, else current", async () => {
    const scene = open();
    expect((await scene.worktrees.bases({ project: scene.project })).default).toEqual({
      kind: "current",
    });
    const upstream = join(root, "upstream.git");
    git(env, root, "init", "-q", "--bare", upstream);
    git(env, repo, "remote", "add", "upstream", upstream);
    git(env, repo, "push", "-q", "upstream", "main");
    git(env, repo, "remote", "set-head", "upstream", "main");
    expect((await scene.worktrees.bases({ project: scene.project })).default).toEqual({
      kind: "remote",
      remote: "upstream",
      branch: "main",
      fetch: true,
    });
    remoteWithClone();
    git(env, repo, "push", "-q", "origin", "main:trunk");
    git(env, repo, "fetch", "-q", "origin");
    git(env, repo, "remote", "set-head", "origin", "trunk");
    expect((await scene.worktrees.bases({ project: scene.project })).default).toEqual({
      kind: "remote",
      remote: "origin",
      branch: "trunk",
      fetch: true,
    });
    git(env, repo, "config", "branch.main.remote", "upstream");
    expect((await scene.worktrees.bases({ project: scene.project })).default).toMatchObject({
      remote: "upstream",
      branch: "main",
    });
    git(env, repo, "config", "branch.main.remote", "origin");
    git(env, repo, "branch", "develop");
    scene.projects.setWorktreeSettings({
      project: scene.project,
      defaultBase: { kind: "local", branch: "develop" },
    });
    expect((await scene.worktrees.bases({ project: scene.project })).default).toEqual({
      kind: "local",
      branch: "develop",
    });
    git(env, repo, "branch", "-D", "develop");
    expect((await scene.worktrees.bases({ project: scene.project })).default).toMatchObject({
      kind: "remote",
      remote: "origin",
    });
  });

  test("Git missing from the PATH gives git_unavailable", async () => {
    const empty = join(root, "empty-bin");
    mkdirSync(empty);
    const scene = open({ environment: { ...env, PATH: empty } });
    expect(await failure(scene.worktrees.bases({ project: scene.project }))).toMatchObject({
      code: errorCode.gitUnavailable,
    });
  });
});

describe("creating a worktree", () => {
  test("from the current commit, on a new branch with no upstream", async () => {
    write(repo, "a.txt", "uncommitted\n");
    const scene = open();
    const made = await create(scene, { hint: "current" });
    expect(made.commit).toBe(head(repo));
    expect(head(made.folder)).toBe(made.commit);
    expect(git(env, made.folder, "symbolic-ref", "HEAD").trim()).toBe("refs/heads/ws/current");
    expect(readFileSync(join(made.folder, "a.txt"), "utf8")).toBe("one\n");
    expect(shell(env, repo, "git config --get branch.ws/current.remote || echo none").trim()).toBe(
      "none",
    );
    expect(worktreeList()).toEqual([repo, made.folder]);
  });

  test("from a local branch, and a missing one gives not_found", async () => {
    git(env, repo, "checkout", "-q", "-b", "feature");
    commitAt(repo, "feature", 1_700_000_000);
    git(env, repo, "checkout", "-q", "main");
    const scene = open();
    const made = await create(scene, { base: { kind: "local", branch: "feature" }, hint: "x" });
    expect(made.commit).toBe(head(repo, "feature"));
    expect(await failure(create(scene, { base: { kind: "local", branch: "gone" } }))).toEqual({
      code: errorCode.notFound,
      message: "No local branch is named gone.",
    });
  });

  test("from a remote branch, fetched first, or as last fetched with the fetch turned off", async () => {
    const { remote } = remoteWithClone();
    const before = head(repo);
    const after = commitToRemote(remote);
    const scene = open();
    const stale = await create(scene, {
      base: { kind: "remote", remote: "origin", branch: "main", fetch: false },
      hint: "stale",
    });
    expect(stale.commit).toBe(before);
    const fresh = await create(scene, {
      base: { kind: "remote", remote: "origin", branch: "main" },
      hint: "fresh",
    });
    expect(fresh.commit).toBe(after);
    expect(head(repo, "refs/remotes/origin/main")).toBe(after);
    expect(shell(env, repo, "git config --get branch.ws/fresh.remote || echo none").trim()).toBe(
      "none",
    );
    expect(
      await failure(
        create(scene, { base: { kind: "remote", remote: "origin", branch: "nothere" } }),
      ),
    ).toEqual({ code: errorCode.notFound, message: "The remote origin has no branch nothere." });
    expect(
      await failure(
        create(scene, { base: { kind: "remote", remote: "elsewhere", branch: "main" } }),
      ),
    ).toEqual({ code: errorCode.notFound, message: "No remote is named elsewhere." });
  });

  test("a failed fetch gives fetch_failed and makes nothing", async () => {
    remoteWithClone();
    git(env, repo, "remote", "set-url", "origin", join(root, "gone.git"));
    const scene = open();
    const refused = await failure(
      create(scene, { base: { kind: "remote", remote: "origin", branch: "main" }, hint: "x" }),
    );
    expect(refused.code).toBe(errorCode.fetchFailed);
    expect(refused.message).not.toContain(root);
    expect(branches()).toEqual(["main"]);
    expect(existsSync(join(dataDir, "worktrees", "repo", "ws-x"))).toBe(false);
  });

  test("a failed worktree add leaves no folder, record or branch behind", async () => {
    const common = join(repo, ".git");
    mkdirSync(join(common, "hooks"), { recursive: true });
    writeFileSync(join(common, "hooks", "post-checkout"), "#!/bin/sh\nexit 3\n", { mode: 0o755 });
    const scene = open();
    const refused = await failure(create(scene, { hint: "hooked" }));
    expect(refused.code).toBe(errorCode.gitFailed);
    expect(existsSync(join(dataDir, "worktrees", "repo", "ws-hooked"))).toBe(false);
    expect(worktreeList()).toEqual([repo]);
    expect(
      existsSync(join(common, "worktrees")) ? readdirSync(join(common, "worktrees")) : [],
    ).toEqual([]);
    expect(branches()).toEqual(["main"]);
  });

  test("copies the listed ignored files into the session's folder, and passes no path on Git's command line", async () => {
    write(repo, ".env", "SECRET=1\n");
    write(repo, ".env.local", "LOCAL=1\n");
    const bin = join(root, "bin");
    const calls = join(root, "calls");
    writeGitWrapper(bin, env, `printf '%s\\n' "$*" >> '${calls}'`);
    const scene = open({ environment: { ...env, PATH: pathWith(env, bin) } });
    const made = await create(scene, { hint: "copy" });
    expect(readFileSync(join(made.sessionFolder, ".env"), "utf8")).toBe("SECRET=1\n");
    expect(readFileSync(join(made.sessionFolder, ".env.local"), "utf8")).toBe("LOCAL=1\n");
    expect(made.copy).toMatchObject({ files: 2, limit: null });
    const lines = readFileSync(calls, "utf8").split("\n");
    expect(lines.some((line) => line.includes("ls-files --others --ignored"))).toBe(true);
    expect(lines.filter((line) => line.includes(".env"))).toEqual([]);
  });
});

function steppedGit(words: readonly string[]) {
  return gitSteps({ root, env, pids }, words);
}

const createTimedOutMessage = "The worktree was not made within 7 minutes, and was stopped.";
const removeTimedOutMessage = "The removal did not finish within 5 minutes and was stopped.";
const checkTimedOutMessage = "The check did not finish within 60 seconds.";

describe("the check", () => {
  test("a clean worktree: present, nothing to lose, and its branch will be deleted", async () => {
    const scene = open();
    const made = await create(scene, { hint: "clean" });
    expect(await scene.worktrees.check(scene.project, record(made))).toEqual({
      present: true,
      changed: { count: 0, paths: [] },
      untracked: { count: 0, paths: [] },
      ignoredChanged: { count: 0, paths: [] },
      unpushed: { count: 0, more: false, commits: [] },
      operation: null,
      locked: null,
      submodules: false,
      branch: { name: "ws/clean", tip: made.commit, delete: true },
      head: made.commit,
      fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
  });

  test("each field, from a worktree set up to have it", async () => {
    write(repo, "b.txt", "b\n");
    write(repo, "c.txt", "c\n");
    commitAll(env, repo, "more");
    write(repo, ".env", "SAME=1\n");
    write(repo, ".env.local", "PROJECT=1\n");
    const scene = open();
    const made = await create(scene, { hint: "busy" });
    const folder = made.folder;
    write(folder, "a.txt", "changed\n");
    write(folder, "b.txt", "staged\n");
    git(env, folder, "add", "b.txt");
    rmSync(join(folder, "c.txt"));
    write(folder, 'new dir/it\'s "é".txt', "new\n");
    write(folder, "build/out.js", "ignored and not listed\n");
    write(folder, ".env.local", "WORKTREE=1\n");
    write(folder, ".env.test", "ONLY HERE\n");
    git(env, repo, "worktree", "lock", "--reason", "on a\tdrive", folder);
    const check = await scene.worktrees.check(scene.project, record(made));
    expect(check.changed).toEqual({ count: 3, paths: ["a.txt", "b.txt", "c.txt"] });
    expect(check.untracked).toEqual({ count: 1, paths: [`new dir/it's "é".txt`] });
    expect(check.ignoredChanged).toEqual({ count: 2, paths: [".env.local", ".env.test"] });
    expect(check.locked).toEqual({ reason: "on adrive" });
    expect(check.present).toBe(true);
  });

  test("unpushed commits are those on no remote-tracking branch and no other local branch", async () => {
    const { remote } = remoteWithClone();
    const scene = open();
    const made = await create(scene, { hint: "unpushed" });
    write(made.folder, "one.txt", "1\n");
    commitAll(env, made.folder, "First change");
    write(made.folder, "two.txt", "2\n");
    commitAll(env, made.folder, "Second change\n\nwith a body");
    const check = await scene.worktrees.check(scene.project, record(made));
    expect(check.unpushed).toEqual({
      count: 2,
      more: false,
      commits: [
        { id: head(made.folder).slice(0, 7), subject: "Second change" },
        { id: head(made.folder, "HEAD~1").slice(0, 7), subject: "First change" },
      ],
    });
    expect(check.branch.delete).toBe(false);
    git(env, made.folder, "push", "-q", "origin", "HEAD~1:refs/heads/elsewhere");
    expect((await scene.worktrees.check(scene.project, record(made))).unpushed.count).toBe(1);
    git(env, repo, "branch", "keeper", head(made.folder));
    const kept = await scene.worktrees.check(scene.project, record(made));
    expect(kept.unpushed).toEqual({ count: 0, more: false, commits: [] });
    expect(kept.branch.delete).toBe(true);
    expect(existsSync(remote)).toBe(true);
  });

  test("the fingerprint stays the same for the same state and changes with any change", async () => {
    const scene = open();
    const made = await create(scene, { hint: "print" });
    const fingerprint = async () =>
      (await scene.worktrees.check(scene.project, record(made))).fingerprint;
    const seen = [await fingerprint()];
    expect(await fingerprint()).toBe(seen[0]);
    const changes = [
      () => write(made.folder, "a.txt", "changed\n"),
      () => write(made.folder, "a.txt", "revised\n"),
      () => chmodSync(join(made.folder, "a.txt"), 0o755),
      () => write(made.folder, ".env", "IGNORED=1\n"),
      () => write(made.folder, ".env", "IGNORED=2\n"),
      () => commitAll(env, made.folder, "commit"),
      () => git(env, repo, "worktree", "lock", made.folder),
    ];
    for (const change of changes) {
      change();
      const next = await fingerprint();
      expect(seen).not.toContain(next);
      seen.push(next);
      expect(await fingerprint()).toBe(next);
    }
  });

  test("the check has 60 seconds in all", async () => {
    const made = await create(open(), { hint: "slow" });
    for (const late of [false, true]) {
      const clock = new TestClock();
      const steps = steppedGit(["status", "rev-list", "log"]);
      const scene = open({ environment: steps.environment, clock });
      const checking = scene.worktrees.check(scene.project, record(made));
      await waitForStep(steps, "status");
      clock.advance(29_000);
      steps.open("status");
      await waitForStep(steps, "rev-list");
      clock.advance(29_000);
      steps.open("rev-list");
      await waitForStep(steps, "log");
      if (late) {
        clock.advance(2_000);
        expect(await failure(checking)).toEqual({
          code: errorCode.timedOut,
          message: checkTimedOutMessage,
        });
      } else {
        clock.advance(1_999);
        steps.open("log");
        expect((await checking).present).toBe(true);
      }
    }
  });
});

describe("removing a worktree", () => {
  async function checked(scene: Scene, made: CreatedWorktree) {
    return scene.worktrees.check(scene.project, record(made));
  }

  test("a clean worktree is removed with its branch and its Git record", async () => {
    const scene = open();
    const made = await create(scene, { hint: "done" });
    git(env, made.folder, "config", "branch.ws/done.description", "kept until removal");
    const { fingerprint } = await checked(scene, made);
    expect(
      await scene.worktrees.remove(scene.project, record(made), {
        fingerprint,
        deleteUnpushed: false,
      }),
    ).toEqual({ removed: true, branchDeleted: true, folderLeft: false });
    expect(existsSync(made.folder)).toBe(false);
    expect(worktreeList()).toEqual([repo]);
    expect(branches()).toEqual(["main"]);
    expect(shell(env, repo, "git config --get-regexp '^branch\\.ws/' || echo none").trim()).toBe(
      "none",
    );
  });

  test("a worktree with unpushed commits keeps its branch unless asked", async () => {
    const scene = open();
    for (const deleteUnpushed of [false, true]) {
      const made = await create(scene, { hint: `ahead ${deleteUnpushed}` });
      write(made.folder, "x.txt", "x\n");
      commitAll(env, made.folder, "ahead");
      const tip = head(made.folder);
      const { fingerprint } = await checked(scene, made);
      expect(
        await scene.worktrees.remove(scene.project, record(made), { fingerprint, deleteUnpushed }),
      ).toEqual({ removed: true, branchDeleted: deleteUnpushed, folderLeft: false });
      expect(existsSync(made.folder)).toBe(false);
      expect(branches().includes(made.branch)).toBe(!deleteUnpushed);
      if (!deleteUnpushed) expect(head(repo, made.branch)).toBe(tip);
    }
  });

  test("an untracked nested repository stops the removal check", async () => {
    const scene = open();
    const made = await create(scene, { hint: "nested" });
    git(env, made.folder, "clone", "-q", repo, "nested");
    await expect(checked(scene, made)).rejects.toMatchObject({ code: errorCode.gitFailed });
  });

  test.each([false, true])(
    "retargeting a replacement link requires confirmation again (staged: %s)",
    async (staged) => {
      write(repo, "dir/file", "tracked");
      commitAll(env, repo, "add directory");
      const scene = open();
      const made = await create(scene, { hint: "replacement" });
      const outside = join(root, "outside");
      const other = join(root, "other");
      write(outside, "file", "keep");
      write(other, "file", "also keep");
      const dir = join(made.folder, "dir");
      rmSync(dir, { recursive: true });
      symlinkSync(outside, dir);
      if (staged) git(env, made.folder, "add", "-A");
      const remove = (fingerprint: string) =>
        scene.worktrees.remove(scene.project, record(made), { fingerprint, deleteUnpushed: false });
      const { fingerprint } = await checked(scene, made);
      rmSync(dir);
      symlinkSync(other, dir);
      const result = await remove(fingerprint);
      expect(result.removed).toBe(false);
      if (result.removed) return;
      expect(result.check.fingerprint).not.toBe(fingerprint);
      expect(await remove(result.check.fingerprint)).toMatchObject({ removed: true });
      expect(readFileSync(join(outside, "file"), "utf8")).toBe("keep");
      expect(readFileSync(join(other, "file"), "utf8")).toBe("also keep");
    },
  );

  test("a copied file that became a link requires confirmation again", async () => {
    write(repo, ".env", "same");
    const scene = open();
    const made = await create(scene, { hint: "linked" });
    const { fingerprint } = await checked(scene, made);
    const path = join(made.folder, ".env");
    const other = join(root, "other.env");
    write(root, "other.env", "mine");
    rmSync(path);
    symlinkSync(other, path);
    const result = await scene.worktrees.remove(scene.project, record(made), {
      fingerprint,
      deleteUnpushed: false,
    });
    expect(result.removed).toBe(false);
    expect(readFileSync(path, "utf8")).toBe("mine");
  });

  test("changing copied file permissions requires confirmation again", async () => {
    write(repo, ".env", "same");
    chmodSync(join(repo, ".env"), 0o644);
    const scene = open();
    const made = await create(scene, { hint: "permissions" });
    const { fingerprint } = await checked(scene, made);
    const path = join(made.folder, ".env");
    chmodSync(path, 0o600);
    expect(
      await scene.worktrees.remove(scene.project, record(made), {
        fingerprint,
        deleteUnpushed: false,
      }),
    ).toMatchObject({ removed: false, check: { ignoredChanged: { paths: [".env"] } } });
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  test.each(["before confirmation", "before force"])(
    "an untracked file rewritten %s survives removal",
    async (when) => {
      const made = await create(open(), { hint: "notes" });
      const notes = join(made.folder, "notes.txt");
      writeFileSync(notes, "old");
      const bin = join(root, "bin");
      writeGitWrapper(
        bin,
        env,
        "",
        `"$real" "$@"
code=$?
case " $* " in *" worktree remove --end-of-options "*) printf new > '${notes}';; esac
exit $code`,
      );
      const scene = open({ environment: { ...env, PATH: pathWith(env, bin) } });
      const { fingerprint } = await checked(scene, made);
      if (when === "before confirmation") writeFileSync(notes, "new");
      const result = await scene.worktrees.remove(scene.project, record(made), {
        fingerprint,
        deleteUnpushed: false,
      });
      expect(result.removed).toBe(false);
      expect(readFileSync(notes, "utf8")).toBe("new");
      if (!result.removed) expect(result.check.fingerprint).not.toBe(fingerprint);
    },
  );

  test("a changed fingerprint removes nothing and returns the new check", async () => {
    const scene = open();
    const made = await create(scene, { hint: "moved" });
    const { fingerprint } = await checked(scene, made);
    write(made.folder, "late.txt", "late\n");
    commitAll(env, made.folder, "Late commit");
    const result = await scene.worktrees.remove(scene.project, record(made), {
      fingerprint,
      deleteUnpushed: true,
    });
    expect(result.removed).toBe(false);
    if (result.removed) return;
    expect(result.check.unpushed.commits).toEqual([
      { id: head(made.folder).slice(0, 7), subject: "Late commit" },
    ]);
    expect(result.check.fingerprint).not.toBe(fingerprint);
    expect(existsSync(join(made.folder, "late.txt"))).toBe(true);
    expect(branches()).toContain("ws/moved");
  });

  test("a worktree mid-rebase is refused with operation_in_progress", async () => {
    const scene = open();
    const made = await create(scene, { hint: "mid" });
    write(made.folder, "a.txt", "worktree\n");
    commitAll(env, made.folder, "worktree side");
    write(repo, "a.txt", "main\n");
    commitAll(env, repo, "main side");
    shell(env, made.folder, "git rebase main > /dev/null 2>&1 || true");
    const { fingerprint } = await checked(scene, made);
    expect(
      await failure(
        scene.worktrees.remove(scene.project, record(made), { fingerprint, deleteUnpushed: true }),
      ),
    ).toEqual({
      code: errorCode.operationInProgress,
      message:
        "A rebase is in progress in this worktree, so it is not removed. Finish or abort it in a terminal, or ask the agent to.",
    });
    expect(existsSync(made.folder)).toBe(true);
  });

  test("a link inside to a folder outside is removed, and the folder it points at is untouched", async () => {
    const outside = join(root, "outside");
    write(outside, "keep.txt", "keep\n");
    const scene = open();
    const made = await create(scene, { hint: "linked" });
    symlinkSync(outside, join(made.folder, "link"));
    mkdirSync(join(made.folder, "build"));
    symlinkSync(outside, join(made.folder, "build", "ignored-link"));
    const { fingerprint } = await checked(scene, made);
    expect(
      await scene.worktrees.remove(scene.project, record(made), {
        fingerprint,
        deleteUnpushed: false,
      }),
    ).toEqual({ removed: true, branchDeleted: true, folderLeft: false });
    expect(existsSync(made.folder)).toBe(false);
    expect(readdirSync(outside)).toEqual(["keep.txt"]);
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("keep\n");
  });

  test("a worktree whose folder was deleted by hand: present is false, and Git's record and the branch go", async () => {
    const scene = open();
    const made = await create(scene, { hint: "gone" });
    rmSync(made.folder, { recursive: true });
    const check = await checked(scene, made);
    expect(check).toMatchObject({
      present: false,
      changed: { count: 0, paths: [] },
      untracked: { count: 0, paths: [] },
      ignoredChanged: { count: 0, paths: [] },
      head: null,
      branch: { name: "ws/gone", tip: made.commit, delete: true },
    });
    expect(
      await scene.worktrees.remove(scene.project, record(made), {
        fingerprint: check.fingerprint,
        deleteUnpushed: false,
      }),
    ).toEqual({ removed: true, branchDeleted: true, folderLeft: false });
    expect(worktreeList()).toEqual([repo]);
    expect(existsSync(join(repo, ".git", "worktrees"))).toBe(false);
    expect(branches()).toEqual(["main"]);
  });

  test.each(["unreadable link", "missing link", "detached HEAD", "rebase"])(
    "protects the Git record (%s)",
    async (damage) => {
      const scene = open();
      const made = await create(scene, { hint: "protected" });
      const link = join(made.folder, ".git");
      const gitDir = git(env, made.folder, "rev-parse", "--absolute-git-dir").trim();
      if (damage === "detached HEAD") {
        git(env, made.folder, "checkout", "--detach");
        write(made.folder, "a.txt", "detached\n");
        commitAll(env, made.folder, "detached");
      } else if (damage === "rebase") {
        mkdirSync(join(gitDir, "rebase-merge"));
      } else {
        write(made.folder, "a.txt", "staged\n");
        git(env, made.folder, "add", "a.txt");
        write(made.folder, "a.txt", "working\n");
      }
      const index = readFileSync(join(gitDir, "index"));
      if (damage === "unreadable link") chmodSync(link, 0);
      else rmSync(link);
      const remove = async () => {
        const { fingerprint } = await checked(scene, made);
        return scene.worktrees.remove(scene.project, record(made), {
          fingerprint,
          deleteUnpushed: true,
        });
      };
      await expect(remove()).rejects.toMatchObject({
        code: damage === "rebase" ? errorCode.operationInProgress : errorCode.gitFailed,
      });
      expect(readFileSync(join(gitDir, "index"))).toEqual(index);
    },
  );

  test("a worktree whose .git file is damaged: present is false, only Git's record of it goes, and its files stay", async () => {
    const scene = open();
    const beside = await create(scene, { hint: "beside" });
    rmSync(beside.folder, { recursive: true });
    const made = await create(scene, { hint: "garbage" });
    write(made.folder, "work.txt", "work\n");
    writeFileSync(join(made.folder, ".git"), "\0garbage");
    const check = await checked(scene, made);
    expect(check).toMatchObject({ present: false, head: null, locked: null });
    expect(
      await scene.worktrees.remove(scene.project, record(made), {
        fingerprint: check.fingerprint,
        deleteUnpushed: false,
      }),
    ).toEqual({ removed: true, branchDeleted: true, folderLeft: true });
    expect(readFileSync(join(made.folder, "work.txt"), "utf8")).toBe("work\n");
    expect(readFileSync(join(made.folder, "a.txt"), "utf8")).toBe("one\n");
    expect(worktreeList()).toEqual([repo, beside.folder]);
    expect(branches()).toEqual(["main", beside.branch]);
  });

  test("a worktree replaced after Git refused to remove it unforced is left, with its files and its branch", async () => {
    const made = await create(open(), { hint: "replaced" });
    write(made.folder, "own.txt", "own\n");
    const before = open();
    const { fingerprint } = await before.worktrees.check(before.project, record(made));
    const bin = join(root, "bin");
    writeGitWrapper(
      bin,
      env,
      "",
      `"$real" "$@"
code=$?
case " $* " in *" worktree remove "*) if mkdir '${join(root, "replaced")}' 2>/dev/null; then
${replacing(made)}
fi;;
esac
exit $code`,
    );
    const scene = open({ environment: { ...env, PATH: pathWith(env, bin) } });
    expect(
      await scene.worktrees.remove(scene.project, record(made), {
        fingerprint,
        deleteUnpushed: true,
      }),
    ).toMatchObject({ removed: false, check: { present: false } });
    expect(existsSync(join(root, "replaced"))).toBe(true);
    expectReplacement(made);
  });

  test("a branch another worktree has checked out, or another record holds, stays, as the check says", async () => {
    const scene = open();
    for (const use of ["it is checked out in another worktree", "another session holds it"]) {
      const made = await create(scene, { hint: "used" });
      expect((await checked(scene, made)).branch.delete).toBe(true);
      git(env, made.folder, "checkout", "-q", "--detach");
      const other = join(root, "other-worktree");
      if (use.includes("worktree")) git(env, repo, "worktree", "add", "-q", other, made.branch);
      else scene.held.branches.set(`${made.repository}:${made.branch}`, randomUUID());
      const check = await checked(scene, made);
      expect(check.branch).toEqual({ name: made.branch, tip: made.commit, delete: false });
      expect(
        await scene.worktrees.remove(scene.project, record(made), {
          fingerprint: check.fingerprint,
          deleteUnpushed: true,
        }),
      ).toEqual({ removed: true, branchDeleted: false, folderLeft: false });
      expect(head(repo, made.branch)).toBe(made.commit);
      expect(scene.logs).toContain(`Kept the branch of the worktree ${made.id}: ${use}`);
    }
  });

  test("what uses the worktree is closed only once nothing refuses the removal, and what it leaves behind is checked", async () => {
    const scene = open();
    const made = await create(scene, { hint: "closing" });
    let closes = 0;
    const remove = (fingerprint: string, close = async () => {}) =>
      scene.worktrees.remove(scene.project, record(made), {
        fingerprint,
        deleteUnpushed: false,
        close: () => {
          closes++;
          return close();
        },
      });
    expect(await remove("0".repeat(64))).toMatchObject({ removed: false });
    git(env, repo, "worktree", "lock", made.folder);
    const locked = (await checked(scene, made)).fingerprint;
    expect((await failure(remove(locked))).code).toBe(errorCode.notAllowed);
    git(env, repo, "worktree", "unlock", made.folder);
    expect(closes).toBe(0);
    const { fingerprint } = await checked(scene, made);
    const refused = await remove(fingerprint, async () =>
      write(made.folder, "last.txt", "written while closing\n"),
    );
    expect(closes).toBe(1);
    expect(refused).toMatchObject({
      removed: false,
      check: { untracked: { count: 1, paths: ["last.txt"] } },
    });
    expect(existsSync(join(made.folder, "last.txt"))).toBe(true);
    if (refused.removed) throw new Error("The worktree was removed");
    expect(await remove(refused.check.fingerprint)).toEqual({
      removed: true,
      branchDeleted: true,
      folderLeft: false,
    });
  });

  test("a worktree with a checked-out submodule holding a commit of its own is refused, and the commit stays", async () => {
    const sub = join(root, "sub");
    initRepository(env, sub);
    write(sub, "s.txt", "s\n");
    commitAll(env, sub, "sub");
    git(env, repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", sub, "sub");
    commitAll(env, repo, "add the submodule");
    const scene = open();
    const made = await create(scene, { hint: "with sub" });
    git(
      env,
      made.folder,
      "-c",
      "protocol.file.allow=always",
      "submodule",
      "update",
      "--init",
      "-q",
    );
    const inside = join(made.folder, "sub");
    git(env, inside, "checkout", "-q", "-b", "own");
    write(inside, "own.txt", "own\n");
    commitAll(env, inside, "only in the worktree's submodule");
    const own = head(inside);
    git(env, inside, "checkout", "-q", "--detach", "HEAD~1");
    const check = await scene.worktrees.check(scene.project, record(made));
    expect(check.submodules).toBe(true);
    const steps = steppedGit([]);
    const watched = open({ environment: steps.environment });
    expect(
      await failure(
        watched.worktrees.remove(watched.project, record(made), {
          fingerprint: check.fingerprint,
          deleteUnpushed: true,
        }),
      ),
    ).toEqual({ code: errorCode.notAllowed, message: submodulesMessage });
    expect(steps.calls().filter((line) => line.includes("worktree remove"))).toEqual([]);
    expect(head(inside, "own")).toBe(own);
    expect(worktreeList()).toContain(made.folder);
    expect(branches()).toContain(made.branch);
  });

  test("when Git's removal fails, nothing of the folder is removed after it", async () => {
    const made = await create(open(), { hint: "refused" });
    write(made.folder, "work.txt", "work\n");
    const bin = join(root, "bin");
    writeGitWrapper(
      bin,
      env,
      `case " $* " in *" worktree remove "*)
echo "fatal: refused for the test" >&2
exit 128;;
esac`,
    );
    const scene = open({ environment: { ...env, PATH: pathWith(env, bin) } });
    const { fingerprint } = await scene.worktrees.check(scene.project, record(made));
    expect(
      await failure(
        scene.worktrees.remove(scene.project, record(made), { fingerprint, deleteUnpushed: true }),
      ),
    ).toEqual({ code: errorCode.gitFailed, message: "fatal: refused for the test" });
    expect(readFileSync(join(made.folder, "work.txt"), "utf8")).toBe("work\n");
    expect(readFileSync(join(made.folder, "a.txt"), "utf8")).toBe("one\n");
    expect(worktreeList()).toContain(made.folder);
    expect(branches()).toContain(made.branch);
  });

  test("a record naming the main working folder, or a worktree of another repository, removes nothing", async () => {
    const other = join(root, "other");
    initRepository(env, other);
    write(other, "o.txt", "o\n");
    commitAll(env, other, "other");
    const otherWorktree = join(root, "other-worktree");
    git(env, other, "worktree", "add", "-q", "-b", "elsewhere", otherWorktree);
    const scene = open();
    const made = await create(scene, { hint: "real" });
    await expect(
      scene.worktrees.check(scene.project, { ...record(made), repository: join(other, ".git") }),
    ).rejects.toMatchObject({
      code: errorCode.notFound,
      message:
        "This worktree belongs to a different Git repository. Check that you chose the right folder.",
    });
    for (const fake of [
      { ...record(made), folder: repo, branch: "main" },
      { ...record(made), folder: otherWorktree },
    ]) {
      const check = await scene.worktrees.check(scene.project, fake);
      expect(check.present).toBe(false);
      expect(
        await scene.worktrees.remove(scene.project, fake, {
          fingerprint: check.fingerprint,
          deleteUnpushed: true,
        }),
      ).toEqual({ removed: true, branchDeleted: false, folderLeft: true });
    }
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("one\n");
    expect(readFileSync(join(otherWorktree, "o.txt"), "utf8")).toBe("o\n");
    expect(worktreeList(other)).toContain(otherWorktree);
    expect(branches()).toEqual(["main", made.branch]);
  });

  test("a removal has 300 seconds in all", async () => {
    for (const late of [false, true]) {
      const made = await create(open(), { hint: `slow ${late}` });
      const clock = new TestClock();
      const steps = steppedGit(["worktree remove"]);
      const scene = open({ environment: steps.environment, clock });
      const { fingerprint } = await scene.worktrees.check(scene.project, record(made));
      const removing = scene.worktrees.remove(scene.project, record(made), {
        fingerprint,
        deleteUnpushed: false,
      });
      await waitForStep(steps, "worktree remove");
      if (late) {
        clock.advance(300_000);
        expect(await failure(removing)).toEqual({
          code: errorCode.timedOut,
          message: removeTimedOutMessage,
        });
        expect(branches()).toContain(made.branch);
      } else {
        clock.advance(299_999);
        steps.open("worktree remove");
        expect(await removing).toEqual({ removed: true, branchDeleted: true, folderLeft: false });
      }
    }
  });
});

describe("the plan before worktree add", () => {
  test("names the folder, branch, repository, session folder and base commit before anything is made", async () => {
    write(repo, "app/main.ts", "export {};\n");
    commitAll(env, repo, "app");
    const scene = open();
    const seen: { plan: PlannedWorktree; folderExisted: boolean; branches: string[] }[] = [];
    const made = await scene.worktrees.create({
      id: randomUUID(),
      project: scene.add(join(repo, "app")),
      base: { kind: "current" },
      hint: "planned",
      planned: (plan) => {
        seen.push({ plan, folderExisted: existsSync(plan.folder), branches: branches() });
      },
    });
    expect(seen).toEqual([
      {
        plan: {
          id: made.id,
          folder: made.folder,
          branch: "ws/planned",
          repository: made.repository,
          sessionFolder: join(made.folder, "app"),
          commit: head(repo),
        },
        folderExisted: false,
        branches: ["main"],
      },
    ]);
    expect(made.sessionFolder).toBe(join(made.folder, "app"));
  });

  test("a plan that throws fails the creation with its error, and nothing is made", async () => {
    const scene = open();
    const refusal = new Error("The record could not be written");
    await expect(
      scene.worktrees.create({
        id: randomUUID(),
        project: scene.project,
        base: { kind: "current" },
        hint: "refused",
        planned: () => Promise.reject(refusal),
      }),
    ).rejects.toBe(refusal);
    expect(branches()).toEqual(["main"]);
    expect(worktreeList()).toEqual([repo]);
    expect(existsSync(join(dataDir, "worktrees", "repo", "ws-refused"))).toBe(false);
  });
});

describe("rolling back a planned worktree", () => {
  function planOf(made: CreatedWorktree) {
    return { ...record(made), commit: made.commit };
  }

  test("removes the folder, Git's record and the branch, and a second roll-back changes nothing", async () => {
    const scene = open();
    const made = await create(scene, { hint: "undone" });
    write(made.folder, "untracked.txt", "x\n");
    await scene.worktrees.rollBack(scene.project, planOf(made));
    expect(existsSync(made.folder)).toBe(false);
    expect(worktreeList()).toEqual([repo]);
    expect(branches()).toEqual(["main"]);
    await scene.worktrees.rollBack(scene.project, planOf(made));
    expect(branches()).toEqual(["main"]);
    expect(scene.logs.at(-1)).toMatch(/^Worktree roll-back for the project .* ended with ok after/);
  });

  test("rolling back preserves staged work when the link is unreadable", async () => {
    const scene = open();
    const made = await create(scene, { hint: "staged" });
    write(made.folder, "a.txt", "staged\n");
    git(env, made.folder, "add", "a.txt");
    write(made.folder, "a.txt", "working\n");
    const link = join(made.folder, ".git");
    for (const mode of [0, 0o644]) {
      chmodSync(link, mode);
      await expect(scene.worktrees.rollBack(scene.project, planOf(made))).rejects.toMatchObject({
        code: errorCode.gitFailed,
      });
    }
    expect(git(env, made.folder, "show", ":a.txt")).toBe("staged\n");
  });

  test("rolling back a symbolic branch preserves main", async () => {
    const scene = open();
    const made = await create(scene, { hint: "linked" });
    git(env, made.folder, "switch", "--detach");
    git(env, repo, "symbolic-ref", `refs/heads/${made.branch}`, "refs/heads/main");
    await scene.worktrees.rollBack(scene.project, planOf(made));
    expect(branches()).toEqual(["main", made.branch]);
  });

  test("a branch another record holds is kept, and one this record holds goes", async () => {
    const scene = open();
    const made = await create(scene, { hint: "held" });
    const key = `${made.repository}:${made.branch}`;
    scene.held.branches.set(key, randomUUID());
    await scene.worktrees.rollBack(scene.project, planOf(made));
    expect(existsSync(made.folder)).toBe(false);
    expect(branches()).toEqual(["main", made.branch]);
    expect(scene.logs).toContain(
      `Kept the branch of the worktree ${made.id}: another session holds it`,
    );
    scene.held.branches.set(key, made.id);
    await scene.worktrees.rollBack(scene.project, planOf(made));
    expect(branches()).toEqual(["main"]);
  });

  test("a worktree Git does not remove is removed all the same, but not one made in its place meanwhile", async () => {
    for (const replaced of [false, true]) {
      const made = await create(open(), { hint: `refused ${replaced}` });
      const bin = join(root, `bin-${replaced}`);
      writeGitWrapper(
        bin,
        env,
        `case " $* " in *" worktree remove "*)
${replaced ? replacing(made) : ""}
exit 128;;
esac`,
      );
      const scene = open({ environment: { ...env, PATH: pathWith(env, bin) } });
      const rolling = scene.worktrees.rollBack(scene.project, planOf(made));
      if (replaced) {
        expect((await failure(rolling)).message).toBe(
          "The worktree's folder could not be removed.",
        );
        expectReplacement(made);
      } else {
        await rolling;
        expect(existsSync(made.folder)).toBe(false);
        expect(worktreeList()).toEqual([repo]);
        expect(branches()).toEqual(["main"]);
      }
    }
  });

  test("a branch that moved on is kept, and the folder still goes", async () => {
    const scene = open();
    const made = await create(scene, { hint: "moved" });
    write(made.folder, "b.txt", "b\n");
    commitAll(env, made.folder, "moved on");
    const moved = head(made.folder);
    await scene.worktrees.rollBack(scene.project, planOf(made));
    expect(existsSync(made.folder)).toBe(false);
    expect(head(repo, "ws/moved")).toBe(moved);
    expect(scene.logs).toContain(`Kept the branch of the worktree ${made.id}: it moved on`);
  });

  test("a roll-back whose folder cannot be removed fails, and a later one finishes it", async () => {
    const scene = open();
    const made = await create(scene, { hint: "stuck" });
    const parent = join(made.folder, "..");
    chmodSync(parent, 0o555);
    try {
      expect(await failure(scene.worktrees.rollBack(scene.project, planOf(made)))).toEqual({
        code: errorCode.gitFailed,
        message: "The worktree's folder could not be removed.",
      });
    } finally {
      chmodSync(parent, 0o755);
    }
    expect(existsSync(made.folder)).toBe(true);
    await scene.worktrees.rollBack(scene.project, planOf(made));
    expect(existsSync(made.folder)).toBe(false);
    expect(worktreeList()).toEqual([repo]);
  });
});

describe("turns", () => {
  test("changes in one repository take turns, keyed by its common Git folder; reads and other repositories do not wait", async () => {
    write(repo, "app/main.ts", "export {};\n");
    commitAll(env, repo, "app");
    const linked = join(root, "linked");
    git(env, repo, "worktree", "add", "-q", "-b", "side", linked);
    const other = join(root, "other");
    initRepository(env, other);
    write(other, "o.txt", "o\n");
    commitAll(env, other, "other");
    const time = watchedClock();
    const steps = steppedGit(["worktree add"]);
    const scene = open({ environment: steps.environment, clock: time.watched });
    const held = create(scene, { hint: "same" });
    await waitForStep(steps, "worktree add");
    const second = create(scene, { hint: "same" });
    const subfolder = create(scene, { project: scene.add(join(repo, "app")), hint: "sub" });
    const fromLinked = create(scene, { project: scene.add(linked), hint: "linked" });
    await vi.waitFor(() => expect(time.waiting()).toBe(3), { timeout: 60_000 });
    const elsewhere = create(scene, { project: scene.add(other), hint: "elsewhere" });
    await waitForStep(steps, "worktree add", 2);
    expect(time.waiting()).toBe(3);
    expect((await scene.worktrees.bases({ project: scene.project })).current.branch).toBe("main");
    const otherMade = await create(open(), { project: undefined, hint: "unrelated" });
    expect((await scene.worktrees.check(scene.project, record(otherMade))).present).toBe(true);
    steps.open("worktree add");
    const made = await Promise.all([held, second, subfolder, fromLinked, elsewhere]);
    expect(made.map((worktree) => worktree.branch)).toEqual([
      "ws/same",
      "ws/same-2",
      "ws/sub",
      "ws/linked",
      "ws/elsewhere",
    ]);
    expect(new Set(made.map((worktree) => worktree.folder)).size).toBe(5);
  });

  test("a create has 420 seconds in all, and one whose time passes while it waits runs nothing", async () => {
    remoteWithClone();
    const time = watchedClock();
    const steps = steppedGit(["fetch", "for-each-ref", "worktree add", "update-ref"]);
    const scene = open({ environment: steps.environment, clock: time.watched });
    const first = create(scene, {
      base: { kind: "remote", remote: "origin", branch: "main" },
      hint: "first",
    });
    await waitForStep(steps, "fetch");
    time.clock.advance(10_000);
    const waiter = create(scene, { branch: "never-made" });
    await vi.waitFor(() => expect(time.waiting()).toBe(1), { timeout: 60_000 });
    time.clock.advance(109_000);
    steps.open("fetch");
    await waitForStep(steps, "for-each-ref");
    time.clock.advance(6_000);
    steps.open("for-each-ref");
    await waitForStep(steps, "worktree add");
    time.clock.advance(294_999);
    expect(steps.started("update-ref")).toBe(0);
    time.clock.advance(1);
    await waitForStep(steps, "update-ref");
    time.clock.advance(10_000);
    expect(await failure(waiter)).toEqual({
      code: errorCode.timedOut,
      message: createTimedOutMessage,
    });
    time.clock.advance(50_000);
    expect(await failure(first)).toEqual({
      code: errorCode.timedOut,
      message: createTimedOutMessage,
    });
    expect(steps.calls().filter((line) => line.includes("never-made"))).toEqual([]);
    expect(scene.logs).toContain("The clean-up after a failed worktree add ended with timed_out");
    steps.open("worktree add");
    steps.open("update-ref");
    expect(branches()).toEqual(["main", "ws/first"]);
    expect(worktreeList()).toEqual([repo]);
  });
});

describe("limits on Git calls", () => {
  test("the fetch before a create stops at 120 seconds with fetch_failed, and nothing is made", async () => {
    remoteWithClone();
    for (const late of [false, true]) {
      const clock = new TestClock();
      const steps = steppedGit(["fetch"]);
      const scene = open({ environment: steps.environment, clock });
      const creating = create(scene, {
        base: { kind: "remote", remote: "origin", branch: "main" },
        hint: `fetched ${late}`,
      });
      await waitForStep(steps, "fetch");
      if (late) {
        clock.advance(120_000);
        expect(await failure(creating)).toEqual({
          code: errorCode.fetchFailed,
          message: fetchTimedOutMessage,
        });
        expect(branches()).not.toContain("ws/fetched-true");
      } else {
        clock.advance(119_999);
        steps.open("fetch");
        expect((await creating).branch).toBe("ws/fetched-false");
      }
    }
  });
});

describe("removal beside writes", () => {
  test("a commit in a worktree being removed gets git_busy, and one in another worktree runs", async () => {
    const steps = steppedGit(["worktree remove"]);
    const scene = open({ environment: steps.environment });
    const removed = await create(scene, { hint: "removed" });
    const kept = await create(scene, { hint: "kept" });
    write(removed.folder, "r.txt", "r\n");
    git(env, removed.folder, "add", "r.txt");
    write(kept.folder, "k.txt", "k\n");
    git(env, kept.folder, "add", "k.txt");
    const removedProject = scene.add(removed.folder);
    const keptProject = scene.add(kept.folder);
    const { fingerprint } = await scene.worktrees.check(scene.project, record(removed));
    const removing = scene.worktrees.remove(scene.project, record(removed), {
      fingerprint,
      deleteUnpushed: true,
    });
    await waitForStep(steps, "worktree remove");
    expect(
      await failure(scene.writer.commit({ target: { project: removedProject }, message: "No" })),
    ).toEqual({ code: errorCode.gitBusy, message: writeBusyMessage });
    await scene.writer.commit({ target: { project: keptProject }, message: "Yes" });
    expect(git(env, kept.folder, "log", "-1", "--format=%s").trim()).toBe("Yes");
    steps.open("worktree remove");
    expect(await removing).toEqual({ removed: true, branchDeleted: true, folderLeft: false });
  });
});

describe("no prompt on a fetch", () => {
  test("a remote that answers 401 fails with fetch_failed and the sign-in message, and no password program runs", async () => {
    const server = createServer((_request, response) => {
      response.writeHead(401, { "WWW-Authenticate": 'Basic realm="test"' });
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      if (address === null || typeof address === "string") throw new Error("No port");
      const marker = join(root, "askpass-ran");
      const askpass = join(root, "askpass");
      writeFileSync(askpass, `#!/bin/sh\n: > '${marker}'\necho secret\n`, { mode: 0o755 });
      git(env, repo, "remote", "add", "origin", `http://127.0.0.1:${address.port}/r.git`);
      git(env, repo, "config", "core.askPass", askpass);
      const scene = open({ environment: { ...env, GIT_ASKPASS: askpass, SSH_ASKPASS: askpass } });
      expect(
        await failure(
          create(scene, { base: { kind: "remote", remote: "origin", branch: "main" }, hint: "x" }),
        ),
      ).toEqual({
        code: errorCode.fetchFailed,
        message:
          "Git could not sign in to origin. Set up a credential helper or an SSH key that works without a prompt on this connection, then try again.",
      });
      expect(existsSync(marker)).toBe(false);
      expect(branches()).toEqual(["main"]);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

test("the remaining cleanup budget includes the repository queue and prevents a late removal", async () => {
  const clock = new TestClock();
  const scene = open({ clock });
  const made = await create(scene, { branch: "to-keep" });
  const check = await scene.worktrees.check(scene.project, record(made));
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let planned = false;
  const creation = scene.worktrees.create({
    project: scene.project,
    id: randomUUID(),
    branch: "held",
    base: { kind: "current" },
    planned: () => {
      planned = true;
      return held;
    },
  });
  await vi.waitFor(() => expect(planned).toBe(true), { timeout: 10_000 });
  const window = new CleanupWindow(clock, 15_000, new AbortController().signal);
  const waiting = vi.spyOn(clock, "setTimeout");
  const started = vi.fn();
  const removing = scene.worktrees.remove(scene.project, record(made), {
    fingerprint: check.fingerprint,
    deleteUnpushed: false,
    cleanup: { window, started, ready: () => true, confirm: async () => true },
  });
  await vi.waitFor(
    () =>
      expect(waiting.mock.calls.filter(([, ms]) => ms === 15_000).length).toBeGreaterThanOrEqual(4),
    { timeout: 10_000 },
  );
  clock.advance(15_000);
  await expect(removing).rejects.toMatchObject({ code: "timed_out" });
  expect(started).toHaveBeenCalledTimes(1);
  waiting.mockRestore();
  release();
  await creation;
  expect(worktreeList()).toContain(made.folder);
  expect(branches()).toContain(made.branch);
});

describe("Windows removal with real Git and simulated file handles", () => {
  function windows(clock?: SessionClock) {
    const windowsFiles = testWorktreeFiles();
    const scene = open({ windowsFiles, clock });
    return {
      ...scene,
      windowsFiles,
      async remove(made: CreatedWorktree, close?: () => Promise<void>) {
        const { fingerprint } = await scene.worktrees.check(scene.project, made);
        return scene.worktrees.remove(scene.project, made, {
          fingerprint,
          deleteUnpushed: true,
          close,
        });
      },
    };
  }

  test("a held file leaves rollback pending and a retry finishes without Git removal", async () => {
    const clock = new TestClock();
    const scene = windows(clock);
    const made = await create(scene, { hint: "rollback" });
    scene.windowsFiles.hooks.probe = (path) => {
      if (path === join(made.folder, "a.txt")) {
        queueMicrotask(() => clock.advance(1500));
        throw Object.assign(new Error("Sharing violation"), { code: "EBUSY" });
      }
    };
    await expect(scene.worktrees.rollBack(scene.project, made)).rejects.toMatchObject({
      code: errorCode.gitFailed,
      message: expect.stringContaining(made.folder),
    });
    expect(scene.windowsFiles.removed).toEqual([]);
    expect(worktreeList()).toContain(made.folder);
    expect(branches()).toContain(made.branch);
    scene.windowsFiles.hooks.probe = vi.fn();
    await scene.worktrees.rollBack(scene.project, { ...made, recoveryProject: scene.project });
    expect(worktreeList()).toEqual([repo]);
    expect(branches()).toEqual(["main"]);
    noGitRemoval(scene);
  });

  test("a cleanup that loses eligibility during preflight leaves the record and branch", async () => {
    const scene = windows();
    const made = await create(scene, { hint: "cleanup" });
    const check = await scene.worktrees.check(scene.project, made);
    const window = new CleanupWindow(systemSessionClock, 30000, new AbortController().signal);
    const cleanup = {
      window,
      started: vi.fn(),
      confirm: async () => true,
      eligible: true,
      ready() {
        return this.eligible;
      },
    };
    scene.windowsFiles.hooks.probe = () => {
      cleanup.eligible = false;
    };
    try {
      const result = await scene.worktrees.remove(scene.project, made, {
        fingerprint: check.fingerprint,
        deleteUnpushed: false,
        close: vi.fn(async () => {}),
        cleanup,
      });
      expect(result).toEqual({ removed: false, check });
      expect(scene.windowsFiles.removed).toEqual([]);
      expect(branches()).toContain(made.branch);
      noGitRemoval(scene);
    } finally {
      window.close();
    }
  });

  test("a changed index stays available with the working copy", async () => {
    const scene = windows();
    const made = await create(scene, { hint: "staged" });
    write(made.folder, "a.txt", "staged");
    git(env, made.folder, "add", "a.txt");
    write(made.folder, "a.txt", "working");
    await expect(scene.remove(made)).rejects.toMatchObject({ code: errorCode.gitFailed });
    expect(scene.windowsFiles.removed).toEqual([]);
    expect(git(env, made.folder, "show", ":a.txt")).toBe("staged");
    expect(readFileSync(join(made.folder, "a.txt"), "utf8")).toBe("working");
  });

  test("checks the project and both Git folders before using network paths", async () => {
    const db = memoryDatabase();
    const unc = "//host/share";
    const system = new Programs(true, {
      isFile: vi.fn(),
      checkExecute: vi.fn(),
      readLauncher: vi.fn(),
    });
    const targets = new GitTargets({ db, system, projects: { get: () => ({ path: unc }) } });
    await expect(targets.folder({ project: "p" })).rejects.toThrow(/local drive/);
    for (const [root, gitDir] of [
      [unc, repo],
      [repo, unc],
    ]) {
      await expect(
        targets.discover(
          async () => ({
            code: 0,
            cut: false,
            stderr: "",
            stdout: Buffer.from(root + "\n" + gitDir + "\n"),
          }),
          repo,
        ),
      ).rejects.toThrow(/local drive/);
    }
    db.close();
  });

  test("failed creation rolls back under its creation lock before the ownership mark exists", async () => {
    const scene = windows();
    let plan: PlannedWorktree | undefined;
    const undone = vi.fn();
    const cancelled = new Error("Cancelled after checkout");
    await expect(
      scene.worktrees.create({
        id: randomUUID(),
        project: scene.project,
        branch: "cancelled",
        base: { kind: "current" },
        planned: (next) => {
          plan = next;
        },
        check: () => {
          if (plan && existsSync(join(plan.folder, ".git"))) throw cancelled;
        },
        undone,
      }),
    ).rejects.toBe(cancelled);
    expect(undone).toHaveBeenCalledOnce();
    expect(scene.windowsFiles.removed.at(-2)).toBe(plan!.folder);
    expect(branches()).toEqual(["main"]);
    expect(worktreeList()).toEqual([repo]);
    noGitRemoval(scene);
  });

  function noGitRemoval(scene: Scene) {
    expect(
      scene.commands.filter(
        ([command, action]) =>
          command === "worktree" && (action === "remove" || action === "prune"),
      ),
    ).toEqual([]);
  }

  test("removes only the verified worktree, keeping another missing record and its branch", async () => {
    const scene = windows();
    const other = await create(scene, { hint: "other" });
    rmSync(other.folder, { recursive: true });
    const made = await create(scene, { hint: "mine" });
    write(made.folder, ".env", "secret");
    write(made.folder, "a.txt", "new");
    expect(await scene.remove(made)).toEqual({
      removed: true,
      branchDeleted: true,
      folderLeft: false,
    });
    expect(worktreeList()).toEqual([repo, other.folder]);
    expect(branches()).toEqual(["main", other.branch]);
    expect(scene.windowsFiles.removed.slice(-3, -1)).toEqual([
      join(made.folder, ".git"),
      made.folder,
    ]);
    noGitRemoval(scene);
  });

  test("rechecks after closing programs and after probing the record", async () => {
    const scene = windows();
    const made = await create(scene, { hint: "changed" });
    const change = async () => {
      write(made.folder, "new.txt", "after closing");
    };
    expect(await scene.remove(made, change)).toMatchObject({
      removed: false,
      check: { untracked: { count: 1 } },
    });
    let changed = false;
    scene.windowsFiles.hooks.probe = (path) => {
      if (path.endsWith("whaleshark") && !changed) {
        changed = true;
        write(made.folder, "late", "after probing");
      }
    };
    expect(await scene.remove(made)).toMatchObject({
      removed: false,
      check: { untracked: { count: 2 } },
    });
    expect(scene.windowsFiles.removed).toEqual([]);
    noGitRemoval(scene);
  });

  test.each([false, true])(
    "only clears the verified record when the checkout is missing (replacement %s)",
    async (replacement) => {
      const scene = windows();
      const made = await create(scene, { hint: "gone" });
      rmSync(made.folder, { recursive: true });
      if (replacement) write(made.folder, "mine", "safe");
      expect(await scene.remove(made)).toEqual({
        removed: true,
        branchDeleted: true,
        folderLeft: replacement,
      });
      if (replacement) expect(readFileSync(join(made.folder, "mine"), "utf8")).toBe("safe");
      expect(worktreeList()).toEqual([repo]);
      noGitRemoval(scene);
    },
  );

  test("rollback accepts its own creation lock and respects a different lock", async () => {
    const scene = windows();
    const made = await create(scene, { hint: "locked" });
    const record = git(env, made.folder, "rev-parse", "--absolute-git-dir").trim();
    rmSync(join(record, "whaleshark"));
    git(env, repo, "worktree", "lock", "--reason", "someone else", made.folder);
    await expect(scene.worktrees.rollBack(scene.project, made)).rejects.toMatchObject({
      code: errorCode.gitFailed,
    });
    expect(branches()).toContain(made.branch);
    write(record, "locked", "Whaleshark is making the worktree " + made.id + "\n");
    await scene.worktrees.rollBack(scene.project, made);
    expect(worktreeList()).toEqual([repo]);
    expect(branches()).toEqual(["main"]);
    noGitRemoval(scene);
  });

  test("never drops a unique commit even when branch deletion was requested", async () => {
    const scene = windows();
    const made = await create(scene, { hint: "unique" });
    write(made.folder, "only", "here");
    commitAll(env, made.folder);
    const tip = head(made.folder);
    expect(await scene.remove(made)).toMatchObject({ removed: true, branchDeleted: false });
    expect(head(repo, made.branch)).toBe(tip);
    noGitRemoval(scene);
  });

  test("an ignored nested repository blocks removal and can be retried", async () => {
    const scene = windows();
    const made = await create(scene, { hint: "nested" });
    write(made.folder, "build/nested/.git/config", "data");
    await expect(scene.remove(made)).rejects.toMatchObject({ code: errorCode.gitFailed });
    expect(scene.windowsFiles.removed).toEqual([]);
    expect(branches()).toContain(made.branch);
    rmSync(join(made.folder, "build"), { recursive: true });
    expect(await scene.remove(made)).toMatchObject({ removed: true });
    noGitRemoval(scene);
  });

  test.each(["//server/share", "\\\\?\\UNC\\host\\share"])(
    "refuses network destinations and stored folders before Git or creation at %s",
    async (path) => {
      const scene = windows();
      scene.settings.worktreeFolder = path;
      await expect(create(scene)).rejects.toThrow(/local drive/);
      const plan = {
        id: "own",
        folder: path,
        repository: join(repo, ".git"),
        branch: "mine",
        commit: head(repo),
      };
      await expect(scene.worktrees.rollBack(scene.project, plan)).rejects.toThrow(/local drive/);
      await expect(
        scene.worktrees.check(scene.project, { ...plan, folder: repo, repository: path }),
      ).rejects.toThrow(/local drive/);
      expect(scene.commands).toEqual([]);
      expect(branches()).toEqual(["main"]);
      expect(scene.windowsFiles.opened).toEqual([]);
    },
  );
});

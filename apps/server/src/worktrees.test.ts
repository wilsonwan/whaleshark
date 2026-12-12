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
import { TestClock } from "./test-sessions.ts";
import { systemSessionClock, type SessionClock } from "./timeline.ts";
import { maxWaitingWorktreeChanges, worktreeBusyMessage } from "./worktree-turns.ts";
import {
  killListed,
  steppedGit as gitSteps,
  waitForStep,
  watchedClock,
} from "./worktree-test-support.ts";
import {
  fetchTimedOutMessage,
  maxCheckPaths,
  notARepositoryMessage,
  tooManyChangesMessage,
  submodulesMessage,
  tooManyIgnoredMessage,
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

afterEach(() => {
  killListed(pids);
  rmSync(root, { recursive: true, force: true });
});

interface SceneOptions {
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
  const targets = new GitTargets({ db, projects });
  const slots = new GitWriteSlots();
  const settings: { worktreeFolder: string | null; branchPrefix: string } = {
    worktreeFolder: null,
    branchPrefix: "ws/",
  };
  const held = { folders: new Set<string>(), branches: new Map<string, string>() };
  const worktrees = new Worktrees({
    runGit,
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
  const writer = new GitWriter({ runGit, clock, targets, slots, log: () => {} });
  const add = (path: string) => projects.add(realpathSync(path)).id;
  return { worktrees, projects, settings, held, logs, writer, add, project: add(repo) };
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

/** Shell that puts another worktree, with an ignored file of its own, in the place of `made`. */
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
  test("a folder that is not in a repository, and a bare repository, are not repositories", async () => {
    const plain = join(root, "plain");
    mkdirSync(plain);
    const bare = join(root, "bare.git");
    git(env, root, "init", "-q", "--bare", bare);
    const scene = open();
    for (const folder of [plain, bare]) {
      const project = scene.add(folder);
      expect(await failure(scene.worktrees.bases({ project }))).toEqual({
        code: errorCode.notARepository,
        message: notARepositoryMessage,
      });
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

  test("a project that is a linked worktree makes worktrees of the same repository", async () => {
    const linked = join(root, "linked");
    git(env, repo, "worktree", "add", "-q", "-b", "side", linked);
    write(linked, "side.txt", "side\n");
    commitAll(env, linked, "side");
    const scene = open();
    const project = scene.add(linked);
    const made = await create(scene, { project, hint: "from side" });
    expect(made.repository).toBe(join(repo, ".git"));
    expect(made.commit).toBe(head(linked));
    expect(worktreeList()).toContain(made.folder);
    const bases = await scene.worktrees.bases({ project });
    expect(bases.current.branch).toBe("side");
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

  test("a hint in Japanese only gives ws/session, then ws/session-2", async () => {
    const scene = open();
    expect((await create(scene, { hint: "ログインを直して" })).branch).toBe("ws/session");
    expect((await create(scene, { hint: "ログインを直して" })).branch).toBe("ws/session-2");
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

  test("the suffixes run up to -99, and past them the creation fails with branch_exists", async () => {
    const commit = head(repo);
    const names = [
      "ws/session",
      ...Array.from({ length: 97 }, (_, index) => `ws/session-${index + 2}`),
    ];
    shell(
      env,
      repo,
      `printf '${names.map((name) => `create refs/heads/${name} ${commit}\\n`).join("")}' | git update-ref --stdin`,
    );
    const scene = open();
    expect((await create(scene)).branch).toBe("ws/session-99");
    expect(await failure(create(scene))).toEqual({
      code: errorCode.branchExists,
      message: "The branches ws/session and ws/session-2 to -99 are all taken.",
    });
  });

  test("the folder gets -2 to -99 when taken, and past them the creation fails and makes no branch", async () => {
    const place = join(dataDir, "worktrees", "repo");
    mkdirSync(join(place, "ws-taken"), { recursive: true });
    for (let suffix = 2; suffix <= 98; suffix++) mkdirSync(join(place, `ws-taken-${suffix}`));
    const scene = open();
    const made = await create(scene, { branch: "ws/taken" });
    expect(made.folder).toBe(join(place, "ws-taken-99"));
    expect(await failure(create(scene, { branch: "ws-taken" }))).toEqual({
      code: errorCode.gitFailed,
      message: "The worktree folder is full of folders named ws-taken, up to ws-taken-99.",
    });
    expect(branches()).not.toContain("ws-taken");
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

  test("a given name holding a NUL gives invalid_branch", async () => {
    expect(await failure(create(open(), { branch: "nul\0here" }))).toEqual({
      code: errorCode.invalidBranch,
      message: "nulhere is not a valid branch name.",
    });
    expect(branches()).toEqual(["main"]);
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

  test("a worktree folder that cannot be made gives git_failed with the reason, and nothing is made", async () => {
    const locked = join(root, "locked");
    mkdirSync(locked, { mode: 0o500 });
    const scene = open();
    scene.settings.worktreeFolder = join(locked, "worktrees");
    expect(await failure(create(scene, { hint: "nowhere" }))).toEqual({
      code: errorCode.gitFailed,
      message:
        "The worktree folder could not be made: permission denied (EACCES). Choose another worktree folder in the settings.",
    });
    expect(branches()).toEqual(["main"]);
    expect(readdirSync(locked)).toEqual([]);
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
      message: "The project's folder has no commit yet, so a worktree cannot start from it.",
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

  test("200 local and 500 remote branches are not cut", async () => {
    const commit = head(repo);
    refsAt(commit, [
      ...Array.from({ length: 199 }, (_, index) => `refs/heads/b${String(index).padStart(3, "0")}`),
      ...Array.from(
        { length: 500 },
        (_, index) => `refs/remotes/origin/r${String(index).padStart(3, "0")}`,
      ),
    ]);
    const scene = open();
    const bases = await scene.worktrees.bases({ project: scene.project });
    expect(bases.local).toHaveLength(200);
    expect(bases.remote).toHaveLength(500);
    expect(bases.truncated).toBe(false);
  });

  test("a name longer than 255 bytes, and one that is not UTF-8, is left out and counted", async () => {
    const commit = head(repo);
    refsAt(commit, [
      `refs/heads/${"a".repeat(200)}/${"b".repeat(55)}`,
      `refs/heads/${"c".repeat(200)}/${"d".repeat(54)}`,
    ]);
    shell(env, repo, `git update-ref "refs/heads/bad$(printf '\\377')" ${commit}`);
    const scene = open();
    const bases = await scene.worktrees.bases({ project: scene.project });
    expect(bases.local.map((base) => base.branch).sort()).toEqual(
      [`${"c".repeat(200)}/${"d".repeat(54)}`, "main"].sort(),
    );
    expect(bases.omitted).toBe(2);
    expect(bases.truncated).toBe(true);
  });

  test("a branch listing past 8 MiB keeps what was read and is truncated", async () => {
    const bin = join(root, "bin");
    writeGitWrapper(
      bin,
      env,
      `case " $* " in *" for-each-ref "*"refs/heads/"*)
printf 'refs/heads/kept\\000\\n'
head -c ${8 * 1024 * 1024} /dev/zero | tr '\\0' a
exit 0;;
esac`,
    );
    const scene = open({ environment: { ...env, PATH: pathWith(env, bin) } });
    const bases = await scene.worktrees.bases({ project: scene.project });
    expect(bases.local).toEqual([{ branch: "kept" }]);
    expect(bases.truncated).toBe(true);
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

  test("a base without the project's folder, or with a link there, is refused and nothing is left", async () => {
    write(repo, "elsewhere/web/keep.txt", "keep\n");
    symlinkSync("elsewhere", join(repo, "app"));
    commitAll(env, repo, "a link in the folder's place");
    git(env, repo, "branch", "linked");
    git(env, repo, "branch", "without", "HEAD~1");
    rmSync(join(repo, "app"));
    write(repo, "app/web/main.ts", "export {};\n");
    commitAll(env, repo, "app");
    const before = branches();
    const scene = open();
    const project = scene.add(join(repo, "app", "web"));
    for (const branch of ["without", "linked"]) {
      expect(await failure(create(scene, { project, base: { kind: "local", branch } }))).toEqual({
        code: errorCode.notFound,
        message:
          "The chosen base does not have the project's folder, so a session cannot start there.",
      });
      expect(worktreeList()).toEqual([repo]);
      expect(branches()).toEqual(before);
      expect(readdirSync(join(dataDir, "worktrees", "repo"))).toEqual([]);
    }
  });

  test("a worktree Git kept no record of fails the creation, and its branch goes", async () => {
    const hooks = join(repo, ".git", "hooks");
    mkdirSync(hooks, { recursive: true });
    writeFileSync(
      join(hooks, "post-checkout"),
      '#!/bin/sh\nrm -rf "$(git rev-parse --absolute-git-dir)" "$PWD"\n',
      { mode: 0o755 },
    );
    expect(await failure(create(open(), { hint: "unrecorded" }))).toEqual({
      code: errorCode.gitFailed,
      message: "Git kept no record of the new worktree.",
    });
    expect(branches()).toEqual(["main"]);
    expect(worktreeList()).toEqual([repo]);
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
const addTimedOutMessage = "Git did not make the worktree within 5 minutes, and was stopped.";
const removeTimedOutMessage = "The removal did not finish within 5 minutes and was stopped.";
const checkTimedOutMessage = "The check did not finish within 60 seconds.";

describe("a repository with no commit, and an ignore listing past 1 MiB", () => {
  test("a repository with no commit has no current commit, and creating from it gives not_found", async () => {
    const empty = join(root, "empty");
    initRepository(env, empty);
    const scene = open();
    const project = scene.add(empty);
    expect((await scene.worktrees.bases({ project })).current).toEqual({
      branch: "main",
      commit: null,
    });
    expect(await failure(create(scene, { project, hint: "x" }))).toEqual({
      code: errorCode.notFound,
      message: "The project's folder has no commit yet, so a worktree cannot start from it.",
    });
  });

  test("an ignore listing past 1 MiB skips the copy as unreadable, and fails the check with too_large", async () => {
    write(repo, ".env", "SECRET=1\n");
    const made = await create(open(), { hint: "listed" });
    write(made.folder, ".env", "CHANGED=1\n");
    const bin = join(root, "bin");
    writeGitWrapper(
      bin,
      env,
      `case " $* " in *" ls-files "*)
head -c ${1024 * 1024 + 1} /dev/zero
exit 0;;
esac`,
    );
    const scene = open({ environment: { ...env, PATH: pathWith(env, bin) } });
    const copied = await create(scene, { hint: "unlisted" });
    expect(copied.copy).toMatchObject({
      files: 0,
      skipped: [{ path: ".env", reason: "unreadable" }],
    });
    expect(existsSync(join(copied.folder, ".env"))).toBe(false);
    expect(await failure(scene.worktrees.check(scene.project, record(made)))).toEqual({
      code: errorCode.tooLarge,
      message: tooManyIgnoredMessage,
    });
  });
});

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

  test("the paths stop at 20 and the counts go on", async () => {
    const scene = open();
    const made = await create(scene, { hint: "many" });
    for (let index = 0; index < 25; index++) write(made.folder, `u${index}.txt`, "u\n");
    for (let index = 0; index < 23; index++) write(made.folder, `.env.${index}`, "e\n");
    const check = await scene.worktrees.check(scene.project, record(made));
    expect(maxCheckPaths).toBe(20);
    expect(check.untracked.count).toBe(25);
    expect(check.untracked.paths).toHaveLength(20);
    expect(check.ignoredChanged.count).toBe(23);
    expect(check.ignoredChanged.paths).toHaveLength(20);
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

  test("past 1,000 unpushed commits the count stops at 1,000 with more, and 10 are listed", async () => {
    const scene = open();
    const made = await create(scene, { hint: "long" });
    const stream = Array.from(
      { length: 1001 },
      (_, index) =>
        `commit refs/heads/ws/long\nmark :${index + 1}\ncommitter T <t@example.com> ${1_700_000_000 + index} +0000\ndata ${`c${index}`.length}\nc${index}\nfrom ${index === 0 ? made.commit : `:${index}`}\n\n`,
    ).join("");
    const file = join(root, "stream");
    writeFileSync(file, stream);
    shell(env, made.folder, `git fast-import --quiet < '${file}'`);
    const check = await scene.worktrees.check(scene.project, record(made));
    expect(check.unpushed.count).toBe(1000);
    expect(check.unpushed.more).toBe(true);
    expect(check.unpushed.commits.map((commit) => commit.subject)).toEqual(
      Array.from({ length: 10 }, (_, index) => `c${1000 - index}`),
    );
    expect(check.changed.count).toBe(0);
  });

  test("an operation in progress is named", async () => {
    const scene = open();
    const made = await create(scene, { hint: "rebasing" });
    write(made.folder, "a.txt", "worktree\n");
    commitAll(env, made.folder, "worktree side");
    write(repo, "a.txt", "main\n");
    commitAll(env, repo, "main side");
    shell(env, made.folder, "git rebase main > /dev/null 2>&1 || true");
    expect((await scene.worktrees.check(scene.project, record(made))).operation).toBe("rebase");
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
      () => write(made.folder, "new.txt", "new\n"),
      () => write(made.folder, ".env", "IGNORED=1\n"),
      () => write(made.folder, ".env.other", "IGNORED=2\n"),
      () => git(env, made.folder, "add", "-A"),
      () => commitAll(env, made.folder, "commit"),
      () => git(env, repo, "worktree", "lock", made.folder),
      () => git(env, repo, "branch", "-f", "keeper", "ws/print"),
      () => rmSync(made.folder, { recursive: true }),
    ];
    for (const change of changes) {
      change();
      const next = await fingerprint();
      expect(seen).not.toContain(next);
      seen.push(next);
      expect(await fingerprint()).toBe(next);
    }
  });

  test("a status past 32 MiB fails with too_large, and a removal then removes nothing", async () => {
    const scene0 = open();
    const made = await create(scene0, { hint: "huge" });
    const bin = join(root, "bin");
    writeGitWrapper(
      bin,
      env,
      `case " $* " in *" status "*)
head -c ${32 * 1024 * 1024 + 1} /dev/zero
exit 0;;
esac`,
    );
    const scene = open({ environment: { ...env, PATH: pathWith(env, bin) } });
    const project = scene.project;
    const refused = { code: errorCode.tooLarge, message: tooManyChangesMessage };
    expect(await failure(scene.worktrees.check(project, record(made)))).toEqual(refused);
    expect(
      await failure(
        scene.worktrees.remove(project, record(made), { fingerprint: "x", deleteUnpushed: true }),
      ),
    ).toEqual(refused);
    expect(existsSync(made.folder)).toBe(true);
    expect(branches()).toContain("ws/huge");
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

  test("a locked worktree is refused with not_allowed and its reason", async () => {
    const scene = open();
    const made = await create(scene, { hint: "locked" });
    git(env, repo, "worktree", "lock", "--reason", "on a USB drive", made.folder);
    const { fingerprint } = await checked(scene, made);
    expect(
      await failure(
        scene.worktrees.remove(scene.project, record(made), { fingerprint, deleteUnpushed: true }),
      ),
    ).toEqual({
      code: errorCode.notAllowed,
      message: "Git has this worktree locked, so it is not removed: on a USB drive",
    });
    expect(existsSync(made.folder)).toBe(true);
    expect(branches()).toContain("ws/locked");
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

  test("a worktree whose .git file is deleted or damaged: present is false, only Git's record of it goes, and its files stay", async () => {
    const scene = open();
    const beside = await create(scene, { hint: "beside" });
    rmSync(beside.folder, { recursive: true });
    const damage: Record<string, (link: string) => void> = {
      deleted: (link) => rmSync(link),
      garbage: (link) => writeFileSync(link, "\0garbage"),
      folder: (link) => {
        rmSync(link);
        mkdirSync(link);
      },
    };
    for (const [name, change] of Object.entries(damage)) {
      const made = await create(scene, { hint: name });
      write(made.folder, "work.txt", "work\n");
      change(join(made.folder, ".git"));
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
    }
  });

  test("Git's record that cannot be cleared fails the removal, and the branch stays", async () => {
    const scene = open();
    const made = await create(scene, { hint: "kept record" });
    rmSync(join(made.folder, ".git"));
    const { fingerprint } = await checked(scene, made);
    const records = join(repo, ".git", "worktrees");
    chmodSync(records, 0o555);
    try {
      expect(
        await failure(
          scene.worktrees.remove(scene.project, record(made), {
            fingerprint,
            deleteUnpushed: false,
          }),
        ),
      ).toEqual({
        code: errorCode.gitFailed,
        message: "Git's record of the worktree could not be removed.",
      });
    } finally {
      chmodSync(records, 0o755);
    }
    expect(branches()).toContain(made.branch);
  });

  test("a worktree made again by hand at the same path is not the record's: a removal leaves it, its files and its branch", async () => {
    const scene = open();
    const made = await create(scene, { hint: "again" });
    git(env, repo, "worktree", "remove", made.folder);
    git(env, repo, "worktree", "add", "-q", made.folder, made.branch);
    write(made.folder, "mine.txt", "mine\n");
    const check = await checked(scene, made);
    expect(check).toMatchObject({ present: false, untracked: { count: 0, paths: [] } });
    expect(
      await scene.worktrees.remove(scene.project, record(made), {
        fingerprint: check.fingerprint,
        deleteUnpushed: true,
      }),
    ).toEqual({ removed: true, branchDeleted: false, folderLeft: true });
    await scene.worktrees.rollBack(scene.project, { ...record(made), commit: made.commit });
    expect(readFileSync(join(made.folder, "mine.txt"), "utf8")).toBe("mine\n");
    expect(worktreeList()).toEqual([repo, made.folder]);
    expect(branches()).toEqual(["main", made.branch]);
  });

  test.each([
    { when: "after the last check", command: "log", dirty: false },
    { when: "after Git refused to remove it unforced", command: "worktree remove", dirty: true },
  ])(
    "a worktree replaced $when is left, with its files and its branch",
    async ({ command, dirty }) => {
      const made = await create(open(), { hint: "replaced" });
      if (dirty) write(made.folder, "own.txt", "own\n");
      const before = open();
      const { fingerprint } = await before.worktrees.check(before.project, record(made));
      const bin = join(root, "bin");
      writeGitWrapper(
        bin,
        env,
        "",
        `"$real" "$@"
code=$?
case " $* " in *" ${command} "*) if mkdir '${join(root, "replaced")}' 2>/dev/null; then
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
    },
  );

  test("a folder that appears once Git removed the worktree stays, and the result says so", async () => {
    const made = await create(open(), { hint: "appeared" });
    const bin = join(root, "bin");
    writeGitWrapper(
      bin,
      env,
      "",
      `"$real" "$@"
code=$?
case " $* " in *" worktree remove "*) mkdir '${made.folder}' && echo mine > '${made.folder}/mine.txt';; esac
exit $code`,
    );
    const scene = open({ environment: { ...env, PATH: pathWith(env, bin) } });
    const { fingerprint } = await checked(scene, made);
    expect(
      await scene.worktrees.remove(scene.project, record(made), {
        fingerprint,
        deleteUnpushed: false,
      }),
    ).toEqual({ removed: true, branchDeleted: true, folderLeft: true });
    expect(readFileSync(join(made.folder, "mine.txt"), "utf8")).toBe("mine\n");
    expect(worktreeList()).toEqual([repo]);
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

  test("a folder that is not a linked worktree of the repository is never removed", async () => {
    const scene = open();
    const made = await create(scene, { hint: "real" });
    const other = join(root, "not-a-worktree");
    write(other, "keep.txt", "keep\n");
    const fake = { ...record(made), folder: other };
    const check = await scene.worktrees.check(scene.project, fake);
    expect(check.present).toBe(false);
    expect(
      await scene.worktrees.remove(scene.project, fake, {
        fingerprint: check.fingerprint,
        deleteUnpushed: true,
      }),
    ).toEqual({ removed: true, branchDeleted: false, folderLeft: true });
    expect(readFileSync(join(other, "keep.txt"), "utf8")).toBe("keep\n");
    expect(branches()).toContain("ws/real");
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

  test("Git's own refusal of a submodule it finds is never forced past", async () => {
    const scene = open();
    const made = await create(scene, { hint: "embedded" });
    const embedded = join(made.folder, "embedded");
    initRepository(env, embedded);
    write(embedded, "e.txt", "e\n");
    commitAll(env, embedded, "embedded");
    const own = head(embedded);
    shell(env, made.folder, "git add embedded 2>/dev/null");
    commitAll(env, made.folder, "add an embedded repository");
    const check = await scene.worktrees.check(scene.project, record(made));
    expect(check.submodules).toBe(false);
    expect(
      await failure(
        scene.worktrees.remove(scene.project, record(made), {
          fingerprint: check.fingerprint,
          deleteUnpushed: true,
        }),
      ),
    ).toEqual({ code: errorCode.notAllowed, message: submodulesMessage });
    expect(head(embedded)).toBe(own);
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

  test("a branch made by hand before the worktree's own stays, and the creation fails with branch_exists", async () => {
    const scene = open();
    const undone = vi.fn();
    expect(
      await failure(
        scene.worktrees.create({
          id: randomUUID(),
          project: scene.project,
          base: { kind: "current" },
          hint: "by hand",
          planned: (plan) => void git(env, repo, "branch", plan.branch, plan.commit),
          undone,
        }),
      ),
    ).toEqual({
      code: errorCode.branchExists,
      message: "A branch is already named ws/by-hand.",
    });
    expect(undone).toHaveBeenCalledTimes(1);
    expect(branches()).toEqual(["main", "ws/by-hand"]);
    expect(worktreeList()).toEqual([repo]);
    expect(readdirSync(join(dataDir, "worktrees", "repo"))).toEqual([]);
  });

  test("a branch Git refuses to make fails the creation with Git's reason", async () => {
    const scene = open();
    git(env, repo, "branch", "taken");
    expect(await failure(create(scene, { branch: "taken/under" }))).toMatchObject({
      code: errorCode.gitFailed,
      message: expect.stringContaining("taken"),
    });
    expect(branches()).toEqual(["main", "taken"]);
    expect(worktreeList()).toEqual([repo]);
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

  test("a plan whose folder and branch were never made is rolled back with nothing to do", async () => {
    const scene = open();
    await scene.worktrees.rollBack(scene.project, {
      id: randomUUID(),
      folder: join(dataDir, "worktrees", "repo", "ws-never"),
      branch: "ws/never",
      repository: join(repo, ".git"),
      commit: head(repo),
    });
    expect(branches()).toEqual(["main"]);
  });

  test("a worktree whose .git file is damaged loses Git's record and its branch, and its files stay", async () => {
    const scene = open();
    const made = await create(scene, { hint: "damaged" });
    writeFileSync(join(made.folder, ".git"), "garbage\n");
    await scene.worktrees.rollBack(scene.project, planOf(made));
    expect(worktreeList()).toEqual([repo]);
    expect(branches()).toEqual(["main"]);
    expect(readFileSync(join(made.folder, "a.txt"), "utf8")).toBe("one\n");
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

  test("a branch checked out in another worktree is kept", async () => {
    const scene = open();
    const made = await create(scene, { hint: "shared" });
    const other = join(root, "other-worktree");
    git(env, made.folder, "checkout", "-q", "--detach");
    git(env, repo, "worktree", "add", "-q", other, made.branch);
    await scene.worktrees.rollBack(scene.project, planOf(made));
    expect(existsSync(made.folder)).toBe(false);
    expect(head(other)).toBe(made.commit);
    expect(branches()).toEqual(["main", made.branch]);
    expect(scene.logs).toContain(
      `Kept the branch of the worktree ${made.id}: it is checked out in another worktree`,
    );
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

  test("a folder that is not a worktree of the repository is left as it is", async () => {
    const scene = open();
    const decoy = join(dataDir, "worktrees", "repo", "ws-decoy");
    write(decoy, "keep.txt", "mine\n");
    await scene.worktrees.rollBack(scene.project, {
      id: randomUUID(),
      folder: decoy,
      branch: "ws/decoy",
      repository: join(repo, ".git"),
      commit: head(repo),
    });
    expect(readFileSync(join(decoy, "keep.txt"), "utf8")).toBe("mine\n");
  });

  test("a plan in another repository is refused, and its worktree left as it is", async () => {
    const other = join(root, "other");
    initRepository(env, other);
    write(other, "o.txt", "o\n");
    commitAll(env, other, "other");
    const scene = open();
    const made = await create(scene, { project: scene.add(other), hint: "elsewhere" });
    expect(await failure(scene.worktrees.rollBack(scene.project, planOf(made)))).toEqual({
      code: errorCode.notFound,
      message: "This worktree is not of this project's repository.",
    });
    expect(existsSync(made.folder)).toBe(true);
    expect(branches(other)).toEqual(["main", "ws/elsewhere"]);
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

  test("a roll-back whose branch cannot be deleted fails, and a later one deletes it", async () => {
    const made = await create(open(), { hint: "locked" });
    const bin = join(root, "bin");
    writeGitWrapper(
      bin,
      env,
      `case " $* " in *" update-ref "*)
echo "fatal: cannot lock ref" >&2
exit 128;;
esac`,
    );
    const scene = open({ environment: { ...env, PATH: pathWith(env, bin) } });
    expect(await failure(scene.worktrees.rollBack(scene.project, planOf(made)))).toEqual({
      code: errorCode.gitFailed,
      message: "The worktree's branch could not be deleted.",
    });
    expect(existsSync(made.folder)).toBe(false);
    expect(branches()).toEqual(["main", "ws/locked"]);
    const later = open();
    await later.worktrees.rollBack(later.project, planOf(made));
    expect(branches()).toEqual(["main"]);
  });

  test("a roll-back that cannot run Git fails, and leaves the worktree for a later one", async () => {
    const made = await create(open(), { hint: "later" });
    const empty = join(root, "empty-bin");
    mkdirSync(empty);
    const scene = open({ environment: { ...env, PATH: empty } });
    expect(await failure(scene.worktrees.rollBack(scene.project, planOf(made)))).toMatchObject({
      code: errorCode.gitUnavailable,
    });
    expect(existsSync(made.folder)).toBe(true);
    const later = open();
    await later.worktrees.rollBack(later.project, planOf(made));
    expect(existsSync(made.folder)).toBe(false);
    expect(branches()).toEqual(["main"]);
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

  test("the seventeenth waiting change gets git_busy at once", async () => {
    const time = watchedClock();
    const steps = steppedGit(["worktree add"]);
    const scene = open({ environment: steps.environment, clock: time.watched });
    const held = create(scene, { branch: "held" });
    await waitForStep(steps, "worktree add");
    const waiting = Array.from({ length: maxWaitingWorktreeChanges }, (_, index) =>
      create(scene, { branch: `waiting-${index}` }),
    );
    await vi.waitFor(() => expect(time.waiting()).toBe(16), { timeout: 60_000 });
    expect(await failure(create(scene, { branch: "one-more" }))).toEqual({
      code: errorCode.gitBusy,
      message: worktreeBusyMessage,
    });
    steps.open("worktree add");
    await Promise.all([held, ...waiting]);
    expect(branches()).not.toContain("one-more");
    expect(branches()).toHaveLength(18);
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

  test("worktree add stops at 300 seconds, and what it made is removed", async () => {
    for (const late of [false, true]) {
      const clock = new TestClock();
      const steps = steppedGit(["worktree add"]);
      const scene = open({ environment: steps.environment, clock });
      const creating = create(scene, { hint: `added ${late}` });
      await waitForStep(steps, "worktree add");
      if (late) {
        clock.advance(300_000);
        expect(await failure(creating)).toEqual({
          code: errorCode.timedOut,
          message: addTimedOutMessage,
        });
        expect(branches()).not.toContain("ws/added-true");
        expect(existsSync(join(dataDir, "worktrees", "repo", "ws-added-true"))).toBe(false);
      } else {
        clock.advance(299_999);
        steps.open("worktree add");
        expect((await creating).branch).toBe("ws/added-false");
      }
    }
  });
});

describe("removal beside writes", () => {
  function holdingCommitHook(): { started: string; gate: string } {
    const started = join(pids, `hook-${randomUUID()}`);
    const gate = join(root, `gate-${randomUUID()}`);
    mkdirSync(join(repo, ".git", "hooks"), { recursive: true });
    writeFileSync(
      join(repo, ".git", "hooks", "pre-commit"),
      `#!/bin/sh
if [ -e hold-here ]; then
echo $$ > '${started}'
while [ ! -e '${gate}' ] && kill -0 $PPID 2>/dev/null; do sleep 0.01; done
fi
`,
      { mode: 0o755 },
    );
    return { started, gate };
  }

  test("a removal while a commit runs in that worktree gets git_busy and removes nothing", async () => {
    const scene = open();
    const made = await create(scene, { hint: "writing" });
    const { fingerprint } = await scene.worktrees.check(scene.project, record(made));
    const held = holdingCommitHook();
    write(made.folder, "hold-here", "x\n");
    git(env, made.folder, "add", "hold-here");
    const committing = scene.writer.commit({
      target: { project: scene.add(made.folder) },
      message: "Held",
    });
    await vi.waitFor(() => expect(existsSync(held.started)).toBe(true), { timeout: 60_000 });
    expect(
      await failure(
        scene.worktrees.remove(scene.project, record(made), { fingerprint, deleteUnpushed: true }),
      ),
    ).toEqual({ code: errorCode.gitBusy, message: writeBusyMessage });
    writeFileSync(held.gate, "");
    await committing;
    expect(existsSync(made.folder)).toBe(true);
    expect(branches()).toContain("ws/writing");
  });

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
          "Git could not sign in to origin. Set up a credential helper or an SSH key that works without a prompt on this machine, then try again.",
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

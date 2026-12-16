import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorCode, methods, type ParsedParams } from "@whaleshark/protocol";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { GitReader } from "./git.ts";
import { gitRunner } from "./git-run.ts";
import { GitTargets } from "./git-target.ts";
import { authenticationPhrases, GitWriter, GitWriteSlots, writeBusyMessage } from "./git-write.ts";
import {
  commitAll,
  git,
  initRepository,
  pathWith,
  testGitEnvironment,
  write,
  writeGitWrapper,
  type GitEnvironment,
} from "./git-test-support.ts";
import { MethodError } from "./method-error.ts";
import { memoryDatabase } from "./test-connection.ts";
import { TestClock } from "./test-sessions.ts";
import { systemSessionClock, type SessionClock } from "./timeline.ts";

vi.setConfig({ testTimeout: 120_000 });

let root: string;
let env: GitEnvironment;
let repo: string;
let pids: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "ws-")));
  env = testGitEnvironment(root);
  repo = join(root, "repo");
  pids = join(root, "pids");
  mkdirSync(pids);
  initRepository(env, repo);
});

afterEach(() => {
  for (const name of readdirSync(pids)) {
    const pid = Number(readFileSync(join(pids, name), "utf8"));
    if (!Number.isInteger(pid) || pid <= 1) continue;
    for (const target of [-pid, pid]) {
      try {
        process.kill(target, "SIGKILL");
      } catch {
        continue;
      }
    }
  }
  rmSync(root, { recursive: true, force: true });
});

type Target = { project: string } | { session: string };
type WriteMethod =
  | "git.stage"
  | "git.unstage"
  | "git.commit"
  | "git.fetch"
  | "git.pull"
  | "git.push";

interface SceneOptions {
  environment?: GitEnvironment;
  clock?: SessionClock;
}

function open(folder = repo, options: SceneOptions = {}) {
  const db = memoryDatabase();
  const paths = new Map<string, string>();
  const logs: string[] = [];
  const clock = options.clock ?? systemSessionClock;
  const runGit = gitRunner({
    environment: () => Promise.resolve(options.environment ?? env),
    clock,
  });
  const targets = new GitTargets({
    db,
    projects: {
      get: (id) => {
        const found = paths.get(id);
        return found === undefined ? undefined : { path: found };
      },
    },
  });
  const writer = new GitWriter({
    runGit,
    clock,
    targets,
    slots: new GitWriteSlots(),
    log: (line) => logs.push(line),
  });
  const reader = new GitReader({ runGit, clock, targets, log: () => {} });
  const projectFor = (path: string): Target => {
    const id = randomUUID();
    db.prepare("INSERT INTO projects (id, name, path) VALUES (?, 'Project', ?)").run(id, path);
    paths.set(id, path);
    return { project: id };
  };
  const target = projectFor(folder);
  const sessionIn = (project: Target): Target => {
    const session = randomUUID();
    db.prepare(
      "INSERT INTO sessions (id, project_id, agent, title, state, created, last_activity, seq) VALUES (?, ?, 'fake', 'Session', 'idle', 0, 0, 0)",
    ).run(session, "project" in project ? project.project : "");
    return { session };
  };
  const handlers = {
    "git.stage": (params: ParsedParams<"git.stage">) => writer.stage(params),
    "git.unstage": (params: ParsedParams<"git.unstage">) => writer.unstage(params),
    "git.commit": (params: ParsedParams<"git.commit">) => writer.commit(params),
    "git.fetch": (params: ParsedParams<"git.fetch">) => writer.fetch(params),
    "git.pull": (params: ParsedParams<"git.pull">) => writer.pull(params),
    "git.push": (params: ParsedParams<"git.push">) => writer.push(params),
  };
  const call = async <M extends WriteMethod>(
    method: M,
    fields: Record<string, unknown> = {},
    on: Target = target,
  ) => {
    const params = methods[method].params.parse({ target: on, ...fields }) as ParsedParams<M>;
    const handler = handlers[method] as (params: ParsedParams<M>) => Promise<unknown>;
    return methods[method].result.parse(await handler(params)) as ReturnType<
      (typeof methods)[M]["result"]["parse"]
    >;
  };
  return {
    logs,
    target,
    projectFor,
    sessionIn,
    status: (on: Target = target) => reader.status({ target: on }),
    stage: (fields: Record<string, unknown>, on?: Target) => call("git.stage", fields, on),
    unstage: (fields: Record<string, unknown>, on?: Target) => call("git.unstage", fields, on),
    commit: (message: string, on?: Target) => call("git.commit", { message }, on),
    fetch: (on?: Target) => call("git.fetch", {}, on),
    pull: (on?: Target) => call("git.pull", {}, on),
    push: (on?: Target) => call("git.push", {}, on),
    call,
  };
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

function porcelain(dir: string): string {
  return git(env, dir, "--no-optional-locks", "status", "--porcelain=v1", "--untracked-files=all");
}

function head(dir: string): string {
  return git(env, dir, "rev-parse", "HEAD").trim();
}

function snapshot(dir: string, remote?: string) {
  const index = join(git(env, dir, "rev-parse", "--absolute-git-dir").trim(), "index");
  return {
    head: git(env, dir, "for-each-ref", "--format=%(refname) %(objectname)"),
    index: existsSync(index) ? createHash("sha256").update(readFileSync(index)).digest("hex") : "",
    status: porcelain(dir),
    remote: remote === undefined ? "" : git(env, remote, "for-each-ref"),
  };
}

function hook(dir: string, name: string, body: string): void {
  const common = git(env, dir, "rev-parse", "--path-format=absolute", "--git-common-dir").trim();
  program(join(common, "hooks", name), body);
}

function program(path: string, body: string): string {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

function holdingHook(name: string): { started: string; gate: string; body: string } {
  const started = join(pids, `${name}-${randomUUID()}`);
  const gate = join(root, `gate-${randomUUID()}`);
  return {
    started,
    gate,
    body: `echo $$ > '${started}'
while [ ! -e '${gate}' ] && kill -0 $PPID 2>/dev/null; do sleep 0.01; done`,
  };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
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

function commitInOtherClone(remote: string, file = "b.txt"): string {
  const other = join(root, `other-${randomUUID()}`);
  git(env, root, "clone", "-q", remote, other);
  write(other, file, "from the other clone\n");
  commitAll(env, other, "other");
  git(env, other, "push", "-q", "origin", "HEAD");
  return other;
}

function conflict(dir: string): void {
  write(dir, "x.txt", "base\n");
  commitAll(env, dir, "base");
  git(env, dir, "checkout", "-q", "-b", "other");
  write(dir, "x.txt", "theirs\n");
  commitAll(env, dir, "other");
  git(env, dir, "checkout", "-q", "main");
  write(dir, "x.txt", "ours\n");
  commitAll(env, dir, "main");
  try {
    git(env, dir, "merge", "-q", "other");
  } catch {
    return;
  }
  throw new Error("The merge did not conflict");
}

const MiB = 1024 * 1024;

describe("git.stage", () => {
  test("stages three files with a space, a newline and a leading dash in their names", async () => {
    const names = ["with space.txt", "new\nline.txt", "-dash.txt"];
    for (const name of names) write(repo, name, "x\n");
    const scene = open();
    const { status } = await scene.stage({ paths: names });
    expect(
      status?.repository?.entries.map((entry) => [
        entry.path,
        entry.kind === "changed" && entry.staged,
      ]),
    ).toEqual([
      ["-dash.txt", "added"],
      ["new\nline.txt", "added"],
      ["with space.txt", "added"],
    ]);
    expect(status?.repository?.counts.untracked).toBe(0);
  });

  test("stages a file through the repository's own filter, as the person's Git would", async () => {
    write(repo, ".gitattributes", "*.up filter=upper\n");
    commitAll(env, repo);
    writeFileSync(
      join(repo, ".git", "config"),
      `${readFileSync(join(repo, ".git", "config"), "utf8")}[filter "upper"]\n\tclean = tr a-z A-Z\n`,
    );
    write(repo, "a.up", "shout\n");
    await open().stage({ paths: ["a.up"] });
    expect(git(env, repo, "show", ":a.up")).toBe("SHOUT\n");
  });

  test("stages a deleted file's deletion and leaves other changes alone", async () => {
    write(repo, "gone.txt", "x\n");
    write(repo, "kept.txt", "x\n");
    commitAll(env, repo);
    rmSync(join(repo, "gone.txt"));
    write(repo, "kept.txt", "y\n");
    const { status } = await open().stage({ paths: ["gone.txt"] });
    expect(porcelain(repo)).toBe("D  gone.txt\n M kept.txt\n");
    expect(status?.repository?.counts).toEqual({
      conflicted: 0,
      staged: 1,
      unstaged: 1,
      untracked: 0,
    });
  });

  test("stages 1,000 paths of 4,000 characters each, sent on Git's input", async () => {
    const deep = Array.from({ length: 15 }, (_, index) => `${index}`.padEnd(250, "d")).join("/");
    mkdirSync(join(repo, deep), { recursive: true });
    const paths = Array.from(
      { length: 1000 },
      (_, index) =>
        `${deep}/${String(index)
          .padStart(4, "0")
          .padEnd(4000 - deep.length - 1, "f")}`,
    );
    for (const path of paths) writeFileSync(join(repo, path), "");
    expect(paths.every((path) => path.length === 4000)).toBe(true);
    const { status } = await open().stage({ paths });
    expect(status?.repository?.counts).toEqual({
      conflicted: 0,
      staged: 1000,
      unstaged: 0,
      untracked: 0,
    });
  });

  test("all, from a session in a subfolder, stages every change in the repository", async () => {
    write(repo, "top.txt", "x\n");
    write(repo, "sub/inner.txt", "x\n");
    commitAll(env, repo);
    write(repo, "top.txt", "y\n");
    write(repo, "sub/inner.txt", "y\n");
    write(repo, "new.txt", "new\n");
    write(repo, ".gitignore", "ignored.txt\n");
    write(repo, "ignored.txt", "secret\n");
    const scene = open(join(repo, "sub"));
    const session = scene.sessionIn(scene.target);
    const { status } = await scene.stage({ all: true }, session);
    expect(status?.folder).toBe(join(repo, "sub"));
    expect(porcelain(repo)).toBe("A  .gitignore\nA  new.txt\nM  sub/inner.txt\nM  top.txt\n");
  });

  test("a path that names a folder holding a change is not found, and nothing is staged", async () => {
    write(repo, "dir/a.txt", "x\n");
    write(repo, "dir/inner/b.txt", "x\n");
    write(repo, "dirt.txt", "x\n");
    const scene = open();
    for (const paths of [["dir"], ["dirt.txt", "dir/inner"]]) {
      expect(await failure(scene.stage({ paths }))).toEqual({
        code: errorCode.notFound,
        message: "A path names a folder. Name each file in it instead.",
      });
    }
    expect(porcelain(repo)).toBe("?? dir/a.txt\n?? dir/inner/b.txt\n?? dirt.txt\n");
    await scene.stage({ paths: ["dirt.txt", "dir/inner/b.txt"] });
    expect(porcelain(repo)).toBe("A  dir/inner/b.txt\nA  dirt.txt\n?? dir/a.txt\n");
  });

  test("a path Git does not know fails with Git's reason, naming no path, and nothing is staged", async () => {
    write(repo, "a.txt", "x\n");
    const failed = await failure(open().stage({ paths: ["a.txt", "secret-name.txt"] }));
    expect(failed).toEqual({
      code: errorCode.gitFailed,
      message: "fatal: pathspec 'the file' did not match any files",
    });
    expect(porcelain(repo)).toBe("?? a.txt\n");
  });

  test("an ignored path fails, and all never stages an ignored file", async () => {
    write(repo, ".gitignore", "ignored.txt\n");
    write(repo, "ignored.txt", "x\n");
    const scene = open();
    expect((await failure(scene.stage({ paths: ["ignored.txt"] }))).code).toBe(errorCode.gitFailed);
    expect(porcelain(repo)).toBe("?? .gitignore\n");
    await scene.stage({ all: true });
    expect(git(env, repo, "ls-files")).toBe(".gitignore\n");
  });

  test("a conflicted file is staged during a merge, and is no longer conflicted", async () => {
    conflict(repo);
    write(repo, "x.txt", "resolved\n");
    const { status } = await open().stage({ paths: ["x.txt"] });
    expect(status?.repository?.operation).toBe("merge");
    expect(status?.repository?.counts.conflicted).toBe(0);
    expect(status?.repository?.entries).toEqual([
      { kind: "changed", path: "x.txt", staged: "modified", unstaged: null, submodule: false },
    ]);
  });

  test("paths are refused when the status passes 32 MiB, as they cannot all be checked", async () => {
    const deep = Array.from({ length: 15 }, () => "d".repeat(250)).join("/");
    mkdirSync(join(repo, deep), { recursive: true });
    for (let index = 0; index < 9000; index++) {
      writeFileSync(join(repo, deep, `${"f".repeat(240)}${String(index).padStart(5, "0")}`), "");
    }
    write(repo, "a.txt", "x\n");
    const failed = await failure(open().stage({ paths: ["a.txt"] }));
    expect(failed).toEqual({
      code: errorCode.tooLarge,
      message:
        "The repository has too many changes to check these paths. Stage or unstage them all at once, or use a terminal.",
    });
    expect(git(env, repo, "diff", "--cached", "--name-only")).toBe("");
    expect(9000 * (2 + deep.length + 1 + 245 + 1)).toBeGreaterThan(32 * MiB);
  });
});

describe("git.unstage", () => {
  test("a staged rename is unstaged by both its paths, and the folder keeps the new file", async () => {
    write(repo, "old.txt", "content\n");
    commitAll(env, repo);
    git(env, repo, "mv", "old.txt", "new.txt");
    const { status } = await open().unstage({ paths: ["old.txt", "new.txt"] });
    expect(porcelain(repo)).toBe(" D old.txt\n?? new.txt\n");
    expect(status?.repository?.counts.staged).toBe(0);
    expect(readFileSync(join(repo, "new.txt"), "utf8")).toBe("content\n");
  });

  test("a path goes back to what the HEAD holds, and the working file is left alone", async () => {
    write(repo, "a.txt", "one\n");
    write(repo, "b.txt", "one\n");
    commitAll(env, repo);
    write(repo, "a.txt", "two\n");
    write(repo, "b.txt", "two\n");
    git(env, repo, "add", "a.txt", "b.txt");
    await open().unstage({ paths: ["a.txt"] });
    expect(porcelain(repo)).toBe(" M a.txt\nM  b.txt\n");
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("two\n");
  });

  test("in a repository with no commit, the file leaves the index and stays in the folder", async () => {
    write(repo, "a.txt", "x\n");
    write(repo, "b.txt", "x\n");
    git(env, repo, "add", "a.txt", "b.txt");
    await open().unstage({ paths: ["a.txt"] });
    expect(porcelain(repo)).toBe("A  b.txt\n?? a.txt\n");
    expect(existsSync(join(repo, "a.txt"))).toBe(true);
    await open().unstage({ all: true });
    expect(porcelain(repo)).toBe("?? a.txt\n?? b.txt\n");
  });

  test("all unstages every staged path, and a merge in progress stays in progress", async () => {
    conflict(repo);
    write(repo, "x.txt", "resolved\n");
    write(repo, "y.txt", "new\n");
    git(env, repo, "add", "x.txt", "y.txt");
    const { status } = await open().unstage({ all: true });
    expect(status?.repository?.operation).toBe("merge");
    expect(status?.repository?.counts.staged).toBe(0);
    expect(existsSync(join(repo, ".git", "MERGE_HEAD"))).toBe(true);
  });

  test("a path that names a folder holding a staged file is not found, and nothing is unstaged", async () => {
    write(repo, "dir/a.txt", "x\n");
    write(repo, "moved/b.txt", "x\n");
    commitAll(env, repo);
    git(env, repo, "mv", "moved/b.txt", "b.txt");
    write(repo, "dir/c.txt", "x\n");
    git(env, repo, "add", "dir/c.txt");
    for (const paths of [["dir"], ["moved"]]) {
      expect(await failure(open().unstage({ paths }))).toEqual({
        code: errorCode.notFound,
        message: "A path names a folder. Name each file in it instead.",
      });
    }
    expect(porcelain(repo)).toBe("R  moved/b.txt -> b.txt\nA  dir/c.txt\n");
  });
});

describe("git.commit", () => {
  test("commits what is staged with the message as it is, and gives the id and the status", async () => {
    write(repo, "a.txt", "x\n");
    write(repo, "b.txt", "x\n");
    git(env, repo, "add", "a.txt");
    const message = "# Not a comment\n\nThe body,  with spaces.\n#also kept";
    const result = await open().commit(`  ${message}\n\n`);
    expect(result.commit).toBe(head(repo));
    expect(git(env, repo, "log", "-1", "--format=%B")).toBe(`${message}\n\n`);
    expect(git(env, repo, "show", "--name-only", "--format=", "HEAD")).toBe("a.txt\n");
    expect(result.status?.repository?.head).toBe(result.commit);
    expect(result.status?.repository?.counts).toEqual({
      conflicted: 0,
      staged: 0,
      unstaged: 0,
      untracked: 1,
    });
  });

  test("a hook that reads its input gets none, and the message is not taken from it", async () => {
    write(repo, "a.txt", "x\n");
    git(env, repo, "add", "a.txt");
    const input = join(root, "hook-input");
    hook(repo, "pre-commit", `cat > '${input}'`);
    hook(repo, "commit-msg", `cat >> '${input}'`);
    await open().commit("The message");
    expect(readFileSync(input, "utf8")).toBe("");
    expect(git(env, repo, "log", "-1", "--format=%B")).toBe("The message\n\n");
  });

  test.each(["pre-commit", "prepare-commit-msg", "commit-msg"])(
    "a failing %s hook gives hook_failed with its reason, and the files stay staged",
    async (name) => {
      write(repo, "base.txt", "x\n");
      commitAll(env, repo);
      write(repo, "a.txt", "x\n");
      git(env, repo, "add", "a.txt");
      hook(repo, name, `echo "checking ${repo}"\necho "lint found 2 errors"\nexit 1`);
      const before = head(repo);
      expect(await failure(open().commit("Message"))).toEqual({
        code: errorCode.hookFailed,
        message: "A Git hook stopped the commit: lint found 2 errors",
      });
      expect(head(repo)).toBe(before);
      expect(porcelain(repo)).toBe("A  a.txt\n");
    },
  );

  test("a failing hook in the folder core.hooksPath names gives hook_failed", async () => {
    write(repo, "a.txt", "x\n");
    git(env, repo, "add", "a.txt");
    const hooks = join(root, "hooks");
    program(join(hooks, "commit-msg"), `echo "message too short" >&2\nexit 1`);
    git(env, repo, "config", "core.hooksPath", hooks);
    expect(await failure(open().commit("Message"))).toEqual({
      code: errorCode.hookFailed,
      message: "A Git hook stopped the commit: message too short",
    });
  });

  test.each<[string, string, { code: string; message: string }, string]>([
    [
      "nothing_to_commit when the files were unstaged before Git's commit ran",
      '"$real" reset -q',
      { code: errorCode.nothingToCommit, message: "Nothing is staged. Stage files first." },
      "?? a.txt\n",
    ],
    [
      "git_failed with Git's reason when the files are still staged",
      'echo "error: the index is unreadable." >&2; exit 1',
      { code: errorCode.gitFailed, message: "error: the index is unreadable." },
      "A  a.txt\n",
    ],
  ])(
    "a commit Git ends with 1 while no commit hook runs gives %s",
    async (_, before, expected, after) => {
      write(repo, "a.txt", "x\n");
      git(env, repo, "add", "a.txt");
      hook(repo, "pre-commit", "exit 1");
      git(env, repo, "config", "core.hooksPath", join(root, "no-hooks"));
      const bin = join(root, "bin");
      writeGitWrapper(bin, env, `case " $* " in *" commit "*) ${before};; esac`);
      const scene = open(repo, { environment: { ...env, PATH: pathWith(env, bin) } });
      expect(await failure(scene.commit("Message"))).toEqual(expected);
      expect(porcelain(repo)).toBe(after);
    },
  );

  test("a hook that never ends is stopped at 5 minutes by the clock, with its processes", async () => {
    write(repo, "a.txt", "x\n");
    git(env, repo, "add", "a.txt");
    const child = join(pids, "child");
    const started = join(pids, "hook");
    hook(repo, "pre-commit", `sleep 600 & echo $! > '${child}'\necho $$ > '${started}'\nwait`);
    const clock = new TestClock();
    const result = open(repo, { clock }).commit("Message");
    await vi.waitFor(
      () => {
        for (const path of [started, child])
          expect(readFileSync(path, "utf8").endsWith("\n")).toBe(true);
      },
      { timeout: 30_000 },
    );
    const hookPids = [started, child].map((path) => Number(readFileSync(path, "utf8")));
    clock.advance(300_000 - 1);
    expect(hookPids.every(alive)).toBe(true);
    clock.advance(1);
    expect(await failure(result)).toEqual({
      code: errorCode.timedOut,
      message:
        "The commit did not finish within 5 minutes and was stopped. It may or may not have been made: the status shows where the branch is.",
    });
    await vi.waitFor(() => expect(hookPids.some(alive)).toBe(false), { timeout: 30_000 });
  });

  test("a signing program that fails as a locked key does gives signing_failed, and no commit", async () => {
    write(repo, "base.txt", "x\n");
    commitAll(env, repo);
    const gpg = program(
      join(root, "bin", "fake-gpg"),
      `cat > /dev/null\necho "gpg: signing failed: No pinentry" >&2\nexit 2`,
    );
    git(env, repo, "config", "commit.gpgSign", "true");
    git(env, repo, "config", "gpg.program", gpg);
    write(repo, "a.txt", "x\n");
    git(env, repo, "add", "a.txt");
    const before = head(repo);
    expect(await failure(open().commit("Message"))).toEqual({
      code: errorCode.signingFailed,
      message:
        "Git could not sign the commit. Unlock the signing key on this connection, or sign from a terminal, then try again.",
    });
    expect(head(repo)).toBe(before);
  });

  test("a commit with no identity fails with Git's reason", async () => {
    const bare = testGitEnvironment(join(root, "anonymous"), "");
    writeFileSync(join(bare.HOME ?? "", ".gitconfig"), "[user]\n\tuseConfigOnly = true\n");
    write(repo, "a.txt", "x\n");
    git(env, repo, "add", "a.txt");
    const failed = await failure(open(repo, { environment: bare }).commit("Message"));
    expect(failed.code).toBe(errorCode.gitFailed);
    expect(failed.message).toMatch(
      /^fatal: no (name|email) was given and auto-detection is disabled$/,
    );
  });
});

describe("the preconditions", () => {
  test("a folder that is not in a repository is refused by every write", async () => {
    const plain = join(root, "plain");
    mkdirSync(plain);
    const scene = open(plain);
    for (const [method, fields] of [
      ["git.stage", { all: true }],
      ["git.unstage", { paths: ["a"] }],
      ["git.commit", { message: "m" }],
      ["git.fetch", {}],
      ["git.pull", {}],
      ["git.push", {}],
    ] as const) {
      expect(await failure(scene.call(method, fields)), method).toEqual({
        code: errorCode.notARepository,
        message: "This folder is not in a Git repository.",
      });
    }
  });

  test("a merge in progress refuses a commit, a pull and a push, and changes nothing", async () => {
    const { remote, work } = remoteWithClone();
    conflict(work);
    write(work, "x.txt", "resolved\n");
    git(env, work, "add", "x.txt");
    const scene = open(work);
    const before = snapshot(work, remote);
    for (const method of ["git.commit", "git.pull", "git.push"] as const) {
      expect(
        await failure(scene.call(method, method === "git.commit" ? { message: "m" } : {})),
        method,
      ).toEqual({
        code: errorCode.operationInProgress,
        message:
          "A merge is in progress, so this is not done here. Finish or abort it in a terminal, or ask the agent to.",
      });
    }
    expect(snapshot(work, remote)).toEqual(before);
  });

  test("a rebase in progress is named in the message", async () => {
    conflict(repo);
    git(env, repo, "merge", "--abort");
    try {
      git(env, repo, "rebase", "other");
    } catch {
      expect((await failure(open().commit("m"))).message).toBe(
        "A rebase is in progress, so this is not done here. Finish or abort it in a terminal, or ask the agent to.",
      );
      return;
    }
    throw new Error("The rebase did not stop");
  });

  test("a detached HEAD refuses a pull and a push, and changes nothing", async () => {
    const { remote, work } = remoteWithClone();
    git(env, work, "checkout", "-q", "--detach");
    const scene = open(work);
    const before = snapshot(work, remote);
    for (const method of ["git.pull", "git.push"] as const) {
      expect(await failure(scene.call(method)), method).toEqual({
        code: errorCode.noBranch,
        message: "HEAD is not on a branch, so there is nothing to pull or push.",
      });
    }
    expect(snapshot(work, remote)).toEqual(before);
  });

  test("a commit with nothing staged is refused, and Git's commit never runs", async () => {
    write(repo, "a.txt", "x\n");
    commitAll(env, repo);
    write(repo, "a.txt", "y\n");
    const ran = join(root, "hook-ran");
    hook(repo, "pre-commit", `: > '${ran}'`);
    const before = snapshot(repo);
    expect(await failure(open().commit("Message"))).toEqual({
      code: errorCode.nothingToCommit,
      message: "Nothing is staged. Stage files first.",
    });
    expect(snapshot(repo)).toEqual(before);
    expect(existsSync(ran)).toBe(false);
  });

  test("conflicted files with no operation refuse a commit", async () => {
    conflict(repo);
    write(repo, "y.txt", "new\n");
    git(env, repo, "add", "y.txt");
    rmSync(join(repo, ".git", "MERGE_HEAD"));
    const before = snapshot(repo);
    expect(await failure(open().commit("Message"))).toEqual({
      code: errorCode.operationInProgress,
      message: "Some files are in conflict. Resolve and stage them first.",
    });
    expect(snapshot(repo)).toEqual(before);
  });

  test("a branch with no upstream refuses a pull", async () => {
    const { remote, work } = remoteWithClone();
    git(env, work, "checkout", "-q", "-b", "local");
    const before = snapshot(work, remote);
    expect(await failure(open(work).pull())).toEqual({
      code: errorCode.noUpstream,
      message: "This branch has no upstream, so there is nothing to pull. Push it first.",
    });
    expect(snapshot(work, remote)).toEqual(before);
  });

  test("a repository with no remote refuses a fetch and a push", async () => {
    write(repo, "a.txt", "x\n");
    commitAll(env, repo);
    const scene = open();
    const before = snapshot(repo);
    for (const method of ["git.fetch", "git.push"] as const) {
      expect(await failure(scene.call(method)), method).toEqual({
        code: errorCode.noRemote,
        message: "This repository has no remote.",
      });
    }
    expect(snapshot(repo)).toEqual(before);
  });

  test("several remotes with none chosen refuse a fetch and a push", async () => {
    const { remote, work } = remoteWithClone();
    git(env, work, "remote", "rename", "origin", "first");
    git(env, work, "remote", "add", "second", remote);
    git(env, work, "checkout", "-q", "-b", "local");
    const scene = open(work);
    for (const method of ["git.fetch", "git.push"] as const) {
      expect(await failure(scene.call(method)), method).toEqual({
        code: errorCode.noRemote,
        message:
          "This repository has several remotes and none is chosen for this branch. Set the branch's upstream in a terminal.",
      });
    }
  });
});

describe("one write at a time", () => {
  test("a held write refuses a second in the same repository, while another worktree's write and a status run", async () => {
    const { remote, work } = remoteWithClone();
    const worktree = join(root, "worktree");
    git(env, work, "worktree", "add", "-q", "-b", "side", worktree);
    git(env, worktree, "push", "-q", "-u", "origin", "side");
    commitInOtherClone(remote);
    write(work, "a.txt", "two\n");
    git(env, work, "add", "a.txt");
    const held = holdingHook("pre-commit");
    hook(work, "pre-commit", held.body);
    const scene = open(work);
    const session = scene.sessionIn(scene.target);
    const other = scene.projectFor(worktree);
    const commit = scene.commit("Held");
    await vi.waitFor(() => expect(existsSync(held.started)).toBe(true), { timeout: 30_000 });
    try {
      for (const second of [
        () => scene.stage({ all: true }),
        () => scene.fetch(session),
        () => scene.commit("Second", session),
      ]) {
        expect(await failure(second())).toEqual({
          code: errorCode.gitBusy,
          message: writeBusyMessage,
        });
      }
      const fetched = await scene.fetch(other);
      expect(fetched.status?.repository?.branch).toBe("side");
      expect((await scene.status()).repository?.counts.staged).toBe(1);
    } finally {
      writeFileSync(held.gate, "");
    }
    expect((await commit).status?.repository?.counts.staged).toBe(0);
    await scene.stage({ all: true });
    expect(scene.logs.filter((line) => line.includes("git_busy"))).toHaveLength(3);
  });
});

describe("git.fetch", () => {
  test("fetches new commits from the branch's remote, and the status shows them", async () => {
    const { remote, work } = remoteWithClone();
    commitInOtherClone(remote);
    const { status } = await open(work).fetch();
    expect(status?.repository?.upstream).toEqual({
      name: "origin/main",
      gone: false,
      ahead: 0,
      behind: 1,
    });
    expect(existsSync(join(work, ".git", "FETCH_HEAD"))).toBe(false);
  });

  test("the branch's remote comes before origin, and origin before another single remote", async () => {
    const { remote, work } = remoteWithClone();
    const mirror = join(root, "mirror.git");
    git(env, root, "clone", "-q", "--bare", remote, mirror);
    git(env, work, "remote", "add", "mirror", mirror);
    git(env, work, "config", "branch.main.remote", "mirror");
    commitInOtherClone(mirror);
    const scene = open(work);
    await scene.fetch();
    expect(git(env, work, "for-each-ref", "--format=%(refname)", "refs/remotes/mirror/main")).toBe(
      "refs/remotes/mirror/main\n",
    );
    git(env, work, "config", "--unset", "branch.main.remote");
    git(env, work, "remote", "remove", "origin");
    git(env, work, "update-ref", "-d", "refs/remotes/mirror/main");
    await scene.fetch();
    expect(git(env, work, "for-each-ref", "--format=%(refname)", "refs/remotes/mirror/main")).toBe(
      "refs/remotes/mirror/main\n",
    );
  });
});

describe("git.pull", () => {
  test("fast-forwards a branch that is behind, and says it moved", async () => {
    const { remote, work } = remoteWithClone();
    commitInOtherClone(remote);
    const result = await open(work).pull();
    expect(result.updated).toBe(true);
    expect(readFileSync(join(work, "b.txt"), "utf8")).toBe("from the other clone\n");
    expect(result.status?.repository?.upstream).toEqual({
      name: "origin/main",
      gone: false,
      ahead: 0,
      behind: 0,
    });
  });

  test("a branch that is up to date does not move", async () => {
    const { work } = remoteWithClone();
    const result = await open(work).pull();
    expect(result.updated).toBe(false);
  });

  test.each<[string, string]>([
    ["core.editor", "false"],
    ["pull.rebase", "true"],
    ["pull.rebase", "merges"],
    ["pull.rebase", "interactive"],
    ["branch.main.rebase", "true"],
    ["pull.ff", "false"],
    ["pull.ff", "true"],
    ["merge.ff", "false"],
    ["rebase.autoStash", "true"],
    ["merge.autoStash", "true"],
  ])("a diverged branch gives diverged and stays where it was, with %s %s", async (key, value) => {
    const { remote, work } = remoteWithClone();
    commitInOtherClone(remote);
    write(work, "mine.txt", "mine\n");
    commitAll(env, work, "mine");
    write(work, "dirty.txt", "dirty\n");
    git(env, work, "config", key, value);
    const before = head(work);
    const status = porcelain(work);
    expect(await failure(open(work).pull())).toEqual({
      code: errorCode.diverged,
      message:
        "main and origin/main have each gained commits, so the pull cannot fast-forward. Merge or rebase in a terminal, or ask the agent to.",
    });
    expect(head(work)).toBe(before);
    expect(porcelain(work)).toBe(status);
    expect(
      readdirSync(join(work, ".git")).filter((name) => /MERGE|REBASE|rebase-/.test(name)),
    ).toEqual([]);
    expect(git(env, work, "stash", "list")).toBe("");
  });

  test("a branch that tracks a local branch keeps the full stops in Git's reason", async () => {
    write(repo, "a.txt", "x\n");
    commitAll(env, repo);
    git(env, repo, "branch", "v1.2");
    git(env, repo, "branch", "-q", "--track", "feature", "v1.2");
    git(env, repo, "checkout", "-q", "feature");
    git(env, repo, "branch", "-q", "-D", "v1.2");
    expect(await failure(open().pull())).toEqual({
      code: errorCode.gitFailed,
      message: "from the remote, but no such ref was fetched.",
    });
  });

  test("a change the fast-forward would overwrite fails with Git's reason, and nothing changes", async () => {
    const { remote, work } = remoteWithClone();
    commitInOtherClone(remote, "a.txt");
    write(work, "a.txt", "local change\n");
    git(env, work, "config", "merge.autoStash", "true");
    const before = head(work);
    const failed = await failure(open(work).pull());
    expect(failed.code).toBe(errorCode.gitFailed);
    expect(failed.message).not.toContain(root);
    expect(head(work)).toBe(before);
    expect(readFileSync(join(work, "a.txt"), "utf8")).toBe("local change\n");
    expect(git(env, work, "stash", "list")).toBe("");
  });
});

describe("git.push", () => {
  test("pushes a new branch to the same name, and sets its upstream", async () => {
    const { remote, work } = remoteWithClone();
    git(env, work, "checkout", "-q", "-b", "feature");
    write(work, "f.txt", "x\n");
    commitAll(env, work, "feature");
    const result = await open(work).push();
    expect(result.remote).toBe("origin");
    expect(result.branch).toBe("feature");
    expect(git(env, remote, "rev-parse", "refs/heads/feature").trim()).toBe(head(work));
    expect(result.status?.repository?.upstream).toEqual({
      name: "origin/feature",
      gone: false,
      ahead: 0,
      behind: 0,
    });
  });

  test("pushes a branch whose upstream has another name to its own name, never to the upstream", async () => {
    const { remote, work } = remoteWithClone();
    const main = git(env, remote, "rev-parse", "refs/heads/main");
    git(env, work, "checkout", "-q", "-b", "topic", "--track", "origin/main");
    write(work, "t.txt", "x\n");
    commitAll(env, work, "topic");
    const result = await open(work).push();
    expect(result.branch).toBe("topic");
    expect(git(env, remote, "rev-parse", "refs/heads/main")).toBe(main);
    expect(git(env, remote, "rev-parse", "refs/heads/topic").trim()).toBe(head(work));
  });

  test("a push remote and remote.pushDefault come before the branch's remote", async () => {
    const { remote, work } = remoteWithClone();
    const fork = join(root, "fork.git");
    git(env, root, "clone", "-q", "--bare", remote, fork);
    git(env, work, "remote", "add", "fork", fork);
    write(work, "n.txt", "x\n");
    commitAll(env, work, "new");
    git(env, work, "config", "remote.pushDefault", "fork");
    const result = await open(work).push();
    expect(result.remote).toBe("fork");
    expect(git(env, fork, "rev-parse", "refs/heads/main").trim()).toBe(head(work));
    expect(git(env, remote, "rev-parse", "refs/heads/main").trim()).not.toBe(head(work));
  });

  test("a remote with commits the branch lacks rejects the push, which is never forced", async () => {
    const { remote, work } = remoteWithClone();
    commitInOtherClone(remote);
    write(work, "mine.txt", "x\n");
    commitAll(env, work, "mine");
    const before = git(env, remote, "for-each-ref");
    expect(await failure(open(work).push())).toEqual({
      code: errorCode.rejected,
      message:
        "The remote has commits this branch does not, so it refused the push. Pull first, then push again.",
    });
    expect(git(env, remote, "for-each-ref")).toBe(before);
  });

  test("a remote hook that refuses gives its remote lines", async () => {
    const { remote, work } = remoteWithClone();
    program(
      join(remote, "hooks", "pre-receive"),
      `echo "main is protected"\necho "Open a pull request\u0007 instead" >&2\necho "\u0007\u001b"\necho "See the rules"\nexit 1`,
    );
    git(env, work, "config", "sideband.allowControlCharacters", "true");
    write(work, "mine.txt", "x\n");
    commitAll(env, work, "mine");
    expect(await failure(open(work).push())).toEqual({
      code: errorCode.rejected,
      message:
        "The remote refused the push:\nmain is protected\nOpen a pull request instead\nSee the rules",
    });
  });

  test.each([
    ["12 short lines keep their first 10", "%s%.0s\\n", 10, 1],
    [
      "12 lines of 300 characters keep 10, each cut to 200, and 2,000 in all",
      "%s%0299d\\n",
      10,
      200,
    ],
  ] as const)("%s", async (_, format, count, length) => {
    const { remote, work } = remoteWithClone();
    program(
      join(remote, "hooks", "pre-receive"),
      `for n in 0 1 2 3 4 5 6 7 8 9 a b; do printf "${format}" $n 0; done\nexit 1`,
    );
    write(work, "mine.txt", "x\n");
    commitAll(env, work, "mine");
    const { message } = await failure(open(work).push());
    const [first, ...lines] = message.split("\n");
    expect(first).toBe("The remote refused the push:");
    expect(lines).toHaveLength(count);
    expect(lines.map((line) => line[0]).join("")).toBe("0123456789");
    expect(lines.slice(0, 9).every((line) => line.length === length)).toBe(true);
    if (length === 200) expect(lines.join("\n")).toHaveLength(2000);
  });

  test("remote.origin.mirror set to true still pushes only the branch", async () => {
    const { remote, work } = remoteWithClone();
    git(env, work, "push", "-q", "origin", "main:kept");
    git(env, work, "branch", "local-only");
    git(env, work, "config", "remote.origin.mirror", "true");
    write(work, "m.txt", "x\n");
    commitAll(env, work, "mirror");
    await open(work).push();
    expect(git(env, remote, "for-each-ref", "--format=%(refname)")).toBe(
      "refs/heads/kept\nrefs/heads/main\n",
    );
    expect(git(env, remote, "rev-parse", "refs/heads/main").trim()).toBe(head(work));
  });

  test("a failing pre-push hook gives hook_failed with its last line", async () => {
    const { remote, work } = remoteWithClone();
    hook(work, "pre-push", `cat > /dev/null\necho "tests failed"\nexit 1`);
    write(work, "m.txt", "x\n");
    commitAll(env, work, "m");
    const before = git(env, remote, "for-each-ref");
    expect(await failure(open(work).push())).toEqual({
      code: errorCode.hookFailed,
      message: "A Git hook stopped the push: tests failed",
    });
    expect(git(env, remote, "for-each-ref")).toBe(before);
  });

  test("a push that fails before the pre-push hook runs is git_failed, though the hook exists", async () => {
    const { work } = remoteWithClone();
    hook(work, "pre-push", "cat > /dev/null\nexit 0");
    git(env, work, "remote", "set-url", "origin", join(root, "missing.git"));
    write(work, "m.txt", "x\n");
    commitAll(env, work, "m");
    expect(await failure(open(work).push())).toEqual({
      code: errorCode.gitFailed,
      message: "fatal: Could not read from remote repository.",
    });
  });
});

describe("remote names", () => {
  function onlyRemote(work: string, remote: string, name: string, extra = ""): void {
    git(env, work, "remote", "remove", "origin");
    writeFileSync(
      join(work, ".git", "config"),
      `[remote "${name}"]\n\turl = ${remote}\n${extra}[branch "main"]\n\tremote = ${name}\n\tmerge = refs/heads/main\n`,
      { flag: "a" },
    );
    expect(git(env, work, "remote")).toBe(`${name}\n`);
  }

  const refused = {
    code: errorCode.noRemote,
    message:
      "Every remote of this repository has a name that starts with a dash or holds an equals sign, which the app does not pass to Git. Rename the remote in a terminal.",
  };

  test("a remote named as an option of fetch is never used, and its program never runs", async () => {
    const { remote, work } = remoteWithClone();
    const marker = join(root, "marker");
    const upload = program(join(root, "upload"), `: > '${marker}'\nexit 1`);
    onlyRemote(work, remote, `--upload-pack=${upload}`);
    expect(await failure(open(work).fetch())).toEqual(refused);
    expect(existsSync(marker)).toBe(false);
  });

  test("a remote named as an option of push is never used, and its program never runs", async () => {
    const { remote, work } = remoteWithClone();
    const marker = join(root, "marker");
    program(join(work, "refs/heads/main:refs/heads/main"), `: > '${marker}'\nexit 1`);
    onlyRemote(work, remote, "--receive-pack");
    write(work, "m.txt", "x\n");
    commitAll(env, work, "m");
    const before = git(env, remote, "for-each-ref");
    expect(await failure(open(work).push())).toEqual(refused);
    expect(existsSync(marker)).toBe(false);
    expect(git(env, remote, "for-each-ref")).toBe(before);
  });

  test("a remote whose name holds an equals sign is never pushed to, so its mirror setting cannot apply", async () => {
    const { remote, work } = remoteWithClone();
    onlyRemote(work, remote, "a=b", "\tmirror = true\n");
    git(env, work, "branch", "local-only");
    const before = git(env, remote, "for-each-ref");
    expect(await failure(open(work).push())).toEqual(refused);
    expect(git(env, remote, "for-each-ref")).toBe(before);
  });
});

describe("authentication", () => {
  function helperScene(work: string, helper: string, body: string, url: string) {
    const bin = join(root, "bin");
    program(join(bin, `git-remote-${helper}`), body);
    git(env, work, "remote", "set-url", "origin", url);
    return open(work, { environment: { ...env, PATH: pathWith(env, bin) } });
  }

  test("a remote that asks for credentials fails at once, and no password program runs", async () => {
    const { work } = remoteWithClone();
    const marker = join(root, "askpass-ran");
    const askpass = program(join(root, "askpass"), `: > '${marker}'\necho secret`);
    git(env, work, "config", "core.askPass", askpass);
    const bin = join(root, "bin");
    program(
      join(bin, "git-remote-ask"),
      `printf 'protocol=https\\nhost=example.invalid\\n\\n' | git credential fill > /dev/null\nexit 1`,
    );
    git(env, work, "remote", "set-url", "origin", "ask::https://example.invalid/r.git");
    const scene = open(work, {
      environment: { ...env, PATH: pathWith(env, bin), GIT_ASKPASS: askpass, SSH_ASKPASS: askpass },
    });
    for (const method of ["git.fetch", "git.pull", "git.push"] as const) {
      const startedAt = Date.now();
      expect(await failure(scene.call(method)), method).toEqual({
        code: errorCode.authenticationFailed,
        message:
          "Git could not sign in to origin. Set up a credential helper or an SSH key that works without a prompt on this connection, then try again.",
      });
      expect(Date.now() - startedAt).toBeLessThan(5000);
    }
    expect(existsSync(marker)).toBe(false);
  });

  const samples: Record<string, string> = {
    "Host key verification failed":
      "Host key verification failed.\nfatal: Could not read from remote repository.",
    "Authentication failed": "fatal: Authentication failed for 'https://example.invalid/r.git/'",
    "could not read Username":
      "fatal: could not read Username for 'https://example.invalid': No such device or address",
    "could not read Password":
      "fatal: could not read Password for 'https://ada@example.invalid': No such device or address",
    "terminal prompts disabled": "fatal: terminal prompts disabled",
    "Permission denied (publickey":
      "git@example.invalid: Permission denied (publickey).\nfatal: Could not read from remote repository.",
  };

  test.each(authenticationPhrases.map(([phrase, kind]) => [phrase, kind] as const))(
    "%s is recognised from a sample message",
    async (phrase, kind) => {
      const { work } = remoteWithClone();
      const sample = samples[phrase] ?? "";
      for (const [other] of authenticationPhrases) {
        expect(sample.includes(other), other).toBe(other === phrase);
      }
      writeFileSync(join(root, "sample"), sample);
      const scene = helperScene(work, "say", `cat '${join(root, "sample")}' >&2\nexit 1`, "say::x");
      expect(await failure(scene.fetch())).toEqual({
        code: errorCode.authenticationFailed,
        message:
          kind === "host-key"
            ? "The SSH host key of origin is not trusted on this connection. Connect once with ssh in a terminal to check it."
            : "Git could not sign in to origin. Set up a credential helper or an SSH key that works without a prompt on this connection, then try again.",
      });
    },
  );

  test("another failure of the remote is git_failed", async () => {
    const { work } = remoteWithClone();
    const scene = helperScene(
      work,
      "say",
      `echo "fatal: repository not found" >&2\nexit 1`,
      "say::x",
    );
    expect(await failure(scene.fetch())).toEqual({
      code: errorCode.gitFailed,
      message: "fatal: remote helper 'say' aborted session",
    });
  });

  test("a URL that holds a token is in no reply and no log line", async () => {
    const { remote, work } = remoteWithClone();
    const token = "s3cr3t-t0ken";
    const scene = helperScene(
      work,
      "pass",
      `read capabilities\nprintf 'connect\\n\\n'\nread connect service\nprintf '\\n'\nexec git "\${service#git-}" '${remote}'`,
      `pass::https://ada:${token}@example.invalid/r.git`,
    );
    hook(work, "pre-push", `echo "fatal: refused to push to $2"\nexit 1`);
    write(work, "m.txt", "x\n");
    commitAll(env, work, "m");
    expect(await failure(scene.push())).toEqual({
      code: errorCode.hookFailed,
      message: "A Git hook stopped the push: fatal: refused to push to the remote",
    });
    expect(scene.logs.join("\n")).not.toContain(token);
    expect(scene.logs.join("\n")).not.toContain("example.invalid");
  });

  test("a URL in Git's output that is not the remote's is replaced too", async () => {
    const { work } = remoteWithClone();
    hook(
      work,
      "pre-push",
      `echo "fatal: mirror https://ada:t0ken@mirror.example.invalid/r.git refused"\nexit 1`,
    );
    write(work, "m.txt", "x\n");
    commitAll(env, work, "m");
    expect(await failure(open(work).push())).toEqual({
      code: errorCode.hookFailed,
      message: "A Git hook stopped the push: fatal: mirror the remote refused",
    });
  });
});

describe("the time limits", () => {
  test.each([
    ["git.stage", { paths: ["a.txt"] }, "add", 60_000, "Git did not answer within 60 seconds."],
    ["git.unstage", { all: true }, "reset", 60_000, "Git did not answer within 60 seconds."],
    [
      "git.fetch",
      {},
      "fetch",
      120_000,
      "The fetch did not finish within 2 minutes and was stopped.",
    ],
    [
      "git.pull",
      {},
      "pull",
      120_000,
      "The pull did not finish within 2 minutes and was stopped. Check the status before you try again.",
    ],
    [
      "git.push",
      {},
      "push",
      120_000,
      "The push did not finish within 2 minutes and was stopped. It may have reached the remote: fetch to see where it stands.",
    ],
  ] as const)(
    "%s stops Git at its limit, and not before",
    async (method, fields, command, limit, message) => {
      const { work } = remoteWithClone();
      write(work, "a.txt", "two\n");
      const bin = join(root, "bin");
      const started = join(pids, "git");
      const gate = join(root, "gate");
      writeGitWrapper(
        bin,
        env,
        `case " $* " in *" ${command} "*)
echo $$ > '${started}'
while [ ! -e '${gate}' ] && kill -0 $PPID 2>/dev/null; do sleep 0.01; done;;
esac`,
      );
      const environment = { ...env, PATH: pathWith(env, bin) };
      const waitForGit = () =>
        vi.waitFor(() => expect(existsSync(started)).toBe(true), { timeout: 30_000 });

      const early = new TestClock();
      const finishing = open(work, { environment, clock: early }).call(method, fields);
      await waitForGit();
      early.advance(limit - 1);
      writeFileSync(gate, "");
      await finishing;

      rmSync(started);
      rmSync(gate);
      const late = new TestClock();
      const stopped = open(work, { environment, clock: late }).call(method, fields);
      await waitForGit();
      late.advance(limit);
      expect(await failure(stopped)).toEqual({ code: errorCode.timedOut, message });
    },
  );
});

describe("the status after a write", () => {
  test("is null when it cannot be read within the limit after a write that succeeded", async () => {
    write(repo, "a.txt", "x\n");
    const bin = join(root, "bin");
    const started = join(pids, "git");
    writeGitWrapper(
      bin,
      env,
      `case " $* " in *" status "*)
echo $$ > '${started}'
while kill -0 $PPID 2>/dev/null; do sleep 0.01; done;;
esac`,
    );
    const clock = new TestClock();
    const scene = open(repo, { environment: { ...env, PATH: pathWith(env, bin) }, clock });
    const staging = scene.stage({ all: true });
    await vi.waitFor(() => expect(existsSync(started)).toBe(true), { timeout: 30_000 });
    clock.advance(60_000);
    expect(await staging).toEqual({ status: null });
    expect(porcelain(repo)).toBe("A  a.txt\n");
    expect(scene.logs).toEqual([expect.stringMatching(/ ended with ok after 60000 ms$/)]);
  });
});

describe("the log", () => {
  test("each write logs one line with its method, target, outcome and duration, and no path or message", async () => {
    const { work } = remoteWithClone();
    write(work, "secret-name.txt", "x\n");
    const scene = open(work);
    const session = scene.sessionIn(scene.target);
    await scene.stage({ paths: ["secret-name.txt"] }, session);
    await scene.commit("secret message");
    await failure(scene.commit("secret message"));
    const id = "project" in scene.target ? scene.target.project : "";
    const sessionId = "session" in session ? session.session : "";
    expect(scene.logs).toEqual([
      expect.stringMatching(
        new RegExp(`^git\\.stage on session "${sessionId}" ended with ok after \\d+ ms$`),
      ),
      expect.stringMatching(
        new RegExp(`^git\\.commit on project "${id}" ended with ok after \\d+ ms$`),
      ),
      expect.stringMatching(
        new RegExp(`^git\\.commit on project "${id}" ended with nothing_to_commit after \\d+ ms$`),
      ),
    ]);
    const text = scene.logs.join("\n");
    expect(text).not.toContain("secret");
    expect(text).not.toContain(root);
  });
});

import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorCode, methods, type ParsedParams } from "@whaleshark/protocol";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vite-plus/test";
import { maxStatusOutputBytes } from "./git-status.ts";
import { standIn } from "./forge-test-support.ts";
import { creationProgress } from "./github-creation.ts";
import { GitReader } from "./git.ts";
import { gitRunner } from "./git-run.ts";
import { GitTargets } from "./git-target.ts";
import {
  authenticationPhrases,
  GitWriter,
  GitWriteSlots,
  prePushHooks,
  writeBusyMessage,
} from "./git-write.ts";
import {
  commitAll,
  git,
  gitExitCode,
  initRepository,
  pathWith,
  testGitEnvironment,
  write,
  writeGitWrapper,
  type GitEnvironment,
} from "./git-test-support.ts";
import { MethodError } from "./method-error.ts";
import { memoryDatabase } from "./test-connection.ts";
import { endProcessesWith } from "./test-processes.ts";
import { TestClock } from "./test-sessions.ts";
import { systemSessionClock, type SessionClock } from "./timeline.ts";

vi.setConfig({ testTimeout: 120_000 });

let root: string;
let env: GitEnvironment;
let repo: string;
let pids: string;
let template: string;

beforeAll(() => {
  template = realpathSync(mkdtempSync(join(tmpdir(), "ws-")));
  const templateEnv = testGitEnvironment(template);
  const remote = join(template, "remote.git");
  git(templateEnv, template, "init", "-q", "--bare", remote);
  const work = join(template, "work");
  git(templateEnv, template, "clone", "-q", remote, work);
  write(work, "a.txt", "one\n");
  commitAll(templateEnv, work, "first");
  git(templateEnv, work, "push", "-q", "-u", "origin", "main");
});

afterAll(() => {
  rmSync(template, { recursive: true, force: true });
});

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "ws-")));
  env = testGitEnvironment(root);
  repo = join(root, "repo");
  pids = join(root, "pids");
  mkdirSync(pids);
  initRepository(env, repo);
});

afterEach(async () => {
  await endProcessesWith(root);
  rmSync(root, { recursive: true, force: true });
});

type Target = { project: string } | { session: string };
type WriteMethod =
  | "git.stage"
  | "git.unstage"
  | "git.commit"
  | "git.fetch"
  | "git.pull"
  | "git.push"
  | "git.startBranch";

interface SceneOptions {
  environment?: GitEnvironment;
  clock?: SessionClock;
}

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

function open(folder = repo, options: SceneOptions = {}) {
  const paths = new Map<string, string>();
  const logs: string[] = [];
  const clock = options.clock ?? systemSessionClock;
  const runGit =
    options.environment === undefined && options.clock === undefined
      ? sharedRun
      : gitRunner({ environment: () => Promise.resolve(options.environment ?? env), clock });
  const targets = new GitTargets({
    db,
    projects: {
      get: (id) => {
        const found = paths.get(id);
        return found === undefined ? undefined : { path: found };
      },
    },
  });
  const reader = new GitReader({ runGit, clock, targets, log: () => {} });
  const writer = new GitWriter({
    dataDir: root,
    runGit,
    clock,
    targets,
    slots: new GitWriteSlots((dir) => reader.clearStatus(dir)),
    log: (line) => logs.push(line),
    branchNaming: () => ({ branchPrefix: "me/", branchNaming: "prefix" }),
  });
  const projectFor = (path: string): Target => {
    const id = projectId(path);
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
    "git.startBranch": (params: ParsedParams<"git.startBranch">) => writer.startBranch(params),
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
    writer,
    reader,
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
  const work = join(root, "work");
  cpSync(join(template, "remote.git"), remote, { recursive: true });
  cpSync(join(template, "work"), work, { recursive: true });
  const config = join(work, ".git", "config");
  writeFileSync(config, readFileSync(config, "utf8").replaceAll(template, root));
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

test.each(["stage", "unstage"] as const)(
  "%s all preserves unresolved stash conflicts and unrelated changes",
  async (action) => {
    write(repo, "x.txt", "base\n");
    commitAll(env, repo);
    write(repo, "x.txt", "stashed\n");
    git(env, repo, "stash", "push");
    write(repo, "x.txt", "current\n");
    commitAll(env, repo);
    expect(() => git(env, repo, "stash", "apply")).toThrow();
    write(repo, "other.txt", "staged\n");
    git(env, repo, "add", "other.txt");
    write(repo, "other.txt", "changed\n");
    const unmerged = () => git(env, repo, "ls-files", "--unmerged");
    const before = unmerged();
    expect(before).toContain("x.txt");
    const scene = open();
    expect((await scene.status()).repository?.operation).toBeNull();
    await expect(scene[action]({ all: true })).rejects.toMatchObject({
      code: errorCode.operationInProgress,
    });
    expect(unmerged()).toBe(before);
    expect(porcelain(repo)).toBe("AM other.txt\nUU x.txt\n");
    write(repo, "x.txt", "resolved\n");
    await scene.stage({ paths: ["x.txt"] });
    expect(unmerged()).toBe("");
  },
);

describe("pre-push inspection", () => {
  function inspect(folder = repo) {
    const signal = new AbortController().signal;
    return prePushHooks(
      {
        repository: { root: folder, gitDir: join(folder, ".git") },
        run: (command) =>
          sharedRun({
            ...command,
            startedAt: systemSessionClock.now(),
            timeLimitMs: 30000,
            signal,
          }),
      },
      signal,
    );
  }

  test("missing, sample, unrelated and non-executable scripts stay inactive", async () => {
    hook(repo, "pre-push.sample", "exit 1");
    hook(repo, "pre-commit", "exit 1");
    expect(await inspect()).toEqual([]);
    hook(repo, "pre-push", "exit 1");
    chmodSync(join(repo, ".git/hooks/pre-push"), 0o644);
    expect(await inspect()).toEqual([]);
  });

  test("a configured command prevents a path-only preview, even alongside a hook file", async () => {
    const ran = join(root, "ran");
    git(env, repo, "config", "hook.check.command", `echo push > '${ran}'`);
    git(env, repo, "config", "hook.check.event", "pre-commit");
    expect(await inspect()).toEqual([]);
    git(env, repo, "config", "--add", "hook.check.event", "pre-push");
    if (gitExitCode(env, repo, "hook", "list", "pre-push") !== 0) {
      expect(await inspect()).toEqual([]);
      return;
    }
    expect(await inspect()).toBeNull();
    hook(repo, "pre-push", "exit 0");
    expect(await inspect()).toBeNull();
    git(env, repo, "config", "hook.check.enabled", "false");
    expect(await inspect()).toMatchObject([{ path: join(repo, ".git/hooks/pre-push") }]);
    git(env, repo, "config", "hook.disabled\tcheck.event", "pre-push");
    git(env, repo, "config", "hook.disabled\tcheck.command", "true");
    expect(await inspect()).toBeNull();
    git(env, repo, "config", "hook.disabled\tcheck.enabled", "false");
    git(env, repo, "config", "hook.check.event", "", "^pre-push$");
    expect(await inspect()).toMatchObject([{ path: join(repo, ".git/hooks/pre-push") }]);
    expect(existsSync(ran)).toBe(false);
  });

  test.each(["file", "command", "both"])(
    "inspection matches a local push when the pre-push event is disabled and re-enabled (%s)",
    async (kind) => {
      const { work } = remoteWithClone();
      const ran = join(root, "ran");
      if (kind !== "command") hook(work, "pre-push", `echo file >> '${ran}'`);
      if (kind !== "file") {
        git(env, work, "config", "hook.check.event", "pre-push");
        git(env, work, "config", "hook.check.command", `echo command >> '${ran}'`);
      }
      const log = () => (existsSync(ran) ? readFileSync(ran, "utf8") : "");
      for (const enabled of ["false", "true"]) {
        git(env, work, "config", "hook.pre-push.enabled", enabled);
        const before = log();
        const hooks = await inspect(work);
        expect(log()).toBe(before);
        git(env, work, "push", "-q", "origin", `HEAD:refs/heads/topic-${enabled}`);
        const output = log().slice(before.length);
        if (output.includes("command")) expect(hooks).toBeNull();
        else if (output.includes("file"))
          expect(hooks).toMatchObject([{ path: join(work, ".git/hooks/pre-push") }]);
        else expect(hooks).toEqual([]);
      }
    },
  );

  test("an active command can start with the event-disabled marker", async () => {
    git(env, repo, "config", "hook.event-disabled\tcheck.event", "pre-push");
    git(env, repo, "config", "hook.event-disabled\tcheck.command", "exit 1");
    if (gitExitCode(env, repo, "hook", "list", "pre-push") === 0)
      expect(await inspect()).toBeNull();
    else expect(await inspect()).toEqual([]);
  });

  test("the shared default hook is found from a linked checkout without running it", async () => {
    write(repo, "a", "one");
    commitAll(env, repo);
    const linked = join(root, "linked");
    git(env, repo, "worktree", "add", "-b", "other", linked);
    const ran = join(root, "ran");
    hook(repo, "pre-push", `: > '${ran}'`);
    const expected = await inspect();
    expect(expected).toMatchObject([{ path: join(repo, ".git/hooks/pre-push") }]);
    expect(await inspect(linked)).toEqual(expected);
    expect(existsSync(ran)).toBe(false);
    const local = program(join(linked, "local hooks/pre-push"), "exit 1");
    git(env, repo, "config", "core.hooksPath", "local hooks");
    expect(await inspect(linked)).toMatchObject([{ path: local }]);
    expect(await inspect()).toEqual([]);
  });

  test.for([
    { code: 0, configured: false },
    { code: 1, configured: false },
    { code: 1, configured: true },
  ])(
    "Git runs the hook once and reports publication only on success (exit $code, configured $configured)",
    async ({ code, configured }, { skip }) => {
      const { remote, work } = remoteWithClone();
      git(env, work, "switch", "-c", "topic");
      git(env, work, "config", "push.followTags", "true");
      git(env, work, "tag", "-a", "extra", "-m", "extra");
      const ran = join(root, "ran");
      const body = "echo push >> '" + ran + "'\nexit " + code;
      if (configured) {
        git(env, work, "config", "hook.check.command", body);
        git(env, work, "config", "hook.check.event", "pre-push");
        if (gitExitCode(env, work, "hook", "list", "pre-push") !== 0) skip();
      } else hook(work, "pre-push", body);
      const tool = { check: vi.fn(), pushed: vi.fn() };
      const location = {
        folder: work,
        repository: { root: work, gitDir: join(work, ".git") },
        folders: [],
      };
      const publish = open(work).writer.publish(location, {
        tool,
        signal: new AbortController().signal,
        branch: "topic",
        remote: "origin",
        upstream: false,
        commit: undefined,
        committed: vi.fn(),
        expected: undefined,
        verify: async () => head(work),
      });
      if (code) await expect(publish).rejects.toMatchObject({ code: errorCode.hookFailed });
      else await expect(publish).resolves.toEqual({ branch: "topic", remote: "origin" });
      expect(tool.check).toHaveBeenCalled();
      expect(tool.pushed).toHaveBeenCalledTimes(code ? 0 : 1);
      expect(readFileSync(ran, "utf8")).toBe("push\n");
      expect(git(env, remote, "tag", "--list")).toBe("");
      expect(git(env, remote, "branch", "--list", "topic").trim()).toBe(code ? "" : "topic");
    },
  );

  test("absolute hooksPath and changed contents are resolved again", async () => {
    const hooks = join(root, "custom");
    git(env, repo, "config", "core.hooksPath", hooks);
    const path = program(join(hooks, "pre-push"), "exit 0");
    const first = await inspect();
    expect(first).toMatchObject([{ path }]);
    program(path, "exit 1");
    expect(await inspect()).not.toEqual(first);
    git(env, repo, "config", "core.hooksPath", "broken\npath");
    await expect(inspect()).rejects.toMatchObject({ code: errorCode.gitFailed });
  });
});

describe("git.stage", () => {
  test("one status read checks both checkout and folders before each path write", async () => {
    write(repo, "a", "first");
    const bin = join(root, "bin");
    const log = join(root, "status-reads");
    writeGitWrapper(bin, env, `case " $* " in *" status "*) printf x >> '${log}';; esac`);
    const scene = open(repo, { environment: { ...env, PATH: pathWith(env, bin) } });
    const { root: path, branch, head, index } = (await open().status()).repository!;
    const expected = { root: path, branch, head, index };
    const staged = await scene.stage({ paths: ["a"], expected });
    expected.index = staged.status!.repository!.index;
    await scene.unstage({ paths: ["a"], expected });
    expect(readFileSync(log, "utf8")).toBe("xxxx");
  });

  test("staging invalidates the next status page", async () => {
    for (let i = 0; i <= 1000; i++) write(repo, String(i).padStart(4, "0"), "x");
    const scene = open();
    const first = await scene.status();
    expect(first.next).toEqual({ group: 3, path: "0999" });
    await scene.stage({ paths: ["1000"] });
    const next = await scene.reader.status({ target: scene.target, after: first.next });
    expect(next.repository?.entries).toEqual([]);
  });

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

  test("all leaves out new files that likely hold a secret and says so, and their paths stage them", async () => {
    write(repo, "a.txt", "x\n");
    write(repo, "app/credentials.json", "{}\n");
    commitAll(env, repo);
    write(repo, "app/credentials.json", "{ }\n");
    write(repo, "a.txt", "y\n");
    write(repo, ".env", "KEY=1\n");
    write(repo, "app/:(top)*.pem", "x\n");
    write(repo, "app/notes", "-----BEGIN PRIVATE KEY-----\n");
    write(repo, ".env.example", "KEY=\n");
    const scene = open(join(repo, "app"));
    const { status } = await scene.stage({ all: true });
    expect(porcelain(repo)).toBe(
      "A  .env.example\nM  a.txt\nM  app/credentials.json\n?? .env\n?? app/:(top)*.pem\n?? app/notes\n",
    );
    const left = status!.repository!.entries.filter((entry) => entry.kind === "untracked");
    expect(left.map((entry) => entry.leftOut)).toEqual([true, true, true]);
    await scene.stage({ paths: [".env"] });
    await scene.stage({ all: true });
    expect(porcelain(repo)).toMatch(/^A {2}\.env$/m);
    expect(porcelain(repo)).toMatch(/^\?\? app\/notes$/m);
  });

  test("stage all does not refresh the index while finding new files", async () => {
    write(repo, "a.txt", "x\n");
    commitAll(env, repo);
    write(repo, "deploy", "-----BEGIN PRIVATE KEY-----\n");
    git(env, repo, "add", "-N", "deploy");
    utimesSync(join(repo, "a.txt"), 1, 1);
    hook(repo, "post-index-change", "echo KEY=1 > .env");
    write(repo, "b.txt", "y\n");
    await open().stage({ all: true });
    expect(porcelain(repo)).toBe("A  b.txt\n A deploy\n?? .env\n");
  });

  test("status lists tracked edits before left-out intent files", async () => {
    write(repo, "z.txt", "x\n");
    commitAll(env, repo);
    write(repo, "z.txt", "y\n");
    write(repo, ".env", "KEY=1\n");
    git(env, repo, "add", "-N", ".env");
    const { repository } = await open().status();
    expect(repository?.entries.map((entry) => entry.path)).toEqual(["z.txt", ".env"]);
  });

  test("stage all leaves out a new key marked with intent to add until staged by path", async () => {
    write(repo, "a.txt", "x\n");
    commitAll(env, repo);
    write(repo, "a.txt", "y\n");
    write(repo, "deploy", "-----BEGIN PRIVATE KEY-----\n");
    git(env, repo, "add", "-N", "deploy");
    const scene = open();
    const { status } = await scene.stage({ all: true });
    await scene.commit("Edit a");
    expect(git(env, repo, "ls-tree", "--name-only", "HEAD")).toBe("a.txt\n");
    expect(status?.repository?.entries).toContainEqual({
      kind: "untracked",
      path: "deploy",
      submodule: false,
      leftOut: true,
    });
    await scene.stage({ paths: ["deploy"] });
    expect(porcelain(repo)).toBe("A  deploy\n");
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
});

describe("git.commit", () => {
  test("automatic commit refuses incomplete status before replacing a staged edit", async () => {
    write(repo, "a.txt", "base");
    write(repo, "z.txt", "base");
    commitAll(env, repo);
    write(repo, "a.txt", "changed");
    write(repo, "z.txt", "prepared");
    git(env, repo, "add", "z.txt");
    write(repo, "z.txt", "later");
    const bin = join(root, "bin");
    writeGitWrapper(
      bin,
      env,
      `case " $* " in
      *" status "*)
        "$real" "$@" -- a.txt
        head -c ${maxStatusOutputBytes} /dev/zero | tr '\\0' x
        exit 0;;
    esac`,
    );
    const scene = open(repo, { environment: { ...env, PATH: pathWith(env, bin) } });
    await expect(scene.call("git.commit", { message: "Save", all: true })).rejects.toMatchObject({
      code: errorCode.tooLarge,
    });
    expect(git(env, repo, "show", ":z.txt")).toBe("prepared");
  });

  test("status refuses an index changed between listing and hashing", async () => {
    write(repo, "a", "first");
    write(repo, "b", "second");
    git(env, repo, "add", "a");
    const bin = join(root, "bin");
    writeGitWrapper(bin, env, `case " $* " in *" diff --cached "*) "$real" add b;; esac`);
    const scene = open(repo, { environment: { ...env, PATH: pathWith(env, bin) } });
    await expect(scene.status()).rejects.toMatchObject({ code: errorCode.gitFailed });
  });

  test("oversized staged output is hashed through the final byte", async () => {
    write(repo, "a", "first");
    git(env, repo, "add", "a");
    const bin = join(root, "bin");
    writeGitWrapper(
      bin,
      env,
      `case " $* " in
      *" status "*) "$real" "$@"; head -c ${maxStatusOutputBytes} /dev/zero | tr '\\0' x; exit 0;;
      *" diff --cached "*) head -c ${maxStatusOutputBytes} /dev/zero; cat tail; exit 0;;
    esac`,
    );
    const scene = open(repo, { environment: { ...env, PATH: pathWith(env, bin) } });
    write(repo, "tail", "a");
    const first = (await scene.status()).repository!;
    expect(first.complete).toBe(false);
    write(repo, "tail", "b");
    expect((await scene.status()).repository!.index).not.toBe(first.index);
  });

  test("cut status still checks the complete staged index", async () => {
    write(repo, "a.txt", "first");
    write(repo, "z.txt", "last");
    git(env, repo, "add", "a.txt");
    const bin = join(root, "bin");
    writeGitWrapper(
      bin,
      env,
      `case " $* " in
      *" status "*)
        "$real" "$@" -- a.txt
        head -c ${maxStatusOutputBytes} /dev/zero | tr '\\0' x
        exit 0;;
    esac`,
    );
    const scene = open(repo, { environment: { ...env, PATH: pathWith(env, bin) } });
    const { root: path, branch, head, index, complete } = (await scene.status()).repository!;
    expect(complete).toBe(false);
    expect(index).toBe((await open().status()).repository!.index);
    const checkout = { root: path, branch, head, index };
    git(env, repo, "add", "z.txt");
    await expect(scene.call("git.commit", { message: "Save", checkout })).rejects.toMatchObject({
      code: errorCode.gitFailed,
    });
    checkout.index = (await scene.status()).repository!.index;
    await scene.call("git.commit", { message: "Save", checkout });
    expect(git(env, repo, "show", "HEAD:z.txt")).toBe("last");
  });

  test("automatic commit leaves another writer's index lock alone", async () => {
    write(repo, "a.txt", "new");
    const lock = join(repo, ".git", "index.lock");
    writeFileSync(lock, "busy");
    expect(await failure(open().call("git.commit", { message: "Save", all: true }))).toMatchObject({
      code: errorCode.gitBusy,
    });
    expect(readFileSync(lock, "utf8")).toBe("busy");
  });

  test("a branch switch after status stops a commit before automatic staging", async () => {
    write(repo, "a.txt", "first");
    commitAll(env, repo);
    const scene = open();
    write(repo, "a.txt", "new");
    const { root, branch, head } = (await scene.status()).repository!;
    git(env, repo, "switch", "-c", "topic");
    const before = snapshot(repo);
    const checkout = { root, branch, head };
    await expect(
      scene.call("git.commit", { message: "Save", all: true, checkout }),
    ).rejects.toMatchObject({
      code: errorCode.gitFailed,
      message: "The checkout changed. Refresh and try again.",
    });
    expect(snapshot(repo)).toEqual(before);
  });

  test("a second client staging another file stops the reviewed commit", async () => {
    const scene = open();
    write(repo, "a.txt", "prepared");
    write(repo, "b.txt", "unchecked");
    await scene.stage({ paths: ["a.txt"] });
    const { root, branch, head, index } = (await scene.status()).repository!;
    await open().stage({ paths: ["b.txt"] });
    const before = snapshot(repo);
    const checkout = { root, branch, head, index };
    await expect(scene.call("git.commit", { message: "Save", checkout })).rejects.toMatchObject({
      code: errorCode.gitFailed,
    });
    expect(snapshot(repo)).toEqual(before);
    checkout.index = (await scene.status()).repository!.index;
    await scene.call("git.commit", { message: "Save", checkout });
  });

  test("the reviewed index tracks staged content but ignores edits left on disk", async () => {
    const scene = open();
    write(repo, "a.txt", "prepared");
    await scene.stage({ paths: ["a.txt"] });
    const { root, branch, head, index } = (await scene.status()).repository!;
    const checkout = { root, branch, head, index };
    write(repo, "a.txt", "replacement");
    await open().stage({ paths: ["a.txt"] });
    await expect(scene.call("git.commit", { message: "Save", checkout })).rejects.toMatchObject({
      code: errorCode.gitFailed,
    });
    checkout.index = (await scene.status()).repository!.index;
    write(repo, "a.txt", "later");
    await scene.call("git.commit", { message: "Save", checkout });
    expect(git(env, repo, "show", "HEAD:a.txt")).toBe("replacement");
  });

  test("a staged commit checks the repository and HEAD even on the same branch", async () => {
    const scene = open();
    write(repo, "a.txt", "new");
    await scene.stage({ paths: ["a.txt"] });
    const { root, branch, head } = (await scene.status()).repository!;
    const before = snapshot(repo);
    for (const change of [{ root: join(root, "other") }, { head: "a".repeat(40) }]) {
      const checkout = { root, branch, head, ...change };
      await expect(scene.call("git.commit", { message: "Save", checkout })).rejects.toMatchObject({
        code: errorCode.gitFailed,
      });
      expect(snapshot(repo)).toEqual(before);
    }
    const saved = await scene.call("git.commit", {
      message: "Save",
      checkout: { root, branch, head },
    });
    expect(saved.status?.repository?.head).toBe(saved.commit);
  });

  test("automatic commit accepts its own staging after checking the index", async () => {
    write(repo, "a.txt", "new");
    const scene = open();
    const { root, branch, head, index } = (await scene.status()).repository!;
    expect(index).toMatch(/^[a-f0-9]{64}$/);
    await open().stage({ paths: ["a.txt"] });
    const before = snapshot(repo);
    await expect(
      scene.call("git.commit", {
        message: "Save",
        all: true,
        checkout: { root, branch, head, index },
      }),
    ).rejects.toMatchObject({ code: errorCode.gitFailed });
    expect(snapshot(repo)).toEqual(before);
    await open().unstage({ paths: ["a.txt"] });
    await scene.call("git.commit", {
      message: "Save",
      all: true,
      checkout: { root, branch, head, index },
    });
    expect(git(env, repo, "show", "HEAD:a.txt")).toBe("new");
  });

  test("automatic commit stages changes only when needed and leaves out new secrets", async () => {
    write(repo, "a.txt", "new");
    write(repo, ".env", "KEY=1");
    await open().call("git.commit", { message: "Save", all: true });
    expect(git(env, repo, "show", "--name-only", "--format=", "HEAD")).toBe("a.txt\n");
  });

  test("automatic commit keeps a newly staged version and leaves later edits alone", async () => {
    const scene = open();
    write(repo, "a.txt", "prepared");
    expect((await scene.status()).repository?.counts.staged).toBe(0);
    git(env, repo, "add", "a.txt");
    write(repo, "a.txt", "later");
    await scene.call("git.commit", { message: "Save", all: true });
    expect(git(env, repo, "show", "HEAD:a.txt")).toBe("prepared");
    expect((await scene.status()).repository?.counts.unstaged).toBe(1);
  });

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

  test("a failing commit hook, in the hooks folder or in core.hooksPath, gives hook_failed with its reason, and the files stay staged", async () => {
    write(repo, "base.txt", "x\n");
    commitAll(env, repo);
    write(repo, "a.txt", "x\n");
    git(env, repo, "add", "a.txt");
    const before = head(repo);
    const scene = open();
    for (const name of ["pre-commit", "prepare-commit-msg"]) {
      const path = join(repo, ".git", "hooks", name);
      program(path, `echo "checking ${repo}"\necho "lint found 2 errors"\nexit 1`);
      expect(await failure(scene.commit("Message")), name).toEqual({
        code: errorCode.hookFailed,
        message: "A Git hook stopped the commit: lint found 2 errors",
      });
      rmSync(path);
    }
    const hooks = join(root, "hooks");
    program(join(hooks, "commit-msg"), `echo "message too short" >&2\nexit 1`);
    git(env, repo, "config", "core.hooksPath", hooks);
    expect(await failure(scene.commit("Message"))).toEqual({
      code: errorCode.hookFailed,
      message: "A Git hook stopped the commit: message too short",
    });
    expect(head(repo)).toBe(before);
    expect(porcelain(repo)).toBe("A  a.txt\n");
  });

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
    const run = randomUUID();
    const commit = scene.call("git.commit", { message: "Held", run });
    await vi.waitFor(() => expect(existsSync(held.started)).toBe(true), { timeout: 30_000 });
    try {
      scene.writer.stop(run);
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
  test("a single-branch clone fetches an unseen push branch", async () => {
    const { remote, work } = remoteWithClone();
    const single = join(root, "single");
    git(env, root, "clone", "-q", "--single-branch", remote, single);
    git(env, single, "switch", "-c", "topic", "--track", "origin/main");
    write(single, "mine.txt", "mine");
    commitAll(env, single, "mine");
    write(work, "other.txt", "other");
    commitAll(env, work, "other");
    git(env, work, "push", "-q", "origin", "HEAD:refs/heads/topic");
    const scene = open(single);
    expect((await scene.fetch()).status?.repository).toMatchObject({
      upstream: { name: "origin/main", ahead: 1, behind: 0 },
      pushAhead: 1,
      pushBehind: 1,
    });
  });

  test.each(["timeout", "stop"])(
    "a stalled fork leaves Fetch able to finish by %s",
    async (end) => {
      const { remote, work } = remoteWithClone();
      git(env, work, "remote", "add", "fork", remote);
      git(env, work, "config", "remote.pushDefault", "fork");
      await open(work).push();
      commitInOtherClone(remote);
      const bin = join(root, "bin");
      const held = holdingHook("fork");
      writeGitWrapper(bin, env, `case " $* " in *" fetch "*" fork "*) ${held.body};; esac`);
      const clock = new TestClock();
      const scene = open(work, { environment: { ...env, PATH: pathWith(env, bin) }, clock });
      const run = randomUUID();
      const result = scene.call("git.fetch", { run });
      await vi.waitFor(() => expect(existsSync(held.started)).toBe(true), { timeout: 30000 });
      if (end === "stop") {
        scene.writer.stop(run);
        await expect(result).rejects.toMatchObject({ code: errorCode.gitInterrupted });
        return;
      }
      clock.advance(5000);
      writeFileSync(held.gate, "");
      expect((await result).status?.repository).toMatchObject({
        upstream: { behind: 1 },
        pushBehind: 0,
      });
    },
  );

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
  test("pull protects ignored files even when the upstream name differs", async () => {
    const { remote, work } = remoteWithClone();
    git(env, work, "branch", "-m", "topic");
    write(work, ".git/info/exclude", "local.txt\n");
    write(work, "local.txt", "mine");
    commitInOtherClone(remote, "local.txt");
    await expect(open(work).pull()).rejects.toThrow();
    expect(readFileSync(join(work, "local.txt"), "utf8")).toBe("mine");
  });
  test("a diverged branch gives diverged and stays where it was, whatever pull, merge and rebase settings say", async () => {
    const { remote, work } = remoteWithClone();
    commitInOtherClone(remote);
    write(work, "mine.txt", "mine\n");
    commitAll(env, work, "mine");
    write(work, "dirty.txt", "dirty\n");
    const before = head(work);
    const status = porcelain(work);
    const scene = open(work);
    for (const [key, value] of [
      ["pull.rebase", "interactive"],
      ["pull.ff", "false"],
      ["merge.autoStash", "true"],
    ] as const) {
      git(env, work, "config", key, value);
      expect(await failure(scene.pull()), `${key} ${value}`).toEqual({
        code: errorCode.diverged,
        message:
          "main and origin/main have each gained commits, so the pull cannot fast-forward. Merge or rebase in a terminal, or ask the agent to.",
      });
      git(env, work, "config", "--unset", key);
      expect(head(work)).toBe(before);
      expect(porcelain(work)).toBe(status);
      expect(
        readdirSync(join(work, ".git")).filter((name) => /MERGE|REBASE|rebase-/.test(name)),
      ).toEqual([]);
      expect(git(env, work, "stash", "list")).toBe("");
    }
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
  test("ordinary push sends the checked commit even if the branch advances during push", async () => {
    const { remote, work } = remoteWithClone();
    write(work, "first", "first");
    commitAll(env, work);
    const checkout = { root: work, branch: "main", head: head(work) };
    const bin = join(root, "bin");
    writeGitWrapper(
      bin,
      env,
      `case " $* " in *" push --porcelain "*) "$real" commit -q --allow-empty -m later;; esac`,
    );
    const scene = open(work, { environment: { ...env, PATH: pathWith(env, bin) } });
    await scene.call("git.push", { checkout });
    expect(head(work)).not.toBe(checkout.head);
    expect(head(remote)).toBe(checkout.head);
  });

  test("ordinary push checks the displayed checkout without a saved commit destination", async () => {
    const { remote, work } = remoteWithClone();
    const scene = open(work);
    const checkout = { root: work, branch: "main", head: head(work) };
    git(env, work, "checkout", "-qb", "topic");
    await expect(scene.call("git.push", { checkout })).rejects.toMatchObject({
      code: errorCode.gitFailed,
    });
    expect(git(env, remote, "branch", "--list", "topic")).toBe("");
    checkout.branch = "topic";
    for (const change of [{ root: repo }, { head: "a".repeat(40) }])
      await expect(
        scene.call("git.push", { checkout: { ...checkout, ...change } }),
      ).rejects.toMatchObject({ code: errorCode.gitFailed });
    expect((await scene.call("git.push", { checkout })).branch).toBe("topic");
  });

  test("pushes a branch whose upstream has another name to its own name, never to the upstream", async () => {
    const { remote, work } = remoteWithClone();
    const main = git(env, remote, "rev-parse", "refs/heads/main");
    git(env, work, "checkout", "-q", "-b", "topic", "--track", "origin/main");
    write(work, "t.txt", "x\n");
    commitAll(env, work, "topic");
    const scene = open(work);
    const result = await scene.push();
    expect((await scene.status()).repository).toMatchObject({
      upstream: { name: "origin/main", ahead: 1, behind: 0 },
      pushAhead: 0,
    });
    expect(result.branch).toBe("topic");
    expect(git(env, remote, "rev-parse", "refs/heads/main")).toBe(main);
    expect(git(env, remote, "rev-parse", "refs/heads/topic").trim()).toBe(head(work));
    write(work, "later.txt", "later");
    commitAll(env, work, "later");
    expect((await scene.status()).repository).toMatchObject({
      upstream: { ahead: 2 },
      pushAhead: 1,
    });
  });

  test("a push remote and remote.pushDefault come before the branch's remote", async () => {
    const { remote, work } = remoteWithClone();
    const fork = join(root, "fork.git");
    git(env, root, "clone", "-q", "--bare", remote, fork);
    git(env, work, "remote", "add", "fork", fork);
    write(work, "n.txt", "x\n");
    commitAll(env, work, "new");
    git(env, work, "config", "remote.pushDefault", "fork");
    const scene = open(work);
    const result = await scene.push();
    expect((await scene.status()).repository).toMatchObject({
      upstream: { name: "origin/main", ahead: 1, behind: 0 },
      pushAhead: 0,
    });
    expect(result.remote).toBe("fork");
    expect(git(env, fork, "rev-parse", "refs/heads/main").trim()).toBe(head(work));
    expect(git(env, remote, "rev-parse", "refs/heads/main").trim()).not.toBe(head(work));
    write(work, "later.txt", "later");
    commitAll(env, work, "later");
    expect((await scene.status()).repository).toMatchObject({
      upstream: { ahead: 2 },
      pushAhead: 1,
    });
  });

  test.each(["branch.main.pushRemote", "remote.pushDefault", "branch.main.remote"])(
    "does not push to origin when %s names a missing remote",
    async (key) => {
      const { remote, work } = remoteWithClone();
      write(work, "mine.txt", "x\n");
      commitAll(env, work, "mine");
      git(env, work, "config", key, "fork");
      const before = git(env, remote, "for-each-ref");
      await expect(open(work).push()).rejects.toMatchObject({ code: errorCode.noRemote });
      expect(git(env, remote, "for-each-ref")).toBe(before);
    },
  );

  test("a branch that follows a local one is pushed to origin", async () => {
    const { remote, work } = remoteWithClone();
    git(env, work, "checkout", "-q", "--track", "-b", "topic", "main");
    write(work, "topic.txt", "topic\n");
    commitAll(env, work, "topic");
    expect(await open(work).push()).toMatchObject({ remote: "origin", branch: "topic" });
    expect(git(env, remote, "for-each-ref")).toContain("refs/heads/topic");
  });

  test("commit and push stops when a post-commit hook switches to main", async () => {
    const { remote, work } = remoteWithClone();
    const before = git(env, remote, "for-each-ref");
    write(work, "local.txt", "local\n");
    commitAll(env, work, "unpublished");
    git(env, work, "checkout", "-q", "-b", "topic", "origin/main");
    program(join(work, ".git", "hooks", "post-commit"), "git checkout -q main");
    const scene = open(work);
    write(work, "topic.txt", "topic\n");
    await scene.stage({ all: true });
    const result = await scene.commit("topic");
    expect(result.status?.repository?.branch).toBe("main");
    const expected = { root: work, branch: "topic", head: result.commit };
    const pushed = await scene.call("git.push", { expected }).catch((error: unknown) => error);
    expect(git(env, remote, "for-each-ref")).toBe(before);
    expect(result.commit).toBe(git(env, work, "rev-parse", "refs/heads/topic").trim());
    expect(pushed).toMatchObject({
      code: errorCode.gitFailed,
      message: "Committed, but the repository, branch or commit changed. Nothing was pushed.",
    });
  });

  test("a post-commit change of push URL stops commit and push", async () => {
    const { remote, work } = remoteWithClone();
    const other = join(root, "other.git");
    git(env, root, "clone", "-q", "--bare", remote, other);
    const before = git(env, other, "for-each-ref");
    program(join(work, ".git/hooks/post-commit"), `git remote set-url --push origin '${other}'`);
    const scene = open(work);
    write(work, "local.txt", "local\n");
    await scene.stage({ all: true });
    const result = await scene.commit("local");
    const expected = { root: work, branch: "main", head: result.commit };
    await expect(scene.call("git.push", { expected })).rejects.toMatchObject({
      code: errorCode.gitFailed,
      message: "Committed, but the push destination changed. Nothing was pushed.",
    });
    expect(git(env, other, "for-each-ref")).toBe(before);
    expect(git(env, remote, "for-each-ref")).toBe(before);
  });

  test("a hook making another commit on the same branch stops the push", async () => {
    const { remote, work } = remoteWithClone();
    git(env, work, "switch", "-c", "topic");
    const before = git(env, remote, "for-each-ref");
    hook(
      work,
      "post-commit",
      'if test "$(git log -1 --format=%s)" != generated; then git commit --allow-empty -m generated; fi',
    );
    const scene = open(work);
    write(work, "topic.txt", "topic\n");
    await scene.stage({ all: true });
    const result = await scene.commit("topic");
    const expected = { root: work, branch: "topic", head: result.commit };
    await expect(scene.call("git.push", { expected })).rejects.toMatchObject({
      code: errorCode.gitFailed,
    });
    expect(result.commit).toBe(git(env, work, "rev-parse", "HEAD^").trim());
    expect(git(env, remote, "for-each-ref")).toBe(before);
  });

  test("fetch reports missing commits when the upstream is also the push branch", async () => {
    const { remote, work } = remoteWithClone();
    commitInOtherClone(remote);
    const scene = open(work);
    await scene.fetch();
    expect((await scene.status()).repository).toMatchObject({
      upstream: { ahead: 0, behind: 1 },
      pushBehind: 1,
    });
  });

  test("a single-branch clone remembers its push destination without changing upstream", async () => {
    const { remote } = remoteWithClone();
    const work = join(root, "single");
    git(env, root, "clone", "-q", "--single-branch", remote, work);
    git(env, work, "switch", "-c", "topic", "--track", "origin/main");
    hook(work, "pre-push", 'read localRef rest && test "$localRef" = refs/heads/topic');
    const scene = open(work);
    for (const ahead of [1, 2]) {
      write(work, "topic.txt", String(ahead));
      commitAll(env, work, "topic");
      await scene.push();
      expect((await scene.status()).repository).toMatchObject({
        upstream: { name: "origin/main", ahead, behind: 0 },
        pushAhead: 0,
      });
      expect(git(env, work, "rev-parse", "refs/remotes/origin/topic").trim()).toBe(head(work));
    }
    const other = join(root, "other");
    git(env, root, "clone", "-q", "-b", "topic", remote, other);
    write(other, "later.txt", "later");
    commitAll(env, other, "later");
    git(env, other, "push", "-q", "origin", "topic");
    await scene.fetch();
    expect((await scene.status()).repository?.pushBehind).toBe(1);
    git(env, remote, "branch", "-D", "topic");
    await scene.fetch();
    expect((await scene.status()).repository?.pushBehind).toBeUndefined();
    expect(git(env, work, "branch", "-r", "--list", "origin/topic")).toBe("");
    git(env, work, "switch", "main");
    await scene.fetch();
  });

  test.each(["origin", "fork"])(
    "fetch sees a newer push destination on %s",
    async (destination) => {
      const { remote, work } = remoteWithClone();
      git(env, work, "switch", "-c", "topic", "--track", "origin/main");
      const target = destination === "origin" ? remote : join(root, "fork.git");
      if (destination === "fork") {
        git(env, root, "clone", "-q", "--bare", remote, target);
        git(env, work, "remote", "add", destination, target);
        git(env, work, "config", "branch.topic.pushRemote", destination);
      }
      write(work, "topic.txt", "topic");
      commitAll(env, work, "topic");
      const scene = open(work);
      await scene.push();
      const other = join(root, "other");
      git(env, root, "clone", "-q", "-b", "topic", target, other);
      write(other, "later.txt", "later");
      commitAll(env, other, "later");
      git(env, other, "push", "-q", "origin", "topic");
      await scene.fetch();
      expect((await scene.status()).repository).toMatchObject({
        upstream: { name: "origin/main", ahead: 1, behind: 0 },
        pushAhead: 0,
        pushBehind: 1,
      });
      if (destination === "fork") {
        git(env, work, "update-ref", "-d", "refs/remotes/fork/topic");
        await scene.fetch();
        expect((await scene.status()).repository?.pushBehind).toBe(1);
        git(env, work, "remote", "set-url", "fork", join(root, "missing.git"));
        await scene.fetch();
        expect((await scene.status()).repository?.pushBehind).toBe(1);
      }
    },
  );

  test("a single-branch clone can push and track a new branch", async () => {
    const { remote } = remoteWithClone();
    const work = join(root, "single");
    git(env, root, "clone", "-q", "--single-branch", remote, work);
    git(env, work, "switch", "-c", "topic");
    const scene = open(work);
    write(work, "topic.txt", "topic\n");
    await scene.stage({ all: true });
    const result = await scene.commit("topic");
    const expected = { root: work, branch: "topic", head: result.commit };
    const pushed = await scene.call("git.push", { expected });
    expect(git(env, remote, "rev-parse", "refs/heads/topic").trim()).toBe(result.commit);
    expect(git(env, work, "config", "branch.topic.remote").trim()).toBe("origin");
    expect(git(env, work, "config", "branch.topic.merge").trim()).toBe("refs/heads/topic");
    expect(pushed.status?.repository?.upstream).toMatchObject({
      name: "origin/topic",
      gone: false,
    });
    expect((await scene.pull()).updated).toBe(false);
  });

  test("only the expected repository and commit can start tracking a new branch", async () => {
    const { remote, work } = remoteWithClone();
    git(env, work, "checkout", "-q", "-b", "topic");
    const before = git(env, remote, "for-each-ref");
    const previous = head(work);
    write(work, "topic.txt", "topic\n");
    const scene = open(work);
    await scene.stage({ all: true });
    await scene.commit("topic");
    const expected = { root: work, branch: "topic", head: head(work) };
    for (const change of [{ root: repo }, { head: previous }, { branch: "main" }]) {
      expect(
        await failure(scene.call("git.push", { expected: { ...expected, ...change } })),
      ).toMatchObject({ code: errorCode.gitFailed });
      expect(git(env, remote, "for-each-ref")).toBe(before);
    }
    const pushed = await scene.call("git.push", { expected });
    expect(pushed.status?.repository?.upstream?.name).toBe("origin/topic");
    expect(git(env, remote, "rev-parse", "refs/heads/topic").trim()).toBe(expected.head);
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

  test("a remote hook that refuses gives its first 10 remote lines, each cut to 200 characters", async () => {
    const { remote, work } = remoteWithClone();
    program(
      join(remote, "hooks", "pre-receive"),
      `echo "main is protected"\necho "Open a pull request\u0007 instead" >&2\necho "\u0007\u001b"\necho "See the rules"\nexit 1`,
    );
    git(env, work, "config", "sideband.allowControlCharacters", "true");
    write(work, "mine.txt", "x\n");
    commitAll(env, work, "mine");
    const scene = open(work);
    expect(await failure(scene.push())).toEqual({
      code: errorCode.rejected,
      message:
        "The remote refused the push:\nmain is protected\nOpen a pull request instead\nSee the rules",
    });
    for (const [format, length] of [
      ["%s%.0s\\n", 1],
      ["%s%0299d\\n", 200],
    ] as const) {
      program(
        join(remote, "hooks", "pre-receive"),
        `for n in 0 1 2 3 4 5 6 7 8 9 a b; do printf "${format}" $n 0; done\nexit 1`,
      );
      const { message } = await failure(scene.push());
      const [first, ...lines] = message.split("\n");
      expect(first).toBe("The remote refused the push:");
      expect(lines).toHaveLength(10);
      expect(lines.map((line) => line[0]).join("")).toBe("0123456789");
      expect(lines.slice(0, 9).every((line) => line.length === length)).toBe(true);
      if (length === 200) expect(lines.join("\n")).toHaveLength(2000);
    }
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
});

describe("git.startBranch", () => {
  test("moves to a new branch named after the hint, with the changes and what is staged", async () => {
    write(repo, "a.txt", "one\n");
    commitAll(env, repo, "first");
    write(repo, "a.txt", "two\n");
    write(repo, "b.txt", "new\n");
    git(env, repo, "add", "b.txt");
    const head = git(env, repo, "rev-parse", "HEAD");
    const scene = open();
    const first = await scene.call("git.startBranch", { hint: "Add the discount code WINTER10" });
    expect(first.branch).toBe("me/add-the-discount-code-winter10");
    expect(first.status?.repository).toMatchObject({
      branch: first.branch,
      upstream: null,
      counts: { staged: 1, unstaged: 1 },
    });
    expect(git(env, repo, "rev-parse", "HEAD")).toBe(head);

    git(env, repo, "update-ref", "refs/remotes/origin/me/add-the-discount-code-winter10-2", "HEAD");
    const next = await scene.call("git.startBranch", { hint: "Add the discount code: WINTER10!" });
    expect(next.branch).toBe("me/add-the-discount-code-winter10-3");
  });

  test("a commit that names the new branch leaves the old one, the remote and the other files alone", async () => {
    const { remote, work } = remoteWithClone();
    write(work, "chosen.txt", "one\n");
    write(work, "a-new-file.txt", "two\n");
    write(work, "not-chosen.txt", "three\n");
    git(env, work, "add", "chosen.txt", "a-new-file.txt");
    const before = git(env, work, "rev-parse", "main");
    const onRemote = git(env, remote, "for-each-ref");
    const scene = open(work);

    const made = await scene.call("git.startBranch", { hint: "Add the form" });
    const { root: top, branch, head, index } = made.status!.repository!;
    expect(branch).toBe(made.branch);
    const { commit, status } = await scene.call("git.commit", {
      message: "Add the form",
      checkout: { root: top, branch, head, index },
    });

    expect(git(env, work, "rev-parse", "main")).toBe(before);
    expect(git(env, work, "rev-parse", `${commit}^`)).toBe(before);
    expect(git(env, work, "rev-parse", made.branch).trim()).toBe(commit);
    expect(git(env, work, "show", "--format=", "--name-only", commit)).toBe(
      "a-new-file.txt\nchosen.txt\n",
    );
    expect(status?.repository).toMatchObject({ branch: made.branch, head: commit });
    expect(status?.repository?.entries.map((entry) => entry.path)).toEqual(["not-chosen.txt"]);
    expect(git(env, remote, "for-each-ref")).toBe(onRemote);
  });

  test("is refused while a merge is in progress", async () => {
    write(repo, "a.txt", "one\n");
    commitAll(env, repo, "first");
    writeFileSync(join(repo, ".git", "MERGE_HEAD"), git(env, repo, "rev-parse", "HEAD"));
    await expect(open().call("git.startBranch", { hint: "Next" })).rejects.toMatchObject({
      code: errorCode.operationInProgress,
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
      expect(await failure(scene.call(method)), method).toEqual({
        code: errorCode.authenticationFailed,
        message:
          "Git could not sign in to origin. Set up a credential helper or an SSH key that works without a prompt on this connection, then try again.",
      });
    }
    expect(existsSync(marker)).toBe(false);
  });

  const samples: Record<string, string> = {
    "Host key verification failed":
      "Host key verification failed.\nfatal: Could not read from remote repository.",
    "Authentication failed": "fatal: Authentication failed for 'https://example.invalid/r.git/'",
    "unable to get password from user": "fatal: unable to get password from user",
    "could not read Username":
      "fatal: could not read Username for 'https://example.invalid': No such device or address",
    "could not read Password":
      "fatal: could not read Password for 'https://ada@example.invalid': No such device or address",
    "terminal prompts disabled": "fatal: terminal prompts disabled",
    "Permission denied (publickey":
      "git@example.invalid: Permission denied (publickey).\nfatal: Could not read from remote repository.",
  };

  test("each authentication phrase is recognised from a sample message, and another failure is git_failed", async () => {
    const { work } = remoteWithClone();
    const sampleFile = join(root, "sample");
    const scene = helperScene(work, "say", `cat '${sampleFile}' >&2\nexit 1`, "say::x");
    for (const [phrase, kind] of authenticationPhrases) {
      const sample = samples[phrase] ?? "";
      for (const [other] of authenticationPhrases) {
        expect(sample.includes(other), other).toBe(other === phrase);
      }
      writeFileSync(sampleFile, sample);
      expect(await failure(scene.fetch()), phrase).toEqual({
        code: errorCode.authenticationFailed,
        message:
          kind === "host-key"
            ? "The SSH host key of origin is not trusted on this connection. Connect once with ssh in a terminal to check it."
            : "Git could not sign in to origin. Set up a credential helper or an SSH key that works without a prompt on this connection, then try again.",
      });
    }
    writeFileSync(sampleFile, "fatal: repository not found\n");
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
});

describe("stopping a transfer", () => {
  test.each(["complete", "missing", "shallow"])(
    "a later remote commit does not mean the push stopped (%s history)",
    async (history) => {
      const available = history === "complete";
      const { work, remote } = remoteWithClone();
      write(work, "a.txt", "two\n");
      commitAll(env, work);
      const held = holdingHook("push");
      const bin = join(root, "bin");
      writeGitWrapper(
        bin,
        env,
        `case " $* " in
      *" push "*) "$real" "$@" || exit 1
        ${held.body};;
      *" fetch "*) ${history === "missing" ? "exit 1" : history === "shallow" ? 'exec "$real" fetch --depth=1 origin main' : 'exec "$real" "$@"'};;
    esac`,
      );
      const scene = open(work, { environment: { ...env, PATH: pathWith(env, bin) } });
      const run = randomUUID();
      const result = failure(scene.call("git.push", { run }));
      await vi.waitFor(() => expect(existsSync(held.started)).toBe(true), { timeout: 30000 });
      commitInOtherClone(remote);
      scene.writer.stop(run);
      expect((await result).message).toBe(
        available
          ? "The remote already has this commit."
          : "The push may have reached the remote. Check the push destination.",
      );
      if (available) expect((await scene.status()).repository?.upstream?.behind).toBe(1);
    },
  );

  test.each([true, false])(
    "Stop during post-receive checks the branch before Git tracks it (refresh succeeds: %s)",
    async (refresh) => {
      const { work, remote } = remoteWithClone();
      write(work, "a.txt", "two\n");
      commitAll(env, work);
      const held = holdingHook("post-receive");
      hook(remote, "post-receive", held.body);
      const bin = join(root, "bin");
      if (!refresh) writeGitWrapper(bin, env, 'case " $* " in *" fetch "*) exit 1;; esac');
      const scene = open(work, { environment: { ...env, PATH: pathWith(env, bin) } });
      const run = randomUUID();
      const result = failure(scene.call("git.push", { run }));
      await vi.waitFor(() => expect(existsSync(held.started)).toBe(true), { timeout: 30000 });
      expect((await scene.status()).repository?.upstream?.ahead).toBe(1);
      scene.writer.stop(run);
      expect((await result).message).toBe(
        refresh
          ? "The remote already has this commit."
          : "The remote already has this commit. The local count may be out of date.",
      );
      expect((await scene.status()).repository?.upstream?.ahead).toBe(refresh ? 0 : 1);
    },
  );

  test("a stopped pull gives lower bounds when status was cut short", async () => {
    const { work } = remoteWithClone();
    const held = holdingHook("pull");
    const bin = join(root, "bin");
    writeGitWrapper(
      bin,
      env,
      `case " $* " in
      *" merge "*) echo changed > a.txt
        ${held.body};;
      *" status "*) if [ -f '${held.started}' ]; then
        "$real" "$@"
        head -c ${maxStatusOutputBytes} /dev/zero | tr '\\0' x
        exit 0
      fi;;
    esac`,
    );
    const scene = open(work, { environment: { ...env, PATH: pathWith(env, bin) } });
    const run = randomUUID();
    const result = failure(scene.call("git.pull", { run }));
    await vi.waitFor(() => expect(existsSync(held.started)).toBe(true), { timeout: 30000 });
    scene.writer.stop(run);
    expect((await result).message).toContain("1+ unstaged");
  });

  test.each(["fetch", "pull", "push"] as const)(
    "stops %s and its child, then frees the folder",
    async (command) => {
      const { work } = remoteWithClone();
      write(work, "a.txt", "two\n");
      commitAll(env, work);
      const bin = join(root, "bin");
      const held = holdingHook(command);
      const child = join(pids, "child");
      writeGitWrapper(
        bin,
        env,
        `case " $* " in *" ${command === "pull" ? "merge" : command} "*)
      echo changed > a.txt
      sleep 60 &
      echo $! > '${child}'
      ${held.body};;
      esac`,
      );
      const scene = open(work, { environment: { ...env, PATH: pathWith(env, bin) } });
      const run = randomUUID();
      const result = failure(scene.call(`git.${command}`, { run }));
      await vi.waitFor(() => expect(existsSync(held.started)).toBe(true), { timeout: 30000 });
      const processes = [child, held.started].map((file) => Number(readFileSync(file, "utf8")));
      scene.writer.stop(run, {});
      scene.writer.stop(randomUUID());
      expect(processes.every(alive)).toBe(true);
      scene.writer.stop(run);
      expect(await result).toMatchObject({
        code: errorCode.gitInterrupted,
        message:
          command === "pull"
            ? expect.stringContaining("1 unstaged")
            : command === "push"
              ? "Push stopped."
              : "Fetch stopped.",
      });
      await vi.waitFor(() => expect(processes.some(alive)).toBe(false), { timeout: 30000 });
      expect(readFileSync(join(work, "a.txt"), "utf8")).toBe("changed\n");
      await scene.stage({ all: true });
    },
  );

  test.each(["accepted", "unknown", "reading status"] as const)(
    "checks an interrupted push when its result is %s",
    async (outcome) => {
      const { work, remote } = remoteWithClone();
      git(env, work, "remote", "set-url", "--push", "origin", remote);
      git(env, work, "remote", "set-url", "origin", join(root, "unreachable"));
      write(work, "a.txt", "two\n");
      commitAll(env, work);
      const bin = join(root, "bin");
      const held = holdingHook("push");
      writeGitWrapper(
        bin,
        env,
        `case " $* " in
        *" ls-remote "*) ${outcome === "accepted" ? 'exec "$real" "$@"' : "exit 1"};;
        *" push "*)
          ${outcome === "unknown" ? ":" : '"$real" "$@" || exit 1'}
          ${outcome === "reading status" ? `touch '${root}/pushed'; exit 0` : held.body};;
        *" status "*) if [ -f '${root}/pushed' ]; then
          ${held.body}
        fi;;
      esac`,
      );
      const scene = open(work, { environment: { ...env, PATH: pathWith(env, bin) } });
      const run = randomUUID();
      const result = failure(scene.call("git.push", { run }));
      await vi.waitFor(() => expect(existsSync(held.started)).toBe(true), { timeout: 30000 });
      scene.writer.stop(run);
      expect(await result).toEqual({
        code: errorCode.gitInterrupted,
        message:
          outcome === "unknown"
            ? "The push may have reached the remote. Check the push destination."
            : "The remote already has this commit.",
      });
    },
  );
});

describe("the time limits", () => {
  test("each write stops Git at its limit, and a stage not before", async () => {
    const { work } = remoteWithClone();
    write(work, "a.txt", "two\n");
    const bin = join(root, "bin");
    const started = join(pids, "git");
    const gate = join(root, "gate");
    const environment = { ...env, PATH: pathWith(env, bin) };
    const waitForGit = () =>
      vi.waitFor(() => expect(existsSync(started)).toBe(true), { timeout: 30_000 });
    for (const [method, fields, command, limit, message] of [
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
        "merge",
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
    ] as const) {
      writeGitWrapper(
        bin,
        env,
        `case " $* " in *" ${command} "*)
echo $$ > '${started}'
while [ ! -e '${gate}' ] && kill -0 $PPID 2>/dev/null; do sleep 0.01; done;;
esac`,
      );
      if (method === "git.stage") {
        const early = new TestClock();
        const finishing = open(work, { environment, clock: early }).call(method, fields);
        await waitForGit();
        early.advance(limit - 1);
        writeFileSync(gate, "");
        await finishing;
        rmSync(started);
        rmSync(gate);
      }
      const late = new TestClock();
      const stopped = open(work, { environment, clock: late }).call(method, fields);
      await waitForGit();
      late.advance(limit);
      expect(await failure(stopped), method).toEqual({ code: errorCode.timedOut, message });
      rmSync(started);
    }
  });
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

test.each(["create", "clear"])(
  "GitHub timeouts before push keep the failed step: %s",
  async (step) => {
    write(repo, "file", "hello");
    commitAll(env, repo);
    const { writer, target } = open();
    const gh = standIn(root);
    const params = { target, owner: "sam", name: "garden", private: true };
    if (step === "clear") {
      const progress = creationProgress(root, join(repo, ".git"), params);
      progress.save("R_1");
      gh.answer(
        { code: 1 },
        {
          "repos/sam/garden": {
            json: {
              owner: { login: "sam" },
              name: "garden",
              private: true,
              node_id: "R_1",
              description: progress.marker,
            },
          },
          "PATCH repos/sam/garden": { wait: "forever", json: {} },
        },
      );
    } else {
      gh.answer(
        { code: 1 },
        {
          RepositoryOwners: {
            json: {
              data: {
                viewer: {
                  login: "sam",
                  organizations: { nodes: [], pageInfo: { hasNextPage: false } },
                },
              },
            },
          },
          "user/repos": { wait: "forever", json: {} },
        },
      );
    }
    const result = failure(
      writer.putOnGitHub(params, { github: gh.forge, dataDir: root, request: gh.request }),
    );
    await gh.waitFor(2);
    gh.clock.advance(30000);
    const error = await result;
    expect(error.code).toBe(errorCode.timedOut);
    expect(error.message).toContain("GitHub did not answer within 30 seconds.");
    if (step === "clear") expect(error.message).toContain("Created sam/garden. Could not clear");
    expect(error.message).not.toContain("push");
  },
);

test.each(["stage", "unstage"] as const)("a stale publish cannot %s files", async (action) => {
  const scene = open();
  write(repo, "mine", "work");
  if (action === "unstage") await scene.stage({ all: true });
  await expect(
    scene[action]({
      all: true,
      expected: { root: repo, branch: "elsewhere", head: "a".repeat(40) },
    }),
  ).rejects.toMatchObject({ code: "git_failed" });
});

import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  errorCode,
  methods,
  type MethodName,
  type Params,
  type Result,
  type WorktreeBase,
} from "@whaleshark/protocol";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { Directory } from "./directory.ts";
import { Sessions } from "./sessions.ts";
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
import type { Call } from "./methods.ts";
import {
  fingerprintKeptMs,
  maxKeptFingerprints,
  SessionWorktrees,
  uncheckedRemovalMessage,
  worktreeStartsBusyMessage,
} from "./session-worktrees.ts";
import { memoryDatabase, setupHandlers } from "./test-connection.ts";
import { TestClock, testAdapter } from "./test-sessions.ts";
import { sessionTools } from "./tools/session-tools.ts";
import type { ToolCallsOptions } from "./tools/calls.ts";
import type { SessionClock } from "./timeline.ts";
import {
  markFile,
  presenceLimitMs,
  systemPresenceFiles,
  type PresenceFiles,
} from "./worktree-presence.ts";
import {
  killListed,
  steppedGit as gitSteps,
  waitForStep,
  watchedClock,
} from "./worktree-test-support.ts";
import { submodulesMessage } from "./worktrees.ts";

vi.setConfig({ testTimeout: 120_000 });

let root: string;
let env: GitEnvironment;
let repo: string;
let dataDir: string;
let pids: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "ws-")));
  env = { ...testGitEnvironment(root), GIT_CONFIG_GLOBAL: join(root, "home", ".gitconfig") };
  repo = join(root, "repo");
  dataDir = join(root, "data");
  pids = join(root, "pids");
  mkdirSync(pids);
  initRepository(env, repo);
  write(repo, ".gitignore", ".env\n");
  write(repo, "a.txt", "one\n");
  commitAll(env, repo, "first");
  write(repo, ".env", "SECRET=1\n");
});

afterEach(() => {
  killListed(pids);
  rmSync(root, { recursive: true, force: true });
});

interface SceneOptions {
  db?: DatabaseSync;
  environment?: GitEnvironment;
  clock?: SessionClock;
  maxSessions?: number;
  presenceFiles?: PresenceFiles;
}

async function open(options: SceneOptions = {}) {
  const db = options.db ?? memoryDatabase();
  const directory = new Directory();
  const clock = options.clock ?? new TestClock();
  const logs: string[] = [];
  const failed: unknown[] = [];
  const agent = testAdapter("test");
  const current = { environment: options.environment ?? env };
  let toolOptions!: Omit<ToolCallsOptions, "log">;
  const handlers = setupHandlers({
    onTools: (tools) => {
      toolOptions = tools;
    },
    db,
    directory,
    dataDir,
    home: join(root, "home"),
    adapters: [agent.adapter],
    log: (line) => logs.push(line),
    fail: (error) => failed.push(error),
    sessionClock: clock,
    environment: () => Promise.resolve(current.environment),
    ...(options.maxSessions === undefined ? {} : { maxSessions: options.maxSessions }),
    ...(options.presenceFiles ? { presenceFiles: options.presenceFiles } : {}),
  });
  const call = async <M extends MethodName>(method: M, params: Params<M>): Promise<Result<M>> => {
    const handler = handlers[method] as (params: unknown, call: Call) => Promise<Result<M>>;
    return handler(methods[method].params.parse(params), {} as Call);
  };
  const add = async (path: string) => {
    const { project } = await call("projects.add", { path: realpathSync(path) });
    await call("projects.setTrust", { project: project.id, trust: "trusted" });
    return project.id;
  };
  const existing = db.prepare("SELECT id FROM projects WHERE path = ?").get(repo) as
    | { id: string }
    | undefined;
  const project = existing?.id ?? (await add(repo));
  const start = async (
    worktree: { base?: WorktreeBase; branch?: string; hint?: string } = {},
    other: string = project,
  ) => {
    const { session } = await call("sessions.start", {
      project: other,
      agent: "test",
      worktree: { base: { kind: "current" }, ...worktree },
    });
    return session.id;
  };
  const data = async (id: string) => {
    const [entity] = (await call("sessions.get", { sessions: [id] })).sessions;
    if (entity === undefined) throw new Error(`No session ${id}`);
    return entity.data;
  };
  const details = (id: string) => call("sessions.worktree", { session: id });
  const turnDone = async (id: string, text = "go") => {
    const before = agent.opened.flatMap((opened) => opened.turns).length;
    await call("sessions.send", { session: id, text });
    await vi.waitFor(() =>
      expect(agent.opened.flatMap((opened) => opened.turns)).toHaveLength(before + 1),
    );
    agent.report({ type: "turn-ended", outcome: "done" });
    await vi.waitFor(async () => expect((await data(id)).state).toBe("done"));
  };
  const checkThenRemove = async (id: string, deleteUnpushedBranch?: boolean) => {
    const { fingerprint } = await call("worktrees.check", { session: id });
    return call("worktrees.remove", {
      session: id,
      fingerprint,
      ...(deleteUnpushedBranch === undefined ? {} : { deleteUnpushedBranch }),
    });
  };
  return {
    db,
    directory,
    clock,
    logs,
    failed,
    agent,
    call,
    toolOptions,
    add,
    project,
    start,
    data,
    details,
    turnDone,
    checkThenRemove,
    setEnvironment: (environment: GitEnvironment) => (current.environment = environment),
  };
}

type Scene = Awaited<ReturnType<typeof open>>;

async function failure(promise: Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof MethodError) return { code: error.code, message: error.message };
    throw error;
  }
  throw new Error("The call did not fail");
}

function steppedGit(words: readonly string[]) {
  return gitSteps({ root, env, pids }, words);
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

function rows(scene: Scene, table: "sessions" | "worktrees"): Record<string, unknown>[] {
  return scene.db.prepare(`SELECT * FROM ${table}`).all();
}

function worktreeRow(scene: Scene, session: string) {
  return scene.db
    .prepare(
      "SELECT w.state, w.session_id, w.removed FROM worktrees w JOIN sessions s ON s.worktree_id = w.id WHERE s.id = ?",
    )
    .get(session);
}

function worktreeId(scene: Scene, session: string): string {
  const row = scene.db.prepare("SELECT worktree_id FROM sessions WHERE id = ?").get(session) as
    | { worktree_id: string }
    | undefined;
  return row?.worktree_id ?? "";
}

function madeFolders(): string[] {
  const base = join(dataDir, "worktrees");
  if (!existsSync(base)) return [];
  return readdirSync(base).flatMap((name) => readdirSync(join(base, name)));
}

function expectNothingLeft(scene: Scene, branchesBefore: readonly string[]): void {
  expect(rows(scene, "worktrees")).toEqual([]);
  expect(rows(scene, "sessions")).toEqual([]);
  expect(worktreeList()).toEqual([repo]);
  expect(branches()).toEqual(branchesBefore);
  expect(madeFolders()).toEqual([]);
}

function remoteWithClone(): string {
  const remote = join(root, "remote.git");
  git(env, root, "init", "-q", "--bare", remote);
  git(env, repo, "remote", "add", "origin", remote);
  git(env, repo, "push", "-q", "-u", "origin", "main");
  return remote;
}

function storeCreating(
  scene: Scene,
  fields: { folder: string; branch: string; commit: string },
): string {
  const id = randomUUID();
  scene.db
    .prepare(
      "INSERT INTO worktrees (id, project_id, session_id, repository, folder, session_folder, branch, base, base_commit, state, created, removed) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, 'creating', 1, NULL)",
    )
    .run(
      id,
      scene.project,
      realpathSync(join(repo, ".git")),
      fields.folder,
      fields.folder,
      fields.branch,
      JSON.stringify({ kind: "current" }),
      fields.commit,
    );
  return id;
}

/** Leaves a worktree as a start cut off before or after it wrote the worktree's mark does. */
function makeCreating(
  scene: Scene,
  fields: { folder: string; branch: string; commit: string },
  cutOff: "before the mark" | "after the mark" = "after the mark",
): string {
  const id = storeCreating(scene, fields);
  const { folder, branch, commit } = fields;
  const reason = `Whaleshark is making the worktree ${id}`;
  git(
    env,
    repo,
    "worktree",
    "add",
    "-q",
    "--lock",
    "--reason",
    reason,
    "-b",
    branch,
    folder,
    commit,
  );
  if (cutOff === "after the mark") {
    writeFileSync(join(repo, ".git", "worktrees", basename(folder), markFile), id);
    git(env, repo, "worktree", "unlock", folder);
  }
  return id;
}

function hook(name: string, script: string): void {
  const hooks = join(repo, ".git", "hooks");
  mkdirSync(hooks, { recursive: true });
  writeFileSync(join(hooks, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
}

describe("starting a session in a new worktree", () => {
  test.each([
    ["model", "--version"],
    ["--version", "--show-toplevel"],
    ["--show-toplevel", "--git-common-dir"],
    ["--git-common-dir", "rev-parse -q --verify"],
    ["rev-parse -q --verify", "remote"],
    ["rev-parse -q --verify", "check-ref-format", undefined, "topic"],
    ["check-ref-format", "refs/heads/topic^{commit}", undefined, "topic"],
    ["refs/heads/topic^{commit}", "branch --no-track", undefined, "topic"],
    ["remote", "for-each-ref"],
    ["for-each-ref", "branch --no-track"],
    ["branch --no-track", "worktree add"],
    ["branch --no-track", "worktree add", "ws/check"],
    ["worktree add", "worktree unlock"],
    ["worktree unlock", "ls-files --others"],
    ["ls-files --others", "copying ignored files"],
  ])(
    "a start cancelled during %s skips %s and leaves the project alone %#",
    async (step, next, competingBranch?: string, branch?: string) => {
      const copying = step === "ls-files --others";
      const steps = steppedGit(copying ? [step, "worktree remove"] : [step]);
      const scene = await open(step === "model" ? {} : { environment: steps.environment });
      const { session } = await scene.call("sessions.start", {
        project: scene.project,
        agent: "test",
      });
      const controller = new AbortController();
      let release!: () => void;
      if (step === "model")
        scene.agent.listing.hold = new Promise<void>((resolve) => {
          release = resolve;
        });
      const tool = sessionTools.find((entry) => entry.name === "session_start")!;
      const pending = tool.run({
        session: session.id,
        input: tool.input.parse({ text: "Check", worktree: true, model: "large", branch }),
        signal: controller.signal,
        sessions: scene.toolOptions.sessions(),
        conversation: scene.toolOptions.conversation?.(),
        now: () => scene.clock.now(),
        load: () => {},
      });
      if (step === "model") await vi.waitFor(() => expect(scene.agent.listings).toHaveLength(1));
      else await waitForStep(steps, step);
      if (competingBranch) git(env, repo, "branch", competingBranch);
      controller.abort();
      if (step === "model") release();
      else steps.open(step);
      if (copying) {
        await waitForStep(steps, "worktree remove");
        const folder = String(rows(scene, "worktrees")[0]!.folder);
        expect(existsSync(join(folder, ".env"))).toBe(false);
        steps.open("worktree remove");
      }
      expect(await pending).toMatchObject({ error: expect.stringMatching(/^cancelled: /) });
      if (!copying) expect(steps.calls().some((line) => line.includes(next))).toBe(false);
      expect(scene.logs.filter((line) => line.startsWith("Worktree create"))).toHaveLength(
        step === "model" ? 0 : 1,
      );
      expect(rows(scene, "sessions")).toHaveLength(1);
      expect(rows(scene, "worktrees")).toEqual([]);
      expect(branches()).toEqual(competingBranch ? ["main", competingBranch] : ["main"]);
      expect(worktreeList()).toEqual([repo]);
      expect(scene.agent.opened).toHaveLength(0);
      expect(scene.failed).toEqual([]);
    },
  );

  test("an agent supplies a local base and a branch through the same start, and a duplicate fails without a session", async () => {
    git(env, repo, "branch", "develop");
    const scene = await open();
    const caller = await scene.start({ branch: "mine" });
    const tool = sessionTools.find((entry) => entry.name === "session_start")!;
    const input = tool.input.parse({
      text: "Test the branch",
      worktree: true,
      branch: "topic",
      baseBranch: "develop",
    });
    const launch = (args = input) =>
      tool.run({
        session: caller,
        input: args,
        signal: new AbortController().signal,
        sessions: scene.toolOptions.sessions(),
        conversation: scene.toolOptions.conversation?.(),
        now: () => scene.clock.now(),
        load: () => {},
      });
    const result = await launch();
    if ("error" in result) throw new Error(result.error);
    const { session } = JSON.parse(result.text) as { session: { id: string } };
    const details = await scene.details(session.id);
    expect(details).toMatchObject({
      branch: "topic",
      base: { given: { kind: "local", branch: "develop" } },
    });
    expect(await scene.data(session.id)).toMatchObject({ startedBy: caller });
    await vi.waitFor(() =>
      expect(scene.agent.opened[0]?.options.folder).toBe(details.sessionFolder),
    );
    expect(scene.agent.last().turns).toEqual(["Test the branch"]);
    const duplicate = await launch();
    expect(duplicate).toMatchObject({ error: expect.stringMatching(/^branch_exists: /) });
    expect(JSON.stringify(duplicate)).not.toContain("topic");
    const invalid = await launch(
      tool.input.parse({ text: "go", worktree: true, branch: "folder/..private" }),
    );
    expect(invalid).toMatchObject({ error: expect.stringMatching(/^invalid_branch: /) });
    expect(JSON.stringify(invalid)).not.toContain("folder/..private");
    const absent = await launch(
      tool.input.parse({ text: "go", worktree: true, baseBranch: "folder/private" }),
    );
    expect(absent).toMatchObject({ error: expect.stringMatching(/^not_found: /) });
    expect(JSON.stringify(absent)).not.toContain("folder/private");
    expect(scene.db.prepare("SELECT count(*) AS n FROM sessions").get()?.n).toBe(2);
    expect(scene.failed).toEqual([]);
  });

  test("each kind of base gives a worktree the agent runs in, with the ignored files copied", async () => {
    remoteWithClone();
    git(env, repo, "branch", "develop");
    git(env, repo, "checkout", "-q", "develop");
    write(repo, "d.txt", "develop\n");
    commitAll(env, repo, "on develop");
    git(env, repo, "checkout", "-q", "main");
    const scene = await open();
    const bases: [WorktreeBase, string][] = [
      [{ kind: "current" }, head(repo, "main")],
      [{ kind: "local", branch: "develop" }, head(repo, "develop")],
      [{ kind: "remote", remote: "origin", branch: "main", fetch: true }, head(repo, "main")],
    ];
    const started: string[] = [];
    for (const [index, [base, commit]] of bases.entries()) {
      const { session, copied } = await scene.call("sessions.start", {
        project: scene.project,
        agent: "test",
        worktree: { base, hint: `Kind ${index}` },
      });
      started.push(session.id);
      expect(copied).toEqual({ files: 1, bytes: 9, skipped: [], skippedCount: 0, limit: null });
      const details = await scene.details(session.id);
      expect(details).toEqual({
        folder: details.sessionFolder,
        sessionFolder: details.folder,
        branch: `ws/kind-${index}`,
        base: { given: base, commit },
        state: "ready",
        created: scene.clock.now(),
      });
      expect(details.folder.startsWith(join(dataDir, "worktrees"))).toBe(true);
      expect(head(details.folder)).toBe(commit);
      expect(readFileSync(join(details.sessionFolder, ".env"), "utf8")).toBe("SECRET=1\n");
      expect((await scene.data(session.id)).worktree).toEqual({
        branch: `ws/kind-${index}`,
        state: "ready",
      });
      expect(worktreeRow(scene, session.id)).toEqual({
        state: "ready",
        session_id: session.id,
        removed: null,
      });
      await scene.turnDone(session.id);
      expect(scene.agent.last().options.folder).toBe(details.sessionFolder);
    }
    expect(scene.logs).toContain(
      `Started session ${started[0]} in a new worktree on the branch "ws/kind-0"`,
    );
  });

  test("a project in a subfolder of its repository works in the same subfolder of the worktree", async () => {
    write(repo, "app/b.txt", "b\n");
    commitAll(env, repo, "app");
    const scene = await open();
    const app = await scene.add(join(repo, "app"));
    const id = await scene.start({ hint: "In app" }, app);
    const details = await scene.details(id);
    expect(details.sessionFolder).toBe(join(details.folder, "app"));
    await scene.turnDone(id);
    expect(scene.agent.last().options.folder).toBe(details.sessionFolder);
  });

  test("the worktree's record is written before worktree add runs, and the session with it after", async () => {
    const steps = steppedGit(["add"]);
    const scene = await open({ environment: steps.environment });
    const starting = scene.start({ hint: "Held" });
    await waitForStep(steps, "add");
    expect(rows(scene, "worktrees")).toMatchObject([
      { state: "creating", session_id: null, branch: "ws/held", base_commit: head(repo) },
    ]);
    expect(rows(scene, "sessions")).toEqual([]);
    steps.open("add");
    const id = await starting;
    expect(worktreeRow(scene, id)).toEqual({ state: "ready", session_id: id, removed: null });
  });

  test("a failed creation fails with the worktree module's error and leaves nothing behind", async () => {
    const plain = join(root, "plain");
    mkdirSync(plain);
    const scene = await open();
    const outside = await scene.add(plain);
    const before = branches();
    const cases: [() => Promise<unknown>, string][] = [
      [() => scene.start({}, outside), errorCode.notARepository],
      [() => scene.start({ branch: "main" }), errorCode.branchExists],
      [() => scene.start({ branch: "bad..name" }), errorCode.invalidBranch],
      [() => scene.start({ base: { kind: "local", branch: "nowhere" } }), errorCode.notFound],
      [
        () => scene.start({ base: { kind: "remote", remote: "nowhere", branch: "main" } }),
        errorCode.notFound,
      ],
    ];
    for (const [starting, code] of cases) {
      expect((await failure(starting())).code).toBe(code);
      expectNothingLeft(scene, before);
    }
    git(env, repo, "remote", "add", "origin", join(root, "no-such-remote.git"));
    expect(
      (await failure(scene.start({ base: { kind: "remote", remote: "origin", branch: "main" } })))
        .code,
    ).toBe(errorCode.fetchFailed);
    expectNothingLeft(scene, before);
    expect(scene.failed).toEqual([]);
  });

  test("a worktree add that fails after the record was written leaves nothing behind", async () => {
    const bin = join(root, "bin");
    writeGitWrapper(
      bin,
      env,
      `case " $* " in *" worktree add "*) echo 'fatal: refused by the test' >&2; exit 128;; esac`,
    );
    const scene = await open({ environment: { ...env, PATH: pathWith(env, bin) } });
    expect(await failure(scene.start({ hint: "Refused" }))).toEqual({
      code: errorCode.gitFailed,
      message: "fatal: refused by the test",
    });
    expectNothingLeft(scene, ["main"]);
  });

  test("a record that cannot be written stops the creation before worktree add", async () => {
    const steps = steppedGit([]);
    const scene = await open({ environment: steps.environment });
    scene.db.exec(
      "CREATE TEMP TRIGGER refuse BEFORE INSERT ON worktrees BEGIN SELECT RAISE(ABORT, 'refused'); END",
    );
    await expect(scene.start({ hint: "Unwritten" })).rejects.toThrow("refused");
    expect(steps.calls().filter((line) => line.startsWith("worktree add"))).toEqual([]);
    expectNothingLeft(scene, ["main"]);
  });

  test("a session that cannot be inserted rolls back the worktree, and the error escalates", async () => {
    const scene = await open();
    scene.db.exec(
      "CREATE TEMP TRIGGER refuse BEFORE INSERT ON sessions BEGIN SELECT RAISE(ABORT, 'refused'); END",
    );
    await expect(scene.start({ hint: "Uninserted" })).rejects.toThrow("refused");
    expect(scene.failed).toHaveLength(1);
    expect(String(scene.failed[0])).toContain("refused");
    expectNothingLeft(scene, ["main"]);
  });

  test.each([
    { hint: "Fix login", names: ["ws/fix-login", "ws/fix-login-2"] },
    { hint: undefined, names: ["ws/session", "ws/session-2"] },
  ])(
    "two starts at once with the hint $hint make two worktrees on two branches",
    async ({ hint, names }) => {
      const scene = await open();
      const wanted = hint === undefined ? {} : { hint };
      const ids = await Promise.all([scene.start(wanted), scene.start(wanted)]);
      const made = await Promise.all(ids.map((id) => scene.details(id)));
      expect(made.map((details) => details.branch).sort()).toEqual(names);
      expect(made[0]?.folder).not.toBe(made[1]?.folder);
      expect(worktreeList().sort()).toEqual(
        [repo, ...made.map((details) => details.folder)].sort(),
      );
    },
  );

  test("a start that fails beside another with the same hint leaves the other's worktree alone", async () => {
    hook("post-checkout", `mkdir '${join(root, "failed-once")}' 2>/dev/null && exit 3\nexit 0`);
    const scene = await open();
    const [first, second] = await Promise.allSettled([
      scene.start({ hint: "Fix login" }),
      scene.start({ hint: "Fix login" }),
    ]);
    const [failed, started] =
      first.status === "rejected" ? [first, second] : ([second, first] as const);
    expect(failed).toMatchObject({ status: "rejected", reason: { code: errorCode.gitFailed } });
    if (started.status !== "fulfilled") throw new Error("Both starts failed");
    const { folder, branch, state } = await scene.details(started.value);
    expect({ branch, state }).toEqual({ branch: "ws/fix-login", state: "ready" });
    expect(worktreeList()).toEqual([repo, folder]);
    expect(branches()).toEqual(["main", "ws/fix-login"]);
    expect(rows(scene, "worktrees")).toHaveLength(1);
    await scene.turnDone(started.value);
  });

  test("two repositories of the same name, starting at once with the same hint, get two folders", async () => {
    const twin = join(root, "twin", "repo");
    initRepository(env, twin);
    write(twin, "t.txt", "t\n");
    commitAll(env, twin, "twin");
    const steps = steppedGit(["worktree add"]);
    const scene = await open({ environment: steps.environment });
    const other = await scene.add(twin);
    const starting = [scene.start({ hint: "Same" }), scene.start({ hint: "Same" }, other)];
    await waitForStep(steps, "worktree add", 2);
    steps.open("worktree add");
    const made = await Promise.all((await Promise.all(starting)).map((id) => scene.details(id)));
    expect(made.map(({ folder }) => basename(folder)).sort()).toEqual(["ws-same", "ws-same-2"]);
  });

  test("a failed start whose worktree could not be removed keeps its names until a later start-up removes it", async () => {
    hook("post-checkout", `mkdir '${join(root, "failed-once")}' 2>/dev/null && exit 3\nexit 0`);
    const bin = join(root, "bin");
    writeGitWrapper(
      bin,
      env,
      `case " $* " in *" update-ref "*) echo 'fatal: refused by the test' >&2; exit 128;; esac`,
    );
    const first = await open({ environment: { ...env, PATH: pathWith(env, bin) } });
    expect((await failure(first.start({ hint: "Stuck" }))).code).toBe(errorCode.gitFailed);
    expect(rows(first, "worktrees")).toMatchObject([{ state: "creating", branch: "ws/stuck" }]);
    git(env, repo, "branch", "-D", "ws/stuck");
    expect((await first.details(await first.start({ hint: "Stuck" }))).branch).toBe("ws/stuck-2");
    expect(await failure(first.start({ branch: "ws/stuck" }))).toEqual({
      code: errorCode.branchExists,
      message: "The branch ws/stuck belongs to another session's worktree.",
    });
    const scene = await open({ db: first.db });
    await vi.waitFor(() => expect(rows(scene, "worktrees")).toMatchObject([{ state: "ready" }]));
    expect((await scene.details(await scene.start({ hint: "Stuck" }))).branch).toBe("ws/stuck");
  });

  test("no two records that are not removed hold one folder, or one branch of a repository", async () => {
    const scene = await open();
    const commit = head(repo);
    const place = (name: string) => join(root, name);
    const first = storeCreating(scene, { folder: place("one"), branch: "ws/one", commit });
    expect(() => storeCreating(scene, { folder: place("one"), branch: "ws/two", commit })).toThrow(
      "UNIQUE",
    );
    expect(() => storeCreating(scene, { folder: place("two"), branch: "ws/one", commit })).toThrow(
      "UNIQUE",
    );
    scene.db.prepare("UPDATE worktrees SET state = 'removed' WHERE id = ?").run(first);
    storeCreating(scene, { folder: place("one"), branch: "ws/one", commit });
  });

  test("a branch name holding a NUL gives invalid_branch and makes nothing", async () => {
    const scene = await open();
    expect((await failure(scene.start({ branch: "nul\0here" }))).code).toBe(
      errorCode.invalidBranch,
    );
    expectNothingLeft(scene, ["main"]);
  });

  test("a fifth start while four make their worktrees fails with git_busy, and makes nothing", async () => {
    const steps = steppedGit(["add"]);
    const watched = watchedClock();
    const scene = await open({ environment: steps.environment, clock: watched.watched });
    const starting = [1, 2, 3, 4].map((n) => scene.start({ hint: `Start ${n}` }));
    await waitForStep(steps, "add");
    await vi.waitFor(() => expect(watched.waiting()).toBe(3));
    expect(await failure(scene.start({ hint: "Fifth" }))).toEqual({
      code: errorCode.gitBusy,
      message: worktreeStartsBusyMessage,
    });
    expect(rows(scene, "worktrees")).toHaveLength(1);
    steps.open("add");
    await Promise.all(starting);
    await scene.start({ hint: "Fifth" });
    expect(rows(scene, "sessions")).toHaveLength(5);
  });

  test("a start holds a place under the limit on sessions while it makes its worktree", async () => {
    const steps = steppedGit(["add"]);
    const scene = await open({ environment: steps.environment, maxSessions: 2 });
    const plain = async () =>
      (await scene.call("sessions.start", { project: scene.project, agent: "test" })).session.id;
    const archived = await plain();
    await scene.call("sessions.archive", { session: archived, archived: true });
    const first = await plain();
    const starting = scene.start({ hint: "Held" });
    await waitForStep(steps, "add");
    const full = errorCode.tooManySessions;
    expect((await failure(plain())).code).toBe(full);
    expect((await failure(scene.start({ hint: "Another" }))).code).toBe(full);
    expect(
      (await failure(scene.call("sessions.archive", { session: archived, archived: false }))).code,
    ).toBe(full);
    expect(
      (await failure(scene.call("sessions.send", { session: archived, text: "go" }))).code,
    ).toBe(full);
    expect(rows(scene, "worktrees")).toHaveLength(1);
    steps.open("add");
    await starting;
    expect((await failure(plain())).code).toBe(full);
    await scene.call("sessions.archive", { session: first, archived: true });
    await plain();
  });

  test("a start with no room makes nothing", async () => {
    const scene = await open({ maxSessions: 1 });
    await scene.call("sessions.start", { project: scene.project, agent: "test" });
    expect((await failure(scene.start({ hint: "No room" }))).code).toBe(errorCode.tooManySessions);
    expect(rows(scene, "worktrees")).toEqual([]);
    expect(worktreeList()).toEqual([repo]);
    expect(branches()).toEqual(["main"]);
  });
});

function missingError(folder: string) {
  return {
    code: errorCode.worktreeMissing,
    message: `This session's worktree is gone: ${folder}. Remove it to clear Git's record of it, or start a new session`,
  };
}

const removedError = {
  code: errorCode.worktreeRemoved,
  message: "This session's worktree was removed. Start a new session to keep working",
};

function folderCalls(scene: Scene, session: string): (() => Promise<unknown>)[] {
  const target = { session };
  return [
    () => scene.call("git.status", { target }),
    () => scene.call("git.diff", { target, path: "a.txt", side: "unstaged" }),
    () => scene.call("git.stage", { target, all: true }),
    () => scene.call("git.commit", { target, message: "x" }),
    () => scene.call("files.list", { target }),
    () => scene.call("files.read", { target, path: "a.txt" }),
    () => scene.call("files.find", { target, query: "a" }),
  ];
}

describe("the working folder of a session in a worktree", () => {
  test("Git and file methods work in the session's folder, and the project's stay in its own", async () => {
    const scene = await open();
    const id = await scene.start({ hint: "Target" });
    const { sessionFolder, branch } = await scene.details(id);
    write(sessionFolder, "new.txt", "new\n");
    const session = { session: id };
    const project = { project: scene.project };
    expect(await scene.call("git.status", { target: session })).toMatchObject({
      folder: sessionFolder,
      repository: {
        root: sessionFolder,
        branch,
        entries: [{ kind: "untracked", path: "new.txt" }],
      },
    });
    expect(await scene.call("git.status", { target: project })).toMatchObject({
      folder: repo,
      repository: { root: repo, branch: "main", entries: [] },
    });
    const listed = async (target: typeof session | typeof project) =>
      (await scene.call("files.list", { target })).entries.map((entry) => entry.name);
    expect(await listed(session)).toContain("new.txt");
    expect(await listed(project)).not.toContain("new.txt");
    expect((await scene.call("files.read", { target: session, path: "new.txt" })).content).toEqual({
      kind: "text",
      text: "new\n",
    });
    expect((await scene.call("files.find", { target: session, query: "new" })).paths).toEqual([
      "new.txt",
    ]);
    expect((await scene.call("files.find", { target: project, query: "new" })).paths).toEqual([]);
    await scene.call("git.stage", { target: session, all: true });
    const { commit } = await scene.call("git.commit", {
      target: session,
      message: "In the worktree",
    });
    expect(head(repo, branch)).toBe(commit);
    expect(head(repo, "main")).not.toBe(commit);
  });

  test("a session whose worktree is missing fails with worktree_missing, and one removed with worktree_removed", async () => {
    const scene = await open();
    const id = await scene.start({ hint: "Gone" });
    const { folder } = await scene.details(id);
    renameSync(folder, `${folder}-away`);
    expect(await failure(scene.call("sessions.send", { session: id, text: "go" }))).toEqual(
      missingError(folder),
    );
    for (const call of folderCalls(scene, id)) {
      expect(await failure(call())).toEqual(missingError(folder));
    }
    renameSync(`${folder}-away`, folder);
    expect((await scene.checkThenRemove(id)).removed).toBe(true);
    for (const call of folderCalls(scene, id)) expect(await failure(call())).toEqual(removedError);
  });

  test("a folder name cut to 200 characters in the missing message", async () => {
    const scene = await open();
    await scene.call("settings.update", { worktreeFolder: join(root, "w".repeat(200)) });
    const id = await scene.start({ hint: "Long" });
    const { folder } = await scene.details(id);
    expect(folder.length).toBeGreaterThan(200);
    rmSync(folder, { recursive: true });
    expect(await failure(scene.call("sessions.send", { session: id, text: "go" }))).toEqual(
      missingError(folder.slice(0, 200)),
    );
  });

  test("a link put in place of the session's folder is not followed", async () => {
    const scene = await open();
    const id = await scene.start({ hint: "Linked" });
    const { folder } = await scene.details(id);
    renameSync(folder, `${folder}-real`);
    symlinkSync(`${folder}-real`, folder);
    const gone = { code: errorCode.notFound, message: "The working folder no longer exists." };
    for (const call of folderCalls(scene, id)) expect(await failure(call())).toEqual(gone);
  });

  test("two sessions in two worktrees of one repository commit at the same moment", async () => {
    const steps = steppedGit(["commit"]);
    const scene = await open({ environment: steps.environment });
    const made = [];
    for (const hint of ["One", "Two"]) {
      const id = await scene.start({ hint });
      const { folder } = await scene.details(id);
      write(folder, `${hint}.txt`, `${hint}\n`);
      await scene.call("git.stage", { target: { session: id }, all: true });
      made.push({ id, folder, hint });
    }
    const committing = made.map(({ id, hint }) =>
      scene.call("git.commit", { target: { session: id }, message: hint }),
    );
    await waitForStep(steps, "commit", 2);
    steps.open("commit");
    await Promise.all(committing);
    for (const { folder, hint } of made) {
      expect(git(env, folder, "log", "-1", "--name-only", "--format=%s").split("\n")).toEqual([
        hint,
        "",
        `${hint}.txt`,
        "",
      ]);
      expect(head(folder, "HEAD~1")).toBe(head(repo));
      expect(git(env, folder, "status", "--porcelain")).toBe("");
    }
  });

  test("a removal waits for a commit that holds the worktree, and fails with git_busy leaving it as it was", async () => {
    const steps = steppedGit(["commit"]);
    const scene = await open({ environment: steps.environment });
    const id = await scene.start({ hint: "Busy" });
    const { folder } = await scene.details(id);
    await scene.turnDone(id);
    write(folder, "b.txt", "b\n");
    await scene.call("git.stage", { target: { session: id }, all: true });
    const committing = scene.call("git.commit", { target: { session: id }, message: "held" });
    await waitForStep(steps, "commit");
    const { fingerprint } = await scene.call("worktrees.check", { session: id });
    expect((await failure(scene.call("worktrees.remove", { session: id, fingerprint }))).code).toBe(
      errorCode.gitBusy,
    );
    expect(worktreeRow(scene, id)).toMatchObject({ state: "ready", removed: null });
    expect((await scene.data(id)).worktree?.state).toBe("ready");
    expect(existsSync(folder)).toBe(true);
    expect(scene.agent.last().closes).toBe(0);
    steps.open("commit");
    await committing;
    await scene.turnDone(id, "again");
  });
});

describe("worktrees at start-up", () => {
  test("a start cut off after its record was written is rolled back at the next start-up", async () => {
    const first = await open();
    const base = head(repo);
    const made = join(root, "made");
    const unmarked = join(root, "unmarked");
    const moved = join(root, "moved");
    const records = [
      makeCreating(first, { folder: made, branch: "ws/made", commit: base }),
      makeCreating(
        first,
        { folder: unmarked, branch: "ws/unmarked", commit: base },
        "before the mark",
      ),
      makeCreating(first, { folder: moved, branch: "ws/moved", commit: base }),
    ];
    write(moved, "m.txt", "m\n");
    commitAll(env, moved, "moved on");
    const decoy = join(root, "decoy");
    mkdirSync(decoy);
    write(decoy, "keep.txt", "keep\n");
    records.push(
      storeCreating(first, { folder: join(root, "never"), branch: "ws/never", commit: base }),
      storeCreating(first, { folder: decoy, branch: "ws/decoy", commit: base }),
    );
    const scene = await open({ db: first.db });
    await vi.waitFor(() => expect(rows(scene, "worktrees")).toEqual([]));
    expect(worktreeList()).toEqual([repo]);
    expect(branches()).toEqual(["main", "ws/moved"]);
    expect(existsSync(made)).toBe(false);
    expect(existsSync(unmarked)).toBe(false);
    expect(existsSync(moved)).toBe(false);
    expect(readFileSync(join(decoy, "keep.txt"), "utf8")).toBe("keep\n");
    for (const record of records) {
      expect(scene.logs).toContain(
        `Rolled back the worktree ${record} that a start left unfinished`,
      );
    }
    expect(scene.logs.filter((line) => line.includes(root))).toEqual([]);
  });

  test("a roll-back that fails at start-up is tried again at the next", async () => {
    const first = await open();
    const made = join(root, "made");
    const record = makeCreating(first, { folder: made, branch: "ws/made", commit: head(repo) });
    const failing = await open({ db: first.db, environment: { ...env, PATH: join(root, "none") } });
    await vi.waitFor(() =>
      expect(failing.logs).toContain(
        `Could not roll back the worktree ${record}, so it is tried again at the next start: ${errorCode.gitUnavailable}`,
      ),
    );
    expect(rows(failing, "worktrees")).toMatchObject([{ state: "creating" }]);
    expect(existsSync(made)).toBe(true);
    const scene = await open({ db: first.db });
    await vi.waitFor(() => expect(rows(scene, "worktrees")).toEqual([]));
    expect(existsSync(made)).toBe(false);
    expect(branches()).toEqual(["main"]);
  });

  test("a session started while an earlier roll-back still waits keeps its worktree and files when that runs", async () => {
    const first = await open();
    const folder = join(dataDir, "worktrees", "repo", "ws-fix-login");
    const record = storeCreating(first, { folder, branch: "ws/fix-login", commit: head(repo) });
    const away = join(root, "away");
    renameSync(repo, away);
    const second = await open({ db: first.db });
    await vi.waitFor(() =>
      expect(second.logs).toContain(
        `Could not roll back the worktree ${record}, so it is tried again at the next start: ${errorCode.notFound}`,
      ),
    );
    renameSync(away, repo);
    const id = await second.start({ hint: "Fix login" });
    const made = await second.details(id);
    write(made.folder, "work.txt", "work\n");
    const third = await open({ db: first.db });
    await vi.waitFor(() =>
      expect(third.logs).toContain(
        `Rolled back the worktree ${record} that a start left unfinished`,
      ),
    );
    expect(readFileSync(join(made.folder, "work.txt"), "utf8")).toBe("work\n");
    expect(branches()).toEqual(["main", made.branch]);
    expect({ folder: made.folder, branch: made.branch }).toEqual({
      folder: `${folder}-2`,
      branch: "ws/fix-login-2",
    });
    await third.turnDone(id);
  });

  test("a start waits until what earlier starts left is rolled back", async () => {
    const first = await open();
    const commit = head(repo);
    makeCreating(first, { folder: join(root, "left"), branch: "ws/left", commit });
    makeCreating(first, { folder: join(root, "left-too"), branch: "ws/left-too", commit });
    const steps = steppedGit(["update-ref"]);
    const scene = await open({ db: first.db, environment: steps.environment });
    await waitForStep(steps, "update-ref");
    const starting = scene.start({ hint: "After" });
    await scene.call("worktrees.bases", { project: scene.project });
    steps.open("update-ref");
    const made = await scene.details(await starting);
    const changes = steps
      .calls()
      .flatMap((line) => /update-ref|worktree add/.exec(line)?.[0] ?? []);
    expect(changes).toEqual(["update-ref", "update-ref", "worktree add"]);
    expect(worktreeList()).toEqual([repo, made.folder]);
  });

  test("a worktree deleted, moved, removed by Git or pointed elsewhere shows missing after a restart, and one put back shows ready", async () => {
    const first = await open();
    const ids: string[] = [];
    for (const hint of ["deleted", "moved", "pruned", "elsewhere", "kept"]) {
      ids.push(await first.start({ hint }));
    }
    const folders = await Promise.all(ids.map(async (id) => (await first.details(id)).folder));
    const [deleted, moved, pruned, elsewhere] = folders as [string, string, string, string];
    rmSync(deleted, { recursive: true });
    renameSync(moved, `${moved}-away`);
    git(env, repo, "worktree", "remove", "--force", pruned);
    const other = join(root, "other");
    initRepository(env, other);
    write(other, "o.txt", "o\n");
    commitAll(env, other, "other");
    const otherWorktree = join(root, "other-worktree");
    git(env, other, "worktree", "add", "-q", "-b", "o", otherWorktree);
    writeFileSync(join(elsewhere, ".git"), readFileSync(join(otherWorktree, ".git")));
    const scene = await open({ db: first.db });
    await vi.waitFor(async () => {
      const states = await Promise.all(
        ids.map(async (id) => (await scene.data(id)).worktree?.state),
      );
      expect(states).toEqual(["missing", "missing", "missing", "missing", "ready"]);
    });
    for (const [index, folder] of folders.slice(0, 4).entries()) {
      expect(scene.logs).toContain(`The worktree of session ${ids[index]} is gone`);
      expect(scene.logs.filter((line) => line.includes(folder))).toEqual([]);
      expect(worktreeRow(scene, ids[index] ?? "")).toMatchObject({ state: "missing" });
    }
    renameSync(`${moved}-away`, moved);
    await scene.turnDone(ids[1] ?? "");
    expect((await scene.data(ids[1] ?? "")).worktree?.state).toBe("ready");
    expect(scene.logs).toContain(`The worktree of session ${ids[1]} is back`);
    expect(scene.agent.last().options.folder).toBe(moved);
  });
});

describe("sending to a session whose worktree is missing", () => {
  test("a session folder that became a link to another session's is missing, and no agent opens there", async () => {
    write(repo, "app/main.ts", "export {};\n");
    commitAll(env, repo, "app");
    const scene = await open();
    const app = await scene.add(join(repo, "app"));
    const id = await scene.start({ hint: "Linked" }, app);
    const other = await scene.start({ hint: "Other" }, app);
    const { folder, sessionFolder } = await scene.details(id);
    rmSync(sessionFolder, { recursive: true });
    symlinkSync((await scene.details(other)).sessionFolder, sessionFolder);
    for (const call of [
      scene.call("sessions.send", { session: id, text: "go" }),
      scene.call("sessions.compact", { session: id }),
    ]) {
      expect(await failure(call)).toEqual({
        code: errorCode.worktreeMissing,
        message: `This session's worktree is gone: ${folder}. Remove it to clear Git's record of it, or start a new session`,
      });
    }
    expect((await scene.data(id)).worktree?.state).toBe("missing");
    expect(scene.agent.opened).toEqual([]);
    await scene.turnDone(other);
  });

  test("each delivery fails and changes nothing", async () => {
    const scene = await open();
    const id = await scene.start({ hint: "Deliveries" });
    const { folder } = await scene.details(id);
    await scene.turnDone(id);
    await scene.call("sessions.send", { session: id, text: "working" });
    await vi.waitFor(() => expect(scene.agent.last().turns).toHaveLength(2));
    rmSync(folder, { recursive: true });
    const before = await scene.data(id);
    for (const delivery of ["queue", "steer", "start"] as const) {
      expect(
        await failure(scene.call("sessions.send", { session: id, text: "more", delivery })),
      ).toEqual(missingError(folder));
    }
    expect(await failure(scene.call("sessions.compact", { session: id }))).toEqual(
      missingError(folder),
    );
    expect(await scene.data(id)).toEqual({
      ...before,
      worktree: { ...before.worktree, state: "missing" },
    });
    expect(scene.agent.last().turns).toHaveLength(2);
    expect(scene.agent.last().steers).toEqual([]);
    scene.agent.report({ type: "turn-ended", outcome: "done" });
    await vi.waitFor(async () => expect((await scene.data(id)).state).toBe("done"));
    const settled = await scene.data(id);
    expect(settled.unread).toBe(true);
    const snooze = scene.clock.now() + 60_000;
    await scene.call("sessions.snooze", { session: id, until: snooze });
    await scene.call("sessions.archive", { session: id, archived: true });
    const archived = await scene.data(id);
    expect(await failure(scene.call("sessions.send", { session: id, text: "wake" }))).toEqual(
      missingError(folder),
    );
    expect(await scene.data(id)).toEqual(archived);
    expect(archived).toMatchObject({ unread: true, archivedAt: scene.clock.now() });
    expect(scene.agent.opened.flatMap((opened) => opened.turns)).toHaveLength(2);
  });

  test("a queued message waits while the worktree is missing, and runs once it is back", async () => {
    const scene = await open();
    const id = await scene.start({ hint: "Queue" });
    const { folder } = await scene.details(id);
    await scene.call("sessions.send", { session: id, text: "first" });
    await vi.waitFor(() => expect(scene.agent.last().turns).toEqual(["first"]));
    await scene.call("sessions.send", { session: id, text: "queued", delivery: "queue" });
    renameSync(folder, `${folder}-away`);
    scene.agent.report({ type: "turn-ended", outcome: "done" });
    await vi.waitFor(async () => expect((await scene.data(id)).worktree?.state).toBe("missing"));
    expect((await scene.data(id)).queue?.count).toBe(1);
    expect(scene.agent.last().turns).toEqual(["first"]);
    renameSync(`${folder}-away`, folder);
    await scene.call("sessions.send", { session: id, text: "second" });
    await vi.waitFor(() => expect(scene.agent.last().turns).toEqual(["first", "second"]));
    scene.agent.report({ type: "turn-ended", outcome: "done" });
    await vi.waitFor(() => expect(scene.agent.last().turns).toEqual(["first", "second", "queued"]));
    expect((await scene.data(id)).queue?.count).toBe(0);
  });

  test("a check that takes 2 seconds counts the worktree as present", async () => {
    const clock = new TestClock();
    const slow = { on: false, asked: false };
    const presenceFiles: PresenceFiles = {
      ...systemPresenceFiles,
      isFolder: (path) => {
        slow.asked = slow.on;
        return slow.on ? new Promise(() => {}) : systemPresenceFiles.isFolder(path);
      },
    };
    const scene = await open({ clock, presenceFiles });
    const id = await scene.start({ hint: "Slow" });
    const { folder } = await scene.details(id);
    slow.on = true;
    const sending = scene.call("sessions.send", { session: id, text: "go" });
    await vi.waitFor(() => expect(slow.asked).toBe(true));
    clock.advance(presenceLimitMs - 1);
    expect(scene.agent.opened).toEqual([]);
    slow.on = false;
    clock.advance(1);
    await sending;
    expect(scene.logs).toContain(
      `The check of the worktree ${worktreeId(scene, id)} took more than 2 seconds, so it counts as present`,
    );
    expect(scene.logs.filter((line) => line.includes(folder))).toEqual([]);
    await vi.waitFor(() => expect(scene.agent.last().turns).toEqual(["go"]));
  });
});

describe("checking and removing a session's worktree", () => {
  test("a removal after a check removes the worktree and its branch, and the session keeps what needs no worktree", async () => {
    const scene = await open();
    const id = await scene.start({ hint: "Done" });
    const { folder, branch } = await scene.details(id);
    await scene.turnDone(id);
    await scene.call("sessions.send", { session: id, text: "working" });
    await vi.waitFor(() => expect(scene.agent.last().turns).toHaveLength(2));
    await scene.call("sessions.send", { session: id, text: "later", delivery: "queue" });
    const stopping = scene.call("sessions.stop", { session: id });
    scene.agent.report({ type: "turn-ended", outcome: "interrupted" });
    await stopping;
    const check = await scene.call("worktrees.check", { session: id });
    expect(check).toMatchObject({ present: true, branch: { name: branch, delete: true } });
    expect(
      await scene.call("worktrees.remove", { session: id, fingerprint: check.fingerprint }),
    ).toEqual({ removed: true });
    expect(existsSync(folder)).toBe(false);
    expect(worktreeList()).toEqual([repo]);
    expect(branches()).toEqual(["main"]);
    expect(scene.agent.last().closes).toBe(1);
    expect(worktreeRow(scene, id)).toEqual({
      state: "removed",
      session_id: id,
      removed: scene.clock.now(),
    });
    expect((await scene.data(id)).worktree).toEqual({ branch, state: "removed" });
    expect(scene.logs).toContain(`Removed the worktree of session ${id}`);
    expect(scene.logs.filter((line) => line.includes(folder))).toEqual([]);
    const refused = [
      () => scene.call("sessions.send", { session: id, text: "more" }),
      () => scene.call("sessions.send", { session: id, text: "more", delivery: "queue" }),
      () => scene.call("sessions.compact", { session: id }),
      () => scene.call("worktrees.check", { session: id }),
      () => scene.call("worktrees.remove", { session: id, fingerprint: check.fingerprint }),
    ];
    for (const call of refused) expect(await failure(call())).toEqual(removedError);
    const { entries } = await scene.call("sessions.queue", { session: id });
    expect(entries.map((entry) => entry.text)).toEqual(["later"]);
    await scene.call("sessions.unqueue", { session: id, entry: entries[0]?.id ?? "" });
    expect((await scene.call("sessions.queue", { session: id })).entries).toEqual([]);
    await scene.call("sessions.rename", { session: id, title: "Renamed" });
    await scene.call("sessions.pin", { session: id, pinned: true });
    await scene.call("sessions.markRead", { session: id });
    expect(await scene.data(id)).toMatchObject({
      title: "Renamed",
      pinnedAt: scene.clock.now(),
      unread: false,
    });
    expect((await scene.details(id)).state).toBe("removed");
    await scene.call("sessions.archive", { session: id, archived: true });
    expect(await failure(scene.call("worktrees.check", { session: id }))).toEqual(removedError);
    expect((await scene.details(id)).state).toBe("removed");
    expect(scene.agent.opened.flatMap((opened) => opened.turns)).toEqual(["go", "working"]);
  });

  test("an archived session's worktree can be checked and removed", async () => {
    const scene = await open();
    const id = await scene.start({ hint: "Archived" });
    const { folder } = await scene.details(id);
    await scene.call("sessions.archive", { session: id, archived: true });
    expect(await scene.checkThenRemove(id)).toEqual({ removed: true });
    expect(existsSync(folder)).toBe(false);
    expect(await scene.data(id)).toMatchObject({
      archivedAt: scene.clock.now(),
      worktree: { state: "removed" },
    });
  });

  test("a worktree changed since its check is not removed, and the new check's fingerprint removes it", async () => {
    const scene = await open();
    const id = await scene.start({ hint: "Changed" });
    const { folder } = await scene.details(id);
    const { fingerprint } = await scene.call("worktrees.check", { session: id });
    write(folder, "late.txt", "late\n");
    const result = await scene.call("worktrees.remove", { session: id, fingerprint });
    if (result.removed) throw new Error("The changed worktree was removed");
    expect(result.check.untracked).toEqual({ count: 1, paths: ["late.txt"] });
    expect(readFileSync(join(folder, "late.txt"), "utf8")).toBe("late\n");
    expect((await scene.data(id)).worktree?.state).toBe("ready");
    expect(
      await scene.call("worktrees.remove", { session: id, fingerprint: result.check.fingerprint }),
    ).toEqual({ removed: true });
    expect(existsSync(folder)).toBe(false);
  });

  test("a branch with commits found nowhere else is kept, unless the removal asks to delete it", async () => {
    const scene = await open();
    const kept = await scene.start({ hint: "Kept" });
    const deleted = await scene.start({ hint: "Deleted" });
    for (const id of [kept, deleted]) {
      const { folder } = await scene.details(id);
      write(folder, "work.txt", `${id}\n`);
      commitAll(env, folder, "work");
    }
    const tip = head(repo, "ws/kept");
    expect((await scene.call("worktrees.check", { session: kept })).branch.delete).toBe(false);
    expect(await scene.checkThenRemove(kept)).toEqual({ removed: true });
    expect(await scene.checkThenRemove(deleted, true)).toEqual({ removed: true });
    expect(branches()).toEqual(["main", "ws/kept"]);
    expect(head(repo, "ws/kept")).toBe(tip);
  });

  test("a worktree that went missing can still be checked and removed", async () => {
    const scene = await open();
    const id = await scene.start({ hint: "Missing" });
    const { folder } = await scene.details(id);
    rmSync(folder, { recursive: true });
    await failure(scene.call("sessions.send", { session: id, text: "go" }));
    expect((await scene.data(id)).worktree?.state).toBe("missing");
    expect((await scene.call("worktrees.check", { session: id })).present).toBe(false);
    expect(await scene.checkThenRemove(id)).toEqual({ removed: true });
    expect(worktreeList()).toEqual([repo]);
    expect((await scene.data(id)).worktree?.state).toBe("removed");
  });

  test("a session whose worktree was cleaned up by hand never takes over a newer session's, or one made by hand", async () => {
    const scene = await open();
    const older = await scene.start({ hint: "Fix login" });
    const cleaned = await scene.details(older);
    git(env, repo, "worktree", "remove", cleaned.folder);
    git(env, repo, "branch", "-D", cleaned.branch);
    const missing = { code: errorCode.worktreeMissing };
    expect(
      await failure(scene.call("sessions.send", { session: older, text: "go" })),
    ).toMatchObject(missing);
    const newer = await scene.start({ hint: "Fix login" });
    const made = await scene.details(newer);
    expect(made.branch).toBe("ws/fix-login-2");
    git(env, repo, "worktree", "add", "-q", "-b", cleaned.branch, cleaned.folder);
    write(cleaned.folder, "mine.txt", "mine\n");
    expect(
      await failure(scene.call("sessions.send", { session: older, text: "go" })),
    ).toMatchObject(missing);
    expect((await scene.data(older)).worktree?.state).toBe("missing");
    expect(await scene.checkThenRemove(older, true)).toEqual({ removed: true, folderLeft: true });
    expect((await scene.data(older)).worktree?.state).toBe("removed");
    expect(readFileSync(join(cleaned.folder, "mine.txt"), "utf8")).toBe("mine\n");
    expect(branches()).toEqual(["main", cleaned.branch, made.branch]);
    expect(existsSync(made.folder)).toBe(true);
    await scene.turnDone(newer);
    expect((await scene.data(newer)).worktree?.state).toBe("ready");
  });

  test("a removal leaves a branch that another session's record holds", async () => {
    const scene = await open();
    const older = await scene.start({ hint: "Older" });
    const newer = await scene.start({ hint: "Newer" });
    const { branch } = await scene.details(older);
    git(env, (await scene.details(older)).folder, "checkout", "-q", "--detach");
    scene.db.exec("DROP INDEX worktrees_branch");
    scene.db.prepare("UPDATE worktrees SET branch = ? WHERE session_id = ?").run(branch, newer);
    expect((await scene.call("worktrees.check", { session: older })).branch.delete).toBe(false);
    expect(await scene.checkThenRemove(older, true)).toEqual({ removed: true });
    expect(branches()).toContain(branch);
  });

  test("a worktree whose .git file is damaged can be checked and removed, and its files stay", async () => {
    const scene = await open();
    const id = await scene.start({ hint: "Damaged" });
    const { folder } = await scene.details(id);
    writeFileSync(join(folder, ".git"), "garbage\n");
    expect((await failure(scene.call("sessions.send", { session: id, text: "go" }))).code).toBe(
      errorCode.worktreeMissing,
    );
    expect(await scene.checkThenRemove(id)).toEqual({ removed: true, folderLeft: true });
    expect(worktreeList()).toEqual([repo]);
    expect(readFileSync(join(folder, "a.txt"), "utf8")).toBe("one\n");
  });

  test("a removal that removes nothing leaves the session's agent open", async () => {
    const scene = await open();
    const id = await scene.start({ hint: "Open" });
    const { folder } = await scene.details(id);
    await scene.turnDone(id);
    const { fingerprint } = await scene.call("worktrees.check", { session: id });
    write(folder, "new.txt", "new\n");
    expect(await scene.call("worktrees.remove", { session: id, fingerprint })).toMatchObject({
      removed: false,
    });
    git(env, repo, "worktree", "lock", folder);
    expect((await failure(scene.checkThenRemove(id))).code).toBe(errorCode.notAllowed);
    expect(scene.agent.last().closes).toBe(0);
    git(env, repo, "worktree", "unlock", folder);
    expect(await scene.checkThenRemove(id)).toEqual({ removed: true });
    expect(scene.agent.last().closes).toBe(1);
  });

  test("a session working on a turn, or asking the user, keeps its worktree", async () => {
    const scene = await open();
    const id = await scene.start({ hint: "Working" });
    const { folder } = await scene.details(id);
    const { fingerprint } = await scene.call("worktrees.check", { session: id });
    await scene.call("sessions.send", { session: id, text: "go" });
    await vi.waitFor(() => expect(scene.agent.last().turns).toEqual(["go"]));
    const busy = {
      code: errorCode.sessionBusy,
      message:
        "The session is working on a turn, so its worktree cannot be removed until the turn ends",
    };
    expect(await failure(scene.call("worktrees.remove", { session: id, fingerprint }))).toEqual(
      busy,
    );
    scene.agent.report({
      type: "request",
      key: "k",
      details: {
        kind: "approval",
        title: "Run a command",
        reason: null,
        subject: { kind: "command", command: "make" },
        choices: [
          { id: "yes", label: "Allow", allows: true },
          { id: "no", label: "Deny", allows: false },
        ],
      },
    });
    await vi.waitFor(async () => expect((await scene.data(id)).state).toBe("needs-you"));
    expect(await failure(scene.call("worktrees.remove", { session: id, fingerprint }))).toEqual(
      busy,
    );
    expect(existsSync(folder)).toBe(true);
    expect(scene.agent.last().closes).toBe(0);
    expect((await scene.data(id)).worktree?.state).toBe("ready");
  });

  test("a removal closes the agent before Git removes the worktree, and what comes during it waits for it", async () => {
    const steps = steppedGit(["remove"]);
    const scene = await open({ environment: steps.environment });
    const id = await scene.start({ hint: "Order" });
    await scene.turnDone(id);
    const { fingerprint } = await scene.call("worktrees.check", { session: id });
    const removing = scene.call("worktrees.remove", { session: id, fingerprint });
    await waitForStep(steps, "remove");
    expect(scene.agent.last().closes).toBe(1);
    expect(await failure(scene.call("worktrees.remove", { session: id, fingerprint }))).toEqual({
      code: errorCode.sessionBusy,
      message: "This session's worktree is being removed",
    });
    const sending = failure(scene.call("sessions.send", { session: id, text: "during" }));
    const status = failure(scene.call("git.status", { target: { session: id } }));
    steps.open("remove");
    expect(await removing).toEqual({ removed: true });
    expect(await sending).toEqual(removedError);
    expect(await status).toEqual(removedError);
    expect(scene.agent.opened).toHaveLength(1);
  });

  test("a session with no worktree has none to show, check or remove", async () => {
    const scene = await open();
    const { session } = await scene.call("sessions.start", {
      project: scene.project,
      agent: "test",
    });
    const none = { code: errorCode.notFound, message: "This session has no worktree" };
    expect(await failure(scene.call("sessions.worktree", { session: session.id }))).toEqual(none);
    expect(await failure(scene.call("worktrees.check", { session: session.id }))).toEqual(none);
    expect(
      await failure(
        scene.call("worktrees.remove", { session: session.id, fingerprint: "0".repeat(64) }),
      ),
    ).toEqual(none);
    expect((await scene.data(session.id)).worktree).toBeNull();
  });

  test("a refusal from the worktree module passes through unchanged, and changes nothing", async () => {
    const sub = join(root, "sub");
    initRepository(env, sub);
    write(sub, "s.txt", "s\n");
    commitAll(env, sub, "sub");
    git(env, repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", sub, "sub");
    commitAll(env, repo, "add the submodule");
    const scene = await open();
    const id = await scene.start({ hint: "With sub" });
    const { folder } = await scene.details(id);
    git(env, folder, "-c", "protocol.file.allow=always", "submodule", "update", "--init", "-q");
    expect(await failure(scene.checkThenRemove(id))).toEqual({
      code: errorCode.notAllowed,
      message: submodulesMessage,
    });
    expect(existsSync(join(folder, "sub", "s.txt"))).toBe(true);
    expect(worktreeRow(scene, id)).toMatchObject({ state: "ready", removed: null });
    expect((await scene.data(id)).worktree?.state).toBe("ready");
  });

  test("a removal drops the file listing that mentions found in the worktree", async () => {
    const scene = await open();
    await scene.call("settings.update", { worktreeFolder: join(root, "worktrees") });
    const id = await scene.start({ hint: "Listed" });
    const { folder } = await scene.details(id);
    expect(
      (await scene.call("files.find", { target: { session: id }, query: "a.txt" })).paths,
    ).toEqual(["a.txt"]);
    expect(await scene.checkThenRemove(id)).toEqual({ removed: true });
    mkdirSync(folder);
    write(folder, "fresh.txt", "fresh\n");
    await scene.call("settings.update", { worktreeFolder: null });
    const plain = await scene.add(folder);
    expect(
      (await scene.call("files.find", { target: { project: plain }, query: "fresh" })).paths,
    ).toEqual(["fresh.txt"]);
  });
});

describe("the fingerprints a removal takes", () => {
  function fakes() {
    const clock = new TestClock();
    let made = 0;
    const latest = new Map<string, string>();
    const removed: string[] = [];
    const sessionWorktrees = new SessionWorktrees({
      db: memoryDatabase(),
      clock,
      log: () => {},
      fail: (error) => {
        throw error;
      },
      files: { forget: () => {} },
      sessions: {
        reserve: () => () => {},
        start: () => {
          throw new Error("No start in these tests");
        },
        checkWorktrees: () => Promise.resolve(),
        worktreeOf: (session) => ({
          project: "p",
          worktree: {
            id: session,
            branch: `ws/${session}`,
            state: "ready",
            folder: `/w/${session}`,
            sessionFolder: `/w/${session}`,
            repository: "/r/.git",
          },
        }),
        removeWorktree: (session, remove) =>
          remove(
            "p",
            {
              id: session,
              branch: `ws/${session}`,
              state: "ready",
              folder: `/w/${session}`,
              sessionFolder: `/w/${session}`,
              repository: "/r/.git",
            },
            () => Promise.resolve(),
          ),
      },
      worktrees: {
        create: () => Promise.reject(new Error("No creation in these tests")),
        rollBack: () => Promise.resolve(),
        check: async (_project, worktree) => {
          const fingerprint = (made++).toString(16).padStart(64, "0");
          latest.set(worktree.folder, fingerprint);
          return { fingerprint } as Awaited<ReturnType<SessionWorktrees["check"]>>;
        },
        remove: async (_project, worktree, options) => {
          if (latest.get(worktree.folder) !== options.fingerprint) {
            throw new Error("The module was asked with an old fingerprint");
          }
          removed.push(worktree.folder);
          return { removed: true, branchDeleted: true, folderLeft: false };
        },
      },
    });
    const check = async (session: string) =>
      (await sessionWorktrees.check({ session })).fingerprint;
    const remove = (session: string, fingerprint: string) =>
      sessionWorktrees.remove({ session, fingerprint });
    return { clock, check, remove, removed };
  }

  const unchecked = { code: errorCode.invalidParams, message: uncheckedRemovalMessage };

  test("a fingerprint another session's check gave is refused", async () => {
    const { check, remove, removed } = fakes();
    const a = await check("a");
    await check("b");
    expect(await failure(remove("b", a))).toEqual(unchecked);
    expect(removed).toEqual([]);
    expect(await remove("a", a)).toEqual({ removed: true });
  });

  test("a fingerprint is taken for 10 minutes, and not a millisecond longer", async () => {
    const { clock, check, remove, removed } = fakes();
    const late = await check("a");
    clock.jump(fingerprintKeptMs + 1);
    expect(await failure(remove("a", late))).toEqual(unchecked);
    const inTime = await check("a");
    clock.jump(fingerprintKeptMs);
    expect(await remove("a", inTime)).toEqual({ removed: true });
    expect(removed).toEqual(["/w/a"]);
  });

  test("only the latest 100 fingerprints are kept", async () => {
    const { check, remove, removed } = fakes();
    const evicted = await check("a");
    for (let n = 0; n < maxKeptFingerprints; n++) await check(`c${n}`);
    expect(await failure(remove("a", evicted))).toEqual(unchecked);
    const kept = await check("b");
    for (let n = 1; n < maxKeptFingerprints; n++) await check(`d${n}`);
    expect(await remove("b", kept)).toEqual({ removed: true });
    expect(removed).toEqual(["/w/b"]);
  });

  test("a fingerprint never given is refused", async () => {
    const { check, remove } = fakes();
    await check("a");
    expect(await failure(remove("a", "f".repeat(64)))).toEqual(unchecked);
  });
});

function heldPresence() {
  const held: (() => void)[] = [];
  const holding = { on: false };
  const files: PresenceFiles = {
    ...systemPresenceFiles,
    isFolder: async (path) => {
      if (holding.on) await new Promise<void>((settle) => held.push(settle));
      return systemPresenceFiles.isFolder(path);
    },
  };
  const clock = new TestClock();
  const checks = new Set<unknown>();
  const watched: SessionClock = {
    now: () => clock.now(),
    setTimeout: (callback, ms) => {
      const handle = clock.setTimeout(() => {
        checks.delete(handle);
        callback();
      }, ms);
      if (ms === presenceLimitMs) checks.add(handle);
      return handle;
    },
    clearTimeout: (handle) => {
      checks.delete(handle);
      clock.clearTimeout(handle);
    },
  };
  return {
    files,
    clock: watched,
    checking: () => checks.size,
    hold: (on: boolean) => (holding.on = on),
    waiting: () => held.length,
    release: () => held.shift()?.(),
  };
}

describe("messages sent one after the other", () => {
  test("are taken in the order they came in, though the checks before them take different times", async () => {
    const ticks = { left: 0 };
    const presenceFiles: PresenceFiles = {
      ...systemPresenceFiles,
      isFolder: async (path) => {
        const wait = ticks.left > 0 ? ticks.left-- : 0;
        for (let tick = 0; tick < wait * 20; tick++) {
          await new Promise((settle) => setImmediate(settle));
        }
        return systemPresenceFiles.isFolder(path);
      },
    };
    const scene = await open({ presenceFiles });
    const id = await scene.start({ hint: "Ordered" });
    await scene.call("sessions.send", { session: id, text: "first" });
    await vi.waitFor(() => expect(scene.agent.last().turns).toEqual(["first"]));
    ticks.left = 9;
    const texts = Array.from({ length: 8 }, (_, index) => `message ${index}`);
    const sending = texts.map((text) =>
      scene.call("sessions.send", { session: id, text, delivery: "queue" }),
    );
    const refused = failure(scene.call("sessions.send", { session: id, text: "refused" }));
    const last = scene.call("sessions.send", { session: id, text: "last", delivery: "queue" });
    await Promise.all([...sending, last]);
    expect((await refused).code).toBe(errorCode.sessionBusy);
    const { entries } = await scene.call("sessions.queue", { session: id });
    expect(entries.map((entry) => entry.text)).toEqual([...texts, "last"]);
  });
});

describe("what happens while a presence check runs", () => {
  async function queuedScene(environment?: GitEnvironment) {
    const presence = heldPresence();
    const scene = await open({
      presenceFiles: presence.files,
      clock: presence.clock,
      ...(environment ? { environment } : {}),
    });
    const id = await scene.start({ hint: "Raced" });
    await scene.call("sessions.send", { session: id, text: "first" });
    await vi.waitFor(() => expect(scene.agent.last().turns).toEqual(["first"]));
    await scene.call("sessions.send", { session: id, text: "queued", delivery: "queue" });
    presence.hold(true);
    scene.agent.report({ type: "turn-ended", outcome: "done" });
    await vi.waitFor(() => expect(presence.waiting()).toBe(1));
    presence.hold(false);
    return { scene, id, presence };
  }

  test("an agent is not opened in a worktree that went away after the message was taken", async () => {
    const presence = heldPresence();
    const scene = await open({ presenceFiles: presence.files, clock: presence.clock });
    const id = await scene.start({ hint: "Opening" });
    const { folder } = await scene.details(id);
    presence.hold(true);
    const sending = scene.call("sessions.send", { session: id, text: "go" });
    for (const path of ["the worktree's folder", "the session's folder"]) {
      await vi.waitFor(() => expect(presence.waiting(), path).toBe(1));
      presence.release();
    }
    await sending;
    await vi.waitFor(() => expect(presence.waiting()).toBe(1));
    presence.hold(false);
    rmSync(folder, { recursive: true });
    presence.release();
    await vi.waitFor(async () => expect((await scene.data(id)).state).toBe("error"));
    expect((await scene.data(id)).worktree?.state).toBe("missing");
    expect(scene.agent.opened).toEqual([]);
  });

  test("a queued message waits for a turn that started while its worktree was checked", async () => {
    const { scene, id, presence } = await queuedScene();
    await scene.call("sessions.send", { session: id, text: "second" });
    await vi.waitFor(() => expect(scene.agent.last().turns).toEqual(["first", "second"]));
    presence.release();
    await vi.waitFor(() => expect(presence.checking()).toBe(0));
    expect(scene.agent.last().turns).toEqual(["first", "second"]);
    scene.agent.report({ type: "turn-ended", outcome: "done" });
    await vi.waitFor(() => expect(scene.agent.last().turns).toEqual(["first", "second", "queued"]));
  });

  test("a queued message does not run in a session archived while its worktree was checked", async () => {
    const { scene, id, presence } = await queuedScene();
    await scene.call("sessions.archive", { session: id, archived: true });
    presence.release();
    await vi.waitFor(() => expect(presence.checking()).toBe(0));
    expect(scene.agent.opened.flatMap((opened) => opened.turns)).toEqual(["first"]);
    expect((await scene.data(id)).queue?.count).toBe(1);
  });

  test("a queued message, or a message sent, does not run while the worktree is being removed", async () => {
    const steps = steppedGit(["remove"]);
    const { scene, id, presence } = await queuedScene(steps.environment);
    const { fingerprint } = await scene.call("worktrees.check", { session: id });
    presence.hold(true);
    const sending = failure(scene.call("sessions.send", { session: id, text: "during" }));
    await vi.waitFor(() => expect(presence.waiting()).toBe(2));
    presence.hold(false);
    const removing = scene.call("worktrees.remove", { session: id, fingerprint });
    await waitForStep(steps, "remove");
    presence.release();
    presence.release();
    await vi.waitFor(() => expect(presence.checking()).toBe(0));
    expect(scene.agent.opened.flatMap((opened) => opened.turns)).toEqual(["first"]);
    steps.open("remove");
    expect(await removing).toEqual({ removed: true });
    expect(await sending).toEqual(removedError);
    expect(scene.agent.opened.flatMap((opened) => opened.turns)).toEqual(["first"]);
    expect((await scene.data(id)).queue?.count).toBe(1);
  });

  test("a queued message runs once a removal that began while its worktree was checked fails", async () => {
    const steps = steppedGit(["remove"]);
    const { scene, id, presence } = await queuedScene(steps.environment);
    const { folder } = await scene.details(id);
    const { fingerprint } = await scene.call("worktrees.check", { session: id });
    const removing = failure(scene.call("worktrees.remove", { session: id, fingerprint }));
    await waitForStep(steps, "remove");
    presence.release();
    await vi.waitFor(() => expect(presence.checking()).toBe(0));
    expect(scene.agent.opened.flatMap((opened) => opened.turns)).toEqual(["first"]);
    git(env, repo, "worktree", "lock", folder);
    steps.open("remove");
    expect((await removing).code).toBe("git_failed");
    await vi.waitFor(() =>
      expect(scene.agent.opened.flatMap((opened) => opened.turns)).toEqual(["first", "queued"]),
    );
    expect((await scene.data(id)).worktree?.state).toBe("ready");
  });
});

describe("the check at start-up", () => {
  test("leaves alone a worktree whose removal began while it was checked", async () => {
    const first = await open();
    const id = await first.start({ hint: "Start-up" });
    const { folder } = await first.details(id);
    const steps = steppedGit(["remove"]);
    const presence = heldPresence();
    presence.hold(true);
    const scene = await open({
      db: first.db,
      environment: steps.environment,
      presenceFiles: presence.files,
      clock: presence.clock,
    });
    await vi.waitFor(() => expect(presence.waiting()).toBe(1));
    presence.hold(false);
    const { fingerprint } = await scene.call("worktrees.check", { session: id });
    const removing = scene.call("worktrees.remove", { session: id, fingerprint });
    await waitForStep(steps, "remove");
    rmSync(folder, { recursive: true });
    presence.release();
    await vi.waitFor(() => expect(presence.checking()).toBe(0));
    expect((await scene.data(id)).worktree?.state).toBe("ready");
    steps.open("remove");
    expect(await removing).toEqual({ removed: true });
    expect(scene.logs.filter((line) => line.includes("is gone"))).toEqual([]);
  });
});

describe("reviewing worktree cleanup", () => {
  const day = 86_400_000;
  const plan = (scene: Scene) => scene.call("worktrees.cleanupPlan", {});
  const batch = (scene: Scene, id: string, remove: string[], deleteBranches: string[] = []) =>
    scene.call("worktrees.cleanUp", { plan: id, remove, deleteBranches });
  const commit = (folder: string, name: string) => {
    write(folder, name, name);
    commitAll(env, folder, name);
  };
  const end = (scene: Scene, session: string) =>
    scene.db.prepare("SELECT last_turn_end FROM worktrees WHERE session_id=?").get(session)
      ?.last_turn_end;
  test("only attached worktrees are reviewed, checking local ancestry against the remote default", async () => {
    remoteWithClone();
    git(env, repo, "remote", "rename", "origin", "sole");
    git(env, repo, "remote", "set-head", "sole", "main");
    const clock = new TestClock();
    const scene = await open({ clock });
    const own = join(root, "manual");
    git(env, repo, "worktree", "add", "-b", "manual", own);
    storeCreating(scene, {
      folder: join(root, "creating"),
      branch: "creating",
      commit: head(repo),
    });
    const gone = await scene.start({ branch: "gone" });
    await scene.checkThenRemove(gone);
    const merged = await scene.start({ branch: "merged" });
    const fast = await scene.start({ branch: "fast" });
    const idle = await scene.start({ branch: "idle" });
    const dirty = await scene.start({ branch: "dirty" });
    const squash = await scene.start({ branch: "squashed" });
    const fastFolder = (await scene.details(fast)).folder;
    commit(fastFolder, "fast");
    commit((await scene.details(merged)).folder, "merged");
    commit((await scene.details(squash)).folder, "squash");
    git(env, repo, "merge", "--ff-only", "fast");
    git(env, repo, "merge", "--no-ff", "merged", "-m", "merge");
    git(env, repo, "merge", "--squash", "squashed");
    commitAll(env, repo, "squash together");
    git(env, repo, "push", "sole", "main");
    write((await scene.details(dirty)).folder, "loose");
    await scene.call("sessions.archive", { session: merged, archived: true });
    clock.advance(59 * 60_000);
    expect((await plan(scene)).skipped.map((s) => s.reason)).toEqual(Array(5).fill("recent"));
    clock.advance(2 * 60_000);
    const first = await plan(scene);
    expect(first.forge).toBe("none");
    expect(first.proposed.map((row) => row.session)).toEqual([merged, fast]);
    expect(first.proposed[0]).toMatchObject({
      why: "merged",
      evidence: { kind: "git", ref: "refs/remotes/sole/main" },
    });
    clock.advance(13 * day);
    expect((await plan(scene)).proposed).toHaveLength(2);
    clock.advance(2 * day);
    const next = await plan(scene);
    expect(next.proposed.map((row) => row.why)).toEqual(["merged", "merged", "idle", "idle"]);
    expect(next.skipped).toMatchObject([{ session: dirty, reason: "changes" }]);
    commit(fastFolder, "late");
    const result = await batch(scene, next.plan, [fast, merged]);
    expect(result.results).toEqual([
      { session: fast, outcome: "changed" },
      { session: merged, outcome: "removed", branchDeleted: true, folderLeft: false },
    ]);
    expect((await scene.data(merged)).worktree?.state).toBe("removed");
    for (const path of [own, fastFolder, (await scene.details(idle)).folder])
      expect(existsSync(path)).toBe(true);
  });

  test("a remote base counts without a remote HEAD and must still hold the tip on removal", async () => {
    remoteWithClone();
    const clock = new TestClock();
    const scene = await open({ clock });
    const session = await scene.start({
      branch: "topic",
      base: { kind: "remote", remote: "origin", branch: "main", fetch: false },
    });
    commit((await scene.details(session)).folder, "new");
    clock.advance(2 * 3_600_000);
    expect((await plan(scene)).proposed).toEqual([]);
    git(env, repo, "branch", "also", "topic");
    git(env, repo, "update-ref", "refs/remotes/origin/main", head(repo, "topic"));
    const review = await plan(scene);
    expect(review.proposed).toMatchObject([{ why: "merged", branchKept: false }]);
    git(env, repo, "update-ref", "-d", "refs/remotes/origin/main");
    expect((await batch(scene, review.plan, [session])).results).toEqual([
      { session, outcome: "changed" },
    ]);
  });

  test.each(["tag", "branch"])(
    "a local %s cannot stand in for a missing remote target",
    async (kind) => {
      remoteWithClone();
      const clock = new TestClock();
      const scene = await open({ clock });
      const session = await scene.start({
        branch: "topic",
        base: { kind: "remote", remote: "origin", branch: "main", fetch: false },
      });
      commit((await scene.details(session)).folder, "work");
      git(env, repo, "branch", "also", "topic");
      const ref = "refs/remotes/origin/main";
      git(env, repo, "update-ref", "-d", ref);
      git(env, repo, kind, ref, "topic");
      clock.jump(2 * 3_600_000);
      expect((await plan(scene)).proposed).toEqual([]);
    },
  );

  test.each([
    ["before", "present"],
    ["after", "present"],
    ["before", "absent"],
    ["after", "absent"],
  ])(
    "a symbolic branch %s review of a %s checkout cannot remove the main branch",
    async (when, presence) => {
      const clock = new TestClock();
      const scene = await open({ clock });
      const session = await scene.start({ branch: "topic" });
      const { folder } = await scene.details(session);
      if (presence === "absent") rmSync(folder, { recursive: true });
      clock.jump(15 * day);
      const link = () => git(env, repo, "symbolic-ref", "refs/heads/topic", "refs/heads/main");
      if (when === "before") link();
      const review = await plan(scene);
      if (when === "after") {
        link();
        expect((await batch(scene, review.plan, [session])).results).toEqual([
          { session, outcome: "changed" },
        ]);
      } else {
        expect(review.proposed).toEqual([]);
        expect(review.skipped).toMatchObject([{ session, reason: "not_on_branch" }]);
      }
      expect(branches()).toContain("main");
      expect(existsSync(folder)).toBe(presence === "present");
    },
  );

  test("a symbolic branch created just after checkout removal is kept", async () => {
    const bin = join(root, "bin");
    writeGitWrapper(
      bin,
      env,
      `case " $* " in *" worktree remove "*)
      "$real" "$@" || exit $?
      exec "$real" symbolic-ref refs/heads/topic refs/heads/main
      ;; esac`,
    );
    const clock = new TestClock();
    const scene = await open({ clock, environment: { ...env, PATH: pathWith(env, bin) } });
    const session = await scene.start({ branch: "topic" });
    clock.jump(15 * day);
    const review = await plan(scene);
    expect((await batch(scene, review.plan, [session])).results).toEqual([
      { session, outcome: "removed", folderLeft: false, branchDeleted: false },
    ]);
    expect(branches()).toEqual(["main", "topic"]);
  });

  test("a branch that becomes the last copy just after checkout removal stays", async () => {
    const bin = join(root, "bin");
    writeGitWrapper(
      bin,
      env,
      `case " $* " in *" worktree remove "*)
      "$real" "$@" || exit $?
      exec "$real" branch -D holder
      ;; esac`,
    );
    const clock = new TestClock();
    const scene = await open({ clock, environment: { ...env, PATH: pathWith(env, bin) } });
    const session = await scene.start({ branch: "topic" });
    commit((await scene.details(session)).folder, "only");
    git(env, repo, "branch", "holder", "topic");
    clock.jump(15 * day);
    const review = await plan(scene);
    expect(review.proposed).toMatchObject([{ branchKept: false }]);
    expect((await batch(scene, review.plan, [session])).results).toEqual([
      { session, outcome: "removed", branchDeleted: false, folderLeft: false },
    ]);
    expect(branches()).toEqual(["main", "topic"]);
  });

  test.each(["last copy", "symbolic branch", "symbolic copy"])(
    "deletion protects the %s even during the final Git command",
    async (change) => {
      const clock = new TestClock();
      const steps = steppedGit(["update-ref"]);
      const scene = await open({ clock, environment: steps.environment });
      const session = await scene.start({ branch: "topic" });
      if (change !== "symbolic branch") {
        commit((await scene.details(session)).folder, "only");
        git(env, repo, "branch", "holder", "topic");
      }
      clock.jump(15 * day);
      const review = await plan(scene);
      const running = batch(scene, review.plan, [session]);
      await waitForStep(steps, "update-ref");
      if (change === "last copy") git(env, repo, "branch", "-D", "holder");
      if (change === "symbolic branch")
        git(env, repo, "symbolic-ref", "refs/heads/topic", "refs/heads/main");
      if (change === "symbolic copy")
        git(env, repo, "symbolic-ref", "refs/heads/holder", "refs/heads/topic");
      steps.open("update-ref");
      const { results } = await running;
      expect(branches()).toContain("main");
      if (change !== "symbolic branch") {
        expect(branches()).toContain("topic");
        expect(results).toEqual([
          { session, outcome: "removed", branchDeleted: false, folderLeft: false },
        ]);
      }
    },
  );

  test.each(["worktree remove", "update-ref"])(
    "a failed reply after %s reports the actual removal",
    async (command) => {
      const clock = new TestClock();
      const bin = join(root, "bin");
      writeGitWrapper(
        bin,
        env,
        `case " $* " in *" ${command} "*) "$real" "$@" || exit $?; exit 1;; esac`,
      );
      const scene = await open({ clock, environment: { ...env, PATH: pathWith(env, bin) } });
      const session = await scene.start({ branch: "topic" });
      clock.jump(15 * day);
      const review = await plan(scene);
      expect((await batch(scene, review.plan, [session])).results).toEqual([
        { session, outcome: "removed", branchDeleted: true, folderLeft: false },
      ]);
      expect((await scene.details(session)).state).toBe("removed");
      expect(branches()).toEqual(["main"]);
    },
  );

  test("expiry after branch deletion reports the deletion", async () => {
    const steps = steppedGit(["after-delete"]);
    const clock = new TestClock();
    const bin = join(root, "bin");
    writeGitWrapper(
      bin,
      env,
      `case " $* " in *" update-ref "*)
      "$real" "$@" || exit $?
      PATH='${steps.environment.PATH}' exec git after-delete
      ;; esac`,
    );
    const scene = await open({ clock, environment: { ...env, PATH: pathWith(env, bin) } });
    const session = await scene.start({ branch: "topic" });
    clock.jump(15 * day);
    const review = await plan(scene);
    const running = batch(scene, review.plan, [session]);
    await waitForStep(steps, "after-delete");
    const timer = vi.spyOn(clock, "setTimeout");
    clock.advance(300_000);
    expect((await running).results).toEqual([
      { session, outcome: "removed", branchDeleted: true, folderLeft: false },
    ]);
    expect((await scene.details(session)).state).toBe("removed");
    expect(branches()).toEqual(["main"]);
    expect(timer).toHaveBeenCalledWith(expect.any(Function), 1000);
    timer.mockRestore();
  });

  test("nested paths escape direction changes and controls", async () => {
    write(repo, ".gitignore", "vendor/\n");
    commitAll(env, repo);
    const clock = new TestClock();
    const scene = await open({ clock });
    const session = await scene.start({ branch: "nested" });
    const { folder } = await scene.details(session);
    mkdirSync(join(folder, "vendor/\u0001\u202ex/.git"), { recursive: true });
    clock.jump(15 * day);
    expect((await plan(scene)).skipped).toMatchObject([
      { reason: "nested_repository", message: expect.stringContaining("vendor/\\u0001\\u202ex") },
    ]);
  });

  test("the branch tick is separate and an ordinary check has its own cache", async () => {
    const clock = new TestClock();
    const scene = await open({ clock });
    const keep = await scene.start({ branch: "keep" });
    const drop = await scene.start({ branch: "drop" });
    for (const id of [keep, drop]) commit((await scene.details(id)).folder, id);
    clock.jump(15 * day);
    const review = await plan(scene);
    expect(review.proposed).toMatchObject([
      { branchKept: true, unpushed: { count: 1 } },
      { branchKept: true, unpushed: { count: 1 } },
    ]);
    const fingerprint = review.proposed[0];
    expect(fingerprint).not.toHaveProperty("fingerprint");
    const other = await open({ clock, db: scene.db });
    const check = await other.call("worktrees.check", { session: keep });
    expect(
      await failure(
        scene.call("worktrees.remove", { session: keep, fingerprint: check.fingerprint }),
      ),
    ).toMatchObject({ code: "invalid_params" });
    expect(await failure(batch(scene, review.plan, [keep, "unknown"]))).toMatchObject({
      code: "invalid_params",
    });
    await expect(batch(scene, review.plan, [keep], [drop])).rejects.toThrow();
    const running = batch(scene, review.plan, [drop, keep], [drop]);
    expect(await failure(batch(scene, review.plan, [drop]))).toMatchObject({
      code: "invalid_params",
    });
    expect((await running).results).toEqual([
      { session: drop, outcome: "removed", branchDeleted: true, folderLeft: false },
      { session: keep, outcome: "removed", branchDeleted: false, folderLeft: false },
    ]);
    expect(branches()).toContain("keep");
    expect(branches()).not.toContain("drop");
  });

  test("an ignored parent hides neither a .git file nor an empty .git directory and links are not followed", async () => {
    write(repo, ".gitignore", ".env\nvendor/\n");
    commitAll(env, repo);
    const clock = new TestClock();
    const scene = await open({ clock });
    const session = await scene.start({ branch: "nested" });
    const { folder } = await scene.details(session);
    const gitPath = join(folder, "vendor/x/.git");
    mkdirSync(gitPath, { recursive: true });
    symlinkSync(repo, join(folder, "vendor/link"));
    clock.jump(15 * day);
    expect((await plan(scene)).skipped).toMatchObject([
      { reason: "nested_repository", message: expect.stringContaining("vendor/x") },
    ]);
    rmSync(gitPath, { recursive: true });
    writeFileSync(gitPath, "gitdir: missing");
    expect((await plan(scene)).skipped).toMatchObject([{ reason: "nested_repository" }]);
    rmSync(gitPath);
    expect((await plan(scene)).proposed).toHaveLength(1);
    git(env, folder, "switch", "--detach");
    expect((await plan(scene)).skipped).toMatchObject([{ reason: "not_on_branch" }]);
    commit(folder, "detached");
    expect((await plan(scene)).skipped).toMatchObject([{ reason: "not_on_branch" }]);
    git(env, folder, "switch", "-c", "different", "nested");
    expect((await plan(scene)).skipped).toMatchObject([{ reason: "not_on_branch" }]);
  });

  test("a genuine absence clears the record, a replacement or a broken link is left alone", async () => {
    const clock = new TestClock();
    const scene = await open({ clock });
    const session = await scene.start({ branch: "missing" });
    const { folder } = await scene.details(session);
    clock.jump(15 * day);
    rmSync(folder, { recursive: true });
    const review = await plan(scene);
    expect(review).toMatchObject({ forge: "none", proposed: [{ session, present: false }] });
    mkdirSync(folder);
    write(folder, "mine");
    expect((await batch(scene, review.plan, [session])).results).toEqual([
      { session, outcome: "changed" },
    ]);
    expect((await plan(scene)).skipped).toMatchObject([{ reason: "check_failed" }]);
    expect(existsSync(join(folder, "mine"))).toBe(true);
    rmSync(folder, { recursive: true });
    symlinkSync(join(root, "nonexistent"), folder);
    expect((await plan(scene)).skipped).toMatchObject([{ reason: "check_failed" }]);
    rmSync(folder);
    expect((await batch(scene, (await plan(scene)).plan, [session])).results).toMatchObject([
      { outcome: "removed", folderLeft: false },
    ]);
  });

  test("the close can reveal an ignored repository or a change of symbolic HEAD at the same tip", async () => {
    write(repo, ".gitignore", ".env\nvendor/\n");
    commitAll(env, repo);
    const clock = new TestClock();
    const scene = await open({ clock });
    for (const branch of ["nested", "detach"]) {
      const session = await scene.start({ branch });
      const { folder } = await scene.details(session);
      await scene.turnDone(session);
      clock.jump(15 * day);
      let release = () => {};
      scene.agent.failures.holdClose = new Promise((resolve) => {
        release = resolve;
      });
      const review = await plan(scene);
      const running = batch(scene, review.plan, [session]);
      await vi.waitFor(() => expect(scene.agent.opened.at(-1)?.closes).toBe(1));
      if (branch === "nested") write(folder, "vendor/nested/.git", "gitdir: missing");
      else git(env, folder, "switch", "--detach");
      release();
      expect((await running).results).toEqual([{ session, outcome: "changed" }]);
      expect(existsSync(folder)).toBe(true);
    }
  });

  test("a final Git refusal never retries with force during cleanup", async () => {
    const bin = join(root, "bin");
    const calls = join(root, "commands");
    writeGitWrapper(
      bin,
      env,
      `case "$*" in *"worktree remove"*) echo "$*" >> '${calls}'; case "$*" in *--force*) ;; *) echo 'contains modified or untracked files, use --force to delete it' >&2; exit 1;; esac;; esac`,
    );
    const clock = new TestClock();
    const scene = await open({ clock, environment: { ...env, PATH: pathWith(env, bin) } });
    const session = await scene.start({ branch: "last" });
    clock.jump(15 * day);
    const review = await plan(scene);
    expect((await batch(scene, review.plan, [session])).results).toEqual([
      { session, outcome: "changed" },
    ]);
    expect(readFileSync(calls, "utf8")).not.toContain("--force");
    expect(await scene.checkThenRemove(session)).toEqual({ removed: true });
    expect(readFileSync(calls, "utf8")).toContain("--force");
  });

  test("a long turn settling without usage protects the worktree through restart without reordering", async () => {
    const clock = new TestClock();
    const scene = await open({ clock });
    const session = await scene.start({ branch: "long" });
    await scene.call("sessions.send", { session, text: "go" });
    await vi.waitFor(() => expect(scene.agent.opened).toHaveLength(1));
    const sent = clock.now();
    clock.jump(20 * day);
    expect((await plan(scene)).skipped).toMatchObject([{ reason: "working" }]);
    expect(end(scene, session)).toBeNull();
    scene.agent.report({ type: "turn-ended", outcome: "done" });
    await vi.waitFor(() => expect(end(scene, session)).toBe(clock.now()));
    expect(scene.db.prepare("SELECT count(*) AS n FROM usage").get()?.n).toBe(0);
    const restarted = await open({ clock, db: scene.db });
    expect((await restarted.data(session)).lastActivity).toBe(sent);
    expect((await plan(restarted)).skipped).toMatchObject([{ reason: "recent" }]);
    clock.jump(13 * day);
    expect((await plan(restarted)).proposed).toEqual([]);
    clock.jump(2 * day);
    const review = await plan(restarted);
    expect(review.proposed).toMatchObject([
      { why: "idle", evidence: { lastUsed: sent + 20 * day } },
    ]);
    await restarted.call("sessions.send", { session, text: "again" });
    expect((await batch(restarted, review.plan, [session])).results).toMatchObject([
      { outcome: "refused", code: "session_busy" },
    ]);
    clock.jump(day);
    await open({ clock, db: scene.db });
    expect(end(scene, session)).toBe(clock.now());
  });

  test("an aborted settlement rolls back the end of the worktree turn", async () => {
    const clock = new TestClock();
    const scene = await open({ clock });
    const session = await scene.start({ branch: "abort" });
    await scene.call("sessions.send", { session, text: "go" });
    await vi.waitFor(() => expect(scene.agent.opened).toHaveLength(1));
    scene.db.exec(
      "CREATE TEMP TRIGGER refuse_end BEFORE UPDATE OF state ON sessions WHEN NEW.state='done' BEGIN SELECT RAISE(ABORT, 'abort settlement'); END",
    );
    scene.agent.report({ type: "turn-ended", outcome: "done" });
    await vi.waitFor(() => expect(scene.failed).toHaveLength(1));
    expect(end(scene, session)).toBeNull();
  });
});

test.each([true, false])("an automatic continue runs first: %s", async (first) => {
  const clock = new TestClock();
  const scene = await open({ clock });
  scene.agent.adapter.capabilities.limitStop = true;
  await scene.call("settings.update", { continueAfterLimit: true, worktreeIdleDays: 1 });
  const session = await scene.start({ branch: "limited" });
  await scene.call("sessions.send", { session, text: "go" });
  await vi.waitFor(() => expect(scene.agent.last().turns).toHaveLength(1));
  scene.agent.report({
    type: "turn-ended",
    outcome: "failed",
    error: "Plan limit",
    limit: { resetsAt: clock.now() + 2 * 86_400_000 },
  });
  await vi.waitFor(async () =>
    expect((await scene.data(session)).limitWait?.action).toBe("continue"),
  );
  clock.jump(2 * 86_400_000);
  const { plan } = await scene.call("worktrees.cleanupPlan", {});
  if (first) {
    clock.advance(60_000);
    await vi.waitFor(async () => expect((await scene.data(session)).state).toBe("working"));
  }
  const { results } = await scene.call("worktrees.cleanUp", {
    plan,
    remove: [session],
    deleteBranches: [],
  });
  if (first) {
    expect(results).toMatchObject([{ outcome: "refused", code: "session_busy" }]);
    scene.agent.report({ type: "turn-ended", outcome: "done" });
  } else {
    expect(results).toMatchObject([{ outcome: "removed" }]);
    clock.advance(60_000);
    await vi.waitFor(async () =>
      expect((await scene.call("timeline.fetch", { session })).items.at(-1)).toMatchObject({
        kind: "notice",
        text: expect.stringContaining("its worktree is gone"),
      }),
    );
  }
});

test("a hold without a running turn protects a reviewed checkout and the plan that follows", async () => {
  const clock = new TestClock();
  const scene = await open({ clock });
  const session = await scene.start({ branch: "held" });
  clock.jump(15 * 86_400_000);
  const { plan } = await scene.call("worktrees.cleanupPlan", {});
  scene.toolOptions.sessions().setHold(session, { reason: "waiting", until: clock.now() + 60_000 });
  expect((await scene.call("worktrees.cleanupPlan", {})).skipped).toMatchObject([
    { reason: "working" },
  ]);
  expect(
    (await scene.call("worktrees.cleanUp", { plan, remove: [session], deleteBranches: [] }))
      .results,
  ).toMatchObject([{ outcome: "refused", code: "session_busy" }]);
});

test("a pending terminal create behind the removal guard neither waits on itself nor loses its checkout", async () => {
  const clock = new TestClock();
  const scene = await open({ clock });
  const session = await scene.start({ branch: "terminal" });
  await scene.turnDone(session);
  clock.jump(15 * 86_400_000);
  const { plan } = await scene.call("worktrees.cleanupPlan", {});
  let release = () => {};
  scene.agent.failures.holdClose = new Promise((resolve) => {
    release = resolve;
  });
  const removing = scene.call("worktrees.cleanUp", { plan, remove: [session], deleteBranches: [] });
  await vi.waitFor(() => expect(scene.agent.last().closes).toBe(1));
  const terminals = scene.toolOptions.terminals!();
  const cancel = new AbortController();
  const pending = terminals
    .create({ session }, { cols: 80, rows: 24 }, "agent", cancel.signal)
    .catch((error: unknown) => error);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(terminals.opening(session)).toBe(true);
  cancel.abort();
  release();
  expect((await removing).results).toMatchObject([{ outcome: "refused", code: "session_busy" }]);
  await pending;
  expect((await scene.details(session)).state).toBe("ready");
});

test.each(["missing", "old"])(
  "a plan reports the runner's diagnostic for %s Git",
  async (version) => {
    const clock = new TestClock();
    const scene = await open({ clock });
    const session = await scene.start({ branch: "diagnostic" });
    clock.jump(15 * 86_400_000);
    const bin = join(root, "bin");
    if (version === "old") writeGitWrapper(bin, env, "echo 'git version 2.33.9'; exit 0");
    const next = await open({ clock, db: scene.db, environment: { ...env, PATH: bin } });
    const review = await next.call("worktrees.cleanupPlan", {});
    expect(review.skipped).toMatchObject([
      {
        session,
        reason: "check_failed",
        message: expect.stringContaining(
          version === "old" ? "Git 2.33.9 is older than 2.34.0" : "Git is not installed",
        ),
      },
    ]);
  },
);

test("a sweep logs a failed Git removal only once and leaves the session alone", async () => {
  remoteWithClone();
  git(env, repo, "remote", "set-head", "origin", "main");
  const bin = join(root, "bin");
  writeGitWrapper(bin, env, `case " $* " in *" worktree remove "*) exit 1;; esac`);
  const clock = new TestClock();
  const scene = await open({ clock, environment: { ...env, PATH: pathWith(env, bin) } });
  const session = await scene.start({ branch: "swept" });
  const { folder } = await scene.details(session);
  write(folder, "new");
  commitAll(env, folder);
  git(env, repo, "push", "origin", "swept:main");
  clock.jump(15 * 86_400_000);
  await scene.call("settings.update", { worktreeSweep: true });
  clock.advance(60_000);
  await vi.waitFor(
    () => expect(scene.logs).toContain("Automatic worktree cleanup removed 0, changed 0, failed 1"),
    { timeout: 10_000 },
  );
  expect(scene.logs.filter((line) => line.includes("git_failed"))).toHaveLength(1);
  expect((await scene.call("timeline.fetch", { session })).items).toEqual([]);
  expect((await scene.details(session)).state).toBe("ready");
  expect(existsSync(folder)).toBe(true);
});

test("a sweep deletes only the merged checkout and reports a branch that moves during deletion", async () => {
  remoteWithClone();
  git(env, repo, "remote", "set-head", "origin", "main");
  const clock = new TestClock();
  const steps = steppedGit(["update-ref"]);
  const scene = await open({ clock, environment: steps.environment });
  const session = await scene.start({ branch: "swept" });
  const idle = await scene.start({ branch: "idle" });
  const { folder } = await scene.details(session);
  write(folder, "new");
  commitAll(env, folder);
  git(env, repo, "push", "origin", "swept:main");
  clock.jump(15 * 86_400_000);
  await scene.call("settings.update", { worktreeSweep: true });
  clock.advance(60_000);
  await waitForStep(steps, "update-ref");
  expect(existsSync(folder)).toBe(false);
  git(env, repo, "update-ref", "refs/heads/swept", head(repo));
  steps.open("update-ref");
  await vi.waitFor(
    () => expect(scene.logs).toContain("Automatic worktree cleanup removed 1, changed 0, failed 0"),
    { timeout: 10_000 },
  );
  expect((await scene.call("timeline.fetch", { session })).items).toMatchObject([
    {
      kind: "notice",
      text: expect.stringContaining(
        "kept its branch swept: it was merged into refs/remotes/origin/main",
      ),
    },
  ]);
  expect(branches()).toContain("swept");
  expect((await scene.details(session)).state).toBe("removed");
  expect((await scene.details(idle)).state).toBe("ready");
  expect(steps.calls().some((line) => line.includes(" fetch "))).toBe(false);
});

test.each(["after-remove", "update-ref"])(
  "expiry at %s records the removed checkout even when the branch stays",
  async (step) => {
    const clock = new TestClock();
    const steps = steppedGit([step]);
    const bin = join(root, "after");
    writeGitWrapper(
      bin,
      env,
      `case " $* " in *" worktree remove "*)
    "$real" "$@" || exit $?
    PATH='${steps.environment.PATH}' exec git after-remove
    ;; esac`,
    );
    const environment =
      step === "after-remove" ? { ...env, PATH: pathWith(env, bin) } : steps.environment;
    const scene = await open({ clock, environment });
    const session = await scene.start({ branch: "late" });
    clock.jump(15 * 86_400_000);
    const { plan } = await scene.call("worktrees.cleanupPlan", {});
    const running = scene.call("worktrees.cleanUp", {
      plan,
      remove: [session],
      deleteBranches: [],
    });
    await waitForStep(steps, step);
    clock.advance(300_000);
    expect((await running).results).toEqual([
      { session, outcome: "removed", branchDeleted: false, folderLeft: false },
    ]);
    expect((await scene.details(session)).state).toBe("removed");
    expect(branches()).toContain("late");
  },
);

test("a late agent close cannot remove anything after a timed-out attempt", async () => {
  const clock = new TestClock();
  const scene = await open({ clock });
  const session = await scene.start({ branch: "late-agent" });
  await scene.turnDone(session);
  clock.jump(15 * 86_400_000);
  let release = () => {};
  scene.agent.failures.holdClose = new Promise((resolve) => {
    release = resolve;
  });
  const { plan } = await scene.call("worktrees.cleanupPlan", {});
  const running = scene.call("worktrees.cleanUp", { plan, remove: [session], deleteBranches: [] });
  await vi.waitFor(() => expect(scene.agent.last().closes).toBe(1), { timeout: 10_000 });
  clock.advance(300_000);
  expect((await running).results).toMatchObject([
    { session, outcome: "refused", code: "timed_out" },
  ]);
  release();
  expect((await scene.call("worktrees.check", { session })).present).toBe(true);
});

describe("scheduled worktrees", () => {
  const task = {
    name: "Morning review",
    enabled: true,
    trigger: { kind: "time", time: { kind: "every", minutes: 15 } },
    prompt: "Run tests",
  } as const;

  async function finished(scene: Scene, id: string) {
    return vi.waitFor(
      async () => {
        const { runs } = await scene.call("schedules.runs", { id });
        expect(runs[0]!.outcome).not.toBe("starting");
        return runs[0]!;
      },
      { timeout: 60000 },
    );
  }

  test("a person's scheduled worktree keeps the name and prompt out of every log line", async () => {
    const scene = await open();
    const name = "privatelabel";
    const {
      schedule: { id },
    } = await scene.call("schedules.create", {
      ...task,
      name,
      target: {
        kind: "new",
        project: scene.project,
        agent: "test",
        worktree: { base: { kind: "local", branch: "main" } },
      },
    });
    await scene.call("schedules.runNow", { id });
    const run = await finished(scene, id);
    expect(run.outcome).toBe("started");
    expect((await scene.data(run.session!)).worktree!.branch).toContain(name);
    expect(scene.logs).toContain(`Schedule ${id} started due at ${run.dueAt}`);
    expect(scene.logs.join("\n")).not.toContain(name);
    expect(scene.logs.join("\n")).not.toContain(task.prompt);
  });

  test("two runs make distinct branches and a lower creator mode takes effect during Git", async () => {
    const steps = steppedGit(["worktree add"]);
    const scene = await open({ environment: steps.environment });
    const creator = (
      await scene.call("sessions.start", {
        project: scene.project,
        agent: "test",
        mode: "full-access",
      })
    ).session.id;
    const sessions = scene.toolOptions.sessions();
    if (!(sessions instanceof Sessions)) throw new Error("No sessions");
    const {
      schedule: { id },
    } = await sessions.schedules!.create(
      {
        ...task,
        target: {
          kind: "new",
          project: scene.project,
          agent: "test",
          worktree: { base: { kind: "current" } },
        },
      },
      { kind: "agent", session: creator },
    );
    await scene.call("schedules.runNow", { id });
    await waitForStep(steps, "worktree add");
    expect(await failure(scene.call("schedules.runNow", { id }))).toMatchObject({ code: "busy" });
    await scene.call("sessions.setMode", { session: creator, mode: "ask" });
    steps.open("worktree add");
    const first = await finished(scene, id);
    expect(first.outcome).toBe("started");
    expect(await scene.data(first.session!)).toMatchObject({
      mode: "ask",
      startedBy: creator,
      schedule: id,
      worktree: { state: "ready" },
    });
    await scene.call("schedules.runNow", { id });
    const second = await finished(scene, id);
    expect(second.outcome).toBe("started");
    const branches = await Promise.all(
      [first, second].map(async (run) => (await scene.data(run.session!)).worktree!.branch),
    );
    expect(branches[0]).toContain("morning-review");
    expect(branches[0]).not.toBe(branches[1]);
  });

  test("a send rechecks archive after waiting, and won't send into missing or removed worktrees", async () => {
    const presence = heldPresence();
    const scene = await open({ presenceFiles: presence.files, clock: presence.clock });
    const session = await scene.start({ hint: "Scheduled" });
    const {
      schedule: { id },
    } = await scene.call("schedules.create", { ...task, target: { kind: "self", session } });
    const { folder } = await scene.details(session);
    presence.hold(true);
    await scene.call("schedules.runNow", { id });
    await vi.waitFor(() => expect(presence.waiting()).toBe(1));
    await scene.call("sessions.archive", { session, archived: true });
    presence.hold(false);
    presence.release();
    expect(await finished(scene, id)).toMatchObject({
      outcome: "skipped",
      reason: "the session is archived",
    });
    expect((await scene.data(session)).archivedAt).not.toBeNull();
    await scene.call("sessions.archive", { session, archived: false });
    rmSync(folder, { recursive: true });
    await scene.call("schedules.runNow", { id });
    expect(await finished(scene, id)).toMatchObject({
      outcome: "failed",
      reason: "worktree_missing",
    });
    await scene.checkThenRemove(session);
    await scene.call("schedules.runNow", { id });
    expect(await finished(scene, id)).toMatchObject({
      outcome: "failed",
      reason: "worktree_removed",
    });
    expect((await scene.call("schedules.get", { id })).schedule.enabled).toBe(true);
    expect(scene.agent.opened).toHaveLength(0);
  });
});

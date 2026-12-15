import { randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  openSync,
  writeSync,
  linkSync,
  readlinkSync,
  truncateSync,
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
import type { AgentAdapter } from "./adapter.ts";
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
import { GitTargets } from "./git-target.ts";
import { MoveFiles } from "./git-move-files.ts";
import { MoveGit } from "./git-move-trees.ts";
import { ToolCalls, agentClosedText, endCalls } from "./tools/calls.ts";
import { TokenStore } from "./tools/tokens.ts";
import { MethodError } from "./method-error.ts";
import type { Call } from "./methods.ts";
import {
  branchNameGraceMs,
  fingerprintKeptMs,
  maxKeptFingerprints,
  SessionWorktrees,
  uncheckedRemovalMessage,
  worktreeStartsBusyMessage,
} from "./session-worktrees.ts";
import { defaultSettings } from "./settings.ts";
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
import { submodulesMessage, Worktrees } from "./worktrees.ts";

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
  vi.restoreAllMocks();
  killListed(pids);
  rmSync(root, { recursive: true, force: true });
});

interface SceneOptions {
  branchName?: AgentAdapter["branchName"];
  grant?: boolean;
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
    adapters: [
      {
        ...agent.adapter,
        ...(options.grant && { tools: "http" }),
        ...(options.branchName && { branchName: options.branchName }),
      },
    ],
    grant: options.grant
      ? () => ({
          tools: {
            url: "http://127.0.0.1:1/mcp",
            token: "a".repeat(43),
            preAllowed: [],
            servers: [],
          },
          revoke: () => {},
        })
      : undefined,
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

describe("the name of an automatic branch", () => {
  beforeEach(() => mkdirSync(dataDir));

  const hint = "Please add a search box to the settings page";
  const firstWords = "please-add-a-search-box-to";

  test.each([
    ["a static prefix", {}, "Add search.", "ws/add-search"],
    ["another static prefix", { branchPrefix: "me/" }, "`add-search`", "me/add-search"],
    ["a semantic prefix", { branchNaming: "semantic" }, "feat/add-search", "feat/add-search"],
    [
      "custom instructions",
      { branchNaming: "custom", branchInstructions: "Start with the issue number." },
      "#12_Add.Search",
      "#12_Add.Search",
    ],
    [
      "custom without instructions",
      { branchNaming: "custom", branchInstructions: " \n" },
      "add-search",
      "add-search",
    ],
  ] as const)(
    "with %s comes from the model before the session starts, everywhere",
    async (_, settings, answer, branch) => {
      const asked: { text: string; instructions: string }[] = [];
      const scene = await open({
        branchName: async ({ text, instructions }) => {
          asked.push({ text, instructions });
          return answer;
        },
      });
      if (Object.keys(settings).length > 0) await scene.call("settings.update", settings);
      const { session, copied } = await scene.call("sessions.start", {
        project: scene.project,
        agent: "test",
        worktree: { base: { kind: "current" }, hint },
      });
      expect(copied).toBeDefined();
      expect(session.data.worktree).toEqual({ branch, state: "ready" });
      expect(scene.agent.opened).toHaveLength(0);
      expect(asked).toEqual([{ text: hint, instructions: expect.any(String) }]);
      expect(asked[0]!.instructions.includes("Start with the issue number.")).toBe(
        "branchInstructions" in settings && settings.branchInstructions.trim() !== "",
      );
      const details = await scene.details(session.id);
      expect(details.branch).toBe(branch);
      expect(basename(details.folder)).toContain(firstWords);
      expect(git(env, details.folder, "symbolic-ref", "--short", "HEAD").trim()).toBe(branch);
      expect(branches()).toEqual([branch, "main"].sort());
      const restarted = await open({ db: scene.db });
      expect((await restarted.data(session.id)).worktree).toEqual({ branch, state: "ready" });
      expect(await restarted.checkThenRemove(session.id)).toEqual({ removed: true });
      expect(branches()).toEqual(["main"]);
      expect([...scene.failed, ...restarted.failed]).toEqual([]);
    },
  );

  test("gets a suffix when it is taken, and keeps its own name when the model gives the same", async () => {
    let answer = "add-search";
    const scene = await open({ branchName: async () => answer });
    git(env, repo, "branch", "ws/add-search");
    const first = await scene.start({ hint });
    expect((await scene.details(first)).branch).toBe("ws/add-search-2");
    const second = await scene.start({ hint });
    expect((await scene.details(second)).branch).toBe("ws/add-search-3");
    answer = firstWords;
    const third = await scene.start({ hint });
    expect((await scene.details(third)).branch).toBe(`ws/${firstWords}`);
    const fourth = await scene.start({ hint });
    expect((await scene.details(fourth)).branch).toBe(`ws/${firstWords}-2`);
  });

  test.each([
    ["an error", async () => Promise.reject(new Error("no"))],
    ["an empty answer", async () => " "],
    ["a reply instead of a name", async () => "Sure, here is a name:\nadd-search"],
    ["a name Git refuses", async () => "two words..lock"],
    ["a name that starts with a dash", async () => "-d"],
  ])("falls back to the first words without the prefix after %s", async (_, branchName) => {
    const scene = await open({ branchName });
    await scene.call("settings.update", {
      branchNaming: "custom",
      branchInstructions: "Anything",
    });
    const id = await scene.start({ hint });
    expect((await scene.data(id)).worktree).toEqual({ branch: firstWords, state: "ready" });
    expect(branches()).toEqual(["main", firstWords]);
    expect(scene.failed).toEqual([]);
  });

  test("falls back when Git cannot rename, and the records agree", async () => {
    const scene = await open({ branchName: async () => "main/search" });
    await scene.call("settings.update", { branchNaming: "custom", branchInstructions: "Any" });
    const id = await scene.start({ hint });
    expect((await scene.details(id)).branch).toBe(firstWords);
    expect(rows(scene, "worktrees")).toMatchObject([{ branch: firstWords }]);
    expect(branches()).toEqual(["main", firstWords]);
  });

  test("falls back with the prefix once the model has had its time", async () => {
    const clock = new TestClock();
    let signal: AbortSignal | undefined;
    const scene = await open({
      clock,
      branchName: (options) => {
        signal = options.signal;
        return new Promise(() => {});
      },
    });
    const started = scene.start({ hint });
    await vi.waitFor(() => expect(worktreeList()).toHaveLength(2));
    await vi.waitFor(() => {
      clock.advance(1000);
      expect(signal?.aborted).toBe(true);
    });
    const id = await started;
    expect((await scene.details(id)).branch).toBe(`ws/${firstWords}`);
    expect(scene.logs).toContain(
      `Waited ${branchNameGraceMs} ms for the name of a new worktree's branch, and none came`,
    );
  });

  test("is not asked for with a typed name or without a hint", async () => {
    const branchName = vi.fn(async () => "add-search");
    const scene = await open({ branchName });
    const typed = await scene.start({ branch: "mine", hint });
    const bare = await scene.start();
    expect((await scene.details(typed)).branch).toBe("mine");
    expect((await scene.details(bare)).branch).toBe("ws/session");
    expect(branchName).not.toHaveBeenCalled();
  });

  test("is not waited for when the worktree cannot be made", async () => {
    let signal: AbortSignal | undefined;
    const scene = await open({
      branchName: (options) => {
        signal = options.signal;
        return new Promise(() => {});
      },
    });
    await expect(
      scene.start({ base: { kind: "local", branch: "gone" }, hint }),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(signal?.aborted ?? true).toBe(true);
    expectNothingLeft(scene, ["main"]);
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
      settings: () => defaultSettings,
      sessions: {
        reserve: () => () => {},
        branchName: () => Promise.resolve(undefined),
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
        rename: () => Promise.reject(new Error("No rename in these tests")),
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

  test.each(["one-time", "repeating", "rollback", "restart", "new session"])(
    "a scheduled delivery waits for a move and arrives once after %s",
    async (kind) => {
      const steps = steppedGit(["branch --no-track"]);
      const clock = new TestClock();
      const scene = await open({ clock, environment: steps.environment });
      const session = await inProject(scene);
      const at = clock.now() + 15 * 60_000;
      const {
        schedule: { id },
      } = await scene.call("schedules.create", {
        ...task,
        target:
          kind === "new session"
            ? { kind: "new", project: scene.project, agent: "test" }
            : { kind: "self", session },
        trigger: kind === "repeating" ? task.trigger : { kind: "time", time: { kind: "once", at } },
      });
      write(repo, "a.txt", "pending");
      clock.advance(15 * 60_000 - 1);
      if (kind === "restart")
        scene.db.exec(
          "CREATE TRIGGER stop_move BEFORE UPDATE OF index_cleared ON worktree_moves BEGIN SELECT RAISE(ABORT,'interrupted'); END",
        );
      const moving = scene.call("sessions.moveToWorktree", { session });
      await waitForStep(steps, "branch --no-track");
      clock.advance(1);
      await new Promise<void>((resolve) => setImmediate(resolve));
      const held = await scene.call("schedules.runs", { id });
      const sessions = rows(scene, "sessions");
      const opened = scene.agent.opened.length;
      if (kind === "rollback") write(repo, "a.txt", "newer");
      steps.open("branch --no-track");
      let active = scene;
      if (kind === "restart") {
        await expect(moving).rejects.toMatchObject({ message: expect.stringContaining("pending") });
        scene.db.exec("DROP TRIGGER stop_move");
        await scene.call("schedules.update", { id, prompt: "changed after the claim" });
        active = await restartMove(scene);
      } else if (kind === "rollback") {
        await expect(moving).rejects.toMatchObject({ code: "changed" });
        expect(worktreeList()).toEqual([repo]);
      } else await moving;
      expect(held.runs).toMatchObject([
        { outcome: "starting", dueAt: at, manual: false, endedAt: null },
      ]);
      expect(opened).toBe(0);
      expect(sessions).toHaveLength(1);
      const run = await finished(active, id);
      expect(run).toMatchObject({
        id: held.runs[0]!.id,
        outcome: kind === "new session" ? "started" : "sent",
        reason: null,
      });
      if (kind !== "new session") expect(run.session).toBe(session);
      else expect(run.session).not.toBe(session);
      const expected =
        kind === "rollback" || kind === "new session"
          ? repo
          : (await active.details(session)).sessionFolder;
      await vi.waitFor(() => expect(active.agent.last().turns).toEqual([task.prompt]), {
        timeout: 10000,
      });
      expect(active.agent.last().options.folder).toBe(expected);
      const items = async (current: Scene) =>
        (await current.call("timeline.fetch", { session: run.session! })).items.filter(
          (item) => item.kind === "user",
        );
      expect(await items(active)).toMatchObject([{ text: task.prompt, automaticId: id }]);
      active.agent.report({ type: "turn-ended", outcome: "done" });
      expect((await active.call("schedules.get", { id })).schedule.nextDueAt).toBe(
        kind === "repeating" ? at + 15 * 60_000 : null,
      );
      if (kind === "repeating") {
        clock.advance(15 * 60_000);
        await vi.waitFor(
          async () =>
            expect((await active.call("schedules.runs", { id })).runs).toMatchObject([
              { outcome: "sent", dueAt: at + 15 * 60_000 },
              { id: run.id, outcome: "sent", dueAt: at },
            ]),
          { timeout: 10000 },
        );
        expect(await items(active)).toHaveLength(2);
      }
      if (kind === "restart") {
        const next = await open({ db: active.db });
        expect((await next.call("schedules.runs", { id })).runs).toMatchObject([
          { id: run.id, outcome: "sent" },
        ]);
        expect(await items(next)).toHaveLength(1);
        expect(next.agent.opened).toHaveLength(0);
      }
    },
  );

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

async function inProject(scene: Scene, project = scene.project) {
  return (await scene.call("sessions.start", { project, agent: "test" })).session.id;
}

function originalFileMethod<K extends "read" | "replace">(method: K) {
  return Object.getOwnPropertyDescriptor(MoveFiles.prototype, method)!.value as MoveFiles[K];
}

function privateRefs() {
  return git(env, repo, "for-each-ref", "refs/whaleshark/moves");
}
function status(folder = repo) {
  return git(env, folder, "status", "--porcelain", "-uall");
}

describe("moving a session into a worktree", () => {
  test("preserves separate index and work tree bytes, modes, links, deletions and ignored copies at the session cap", async () => {
    const scene = await open({ maxSessions: 1 });
    const session = await inProject(scene);
    write(repo, "deleted", "old");
    write(repo, "replacement", "old");
    write(repo, "bin", "data");
    write(repo, "mode", "script");
    symlinkSync("a.txt", join(repo, "symlink"));
    commitAll(env, repo);
    write(repo, "a.txt", "stage");
    write(repo, "added", "new");
    git(env, repo, "add", "a.txt", "added");
    write(repo, "a.txt", "unstaged");
    git(env, repo, "rm", "replacement");
    write(repo, "replacement", "replacement");
    rmSync(join(repo, "deleted"));
    rmSync(join(repo, "symlink"));
    symlinkSync("/outside", join(repo, "symlink"));
    chmodSync(join(repo, "mode"), 0o755);
    write(repo, "bin", Buffer.from([0, 255, 1]));
    write(repo, "odd\nname", "work");
    const before = status();
    const result = await scene.call("sessions.moveToWorktree", { session, branch: "run" });
    expect(result).toMatchObject({
      session: { id: session, data: { worktree: { branch: "run", state: "ready" } } },
      moved: { paths: 8, untrackedBytes: 15 },
      copied: { files: 1 },
      left: { count: 0 },
      submodules: { count: 0 },
    });
    const { folder } = await scene.details(session);
    expect(status(folder)).toEqual(before);
    expect(git(env, folder, "show", ":a.txt")).toBe("stage");
    expect(readFileSync(join(folder, "a.txt"), "utf8")).toBe("unstaged");
    expect(readFileSync(join(folder, "bin"))).toEqual(Buffer.from([0, 255, 1]));
    expect(readlinkSync(join(folder, "symlink"))).toBe("/outside");
    expect(readFileSync(join(folder, ".env"))).toEqual(readFileSync(join(repo, ".env")));
    expect(status()).toBe("");
    expect(privateRefs()).toBe("");
    expect(rows(scene, "sessions")).toHaveLength(1);
    expect(scene.failed).toEqual([]);
    expect(git(env, repo, "stash", "list")).toBe("");
  });
  test("takes only the project side of a rename, on detached HEAD with a stash and a non-current default", async () => {
    write(repo, "app/a", "base");
    write(repo, "docs/a", "old");
    commitAll(env, repo);
    write(repo, "docs/a", "stashed");
    git(env, repo, "stash", "push");
    const stash = head(repo, "refs/stash");
    git(env, repo, "checkout", "--detach");
    write(repo, "app/a", "detached");
    commitAll(env, repo);
    git(env, repo, "mv", "docs/a", "app/b");
    write(repo, "docs/other", "stay");
    const scene = await open();
    const project = await scene.add(join(repo, "app"));
    await scene.call("projects.setWorktreeSettings", {
      project,
      defaultBase: { kind: "local", branch: "main" },
    });
    const session = await inProject(scene, project);
    await scene.call("sessions.rename", { session, title: "A different task" });
    await scene.call("sessions.moveToWorktree", { session });
    const { folder, branch, sessionFolder } = await scene.details(session);
    expect(branch).toBe("ws/a-different-task");
    expect(head(folder)).toBe(head(repo));
    expect(sessionFolder).toBe(join(folder, "app"));
    expect(status(folder)).toBe("A  app/b\n");
    expect(status()).toBe("D  docs/a\n?? docs/other\n");
    expect(head(repo, "refs/stash")).toBe(stash);
  });
  test("refuses an untracked sparse file over 1 GiB", async () => {
    const scene = await open();
    const session = await inProject(scene);
    write(repo, "large");
    truncateSync(join(repo, "large"), 1024 ** 3 + 1);
    await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
      code: "too_large",
    });
    expect(worktreeList()).toEqual([repo]);
    expect(branches()).toEqual(["main"]);
  });
});

function toolsFor(scene: Scene, session: string) {
  const calls = new ToolCalls({ ...scene.toolOptions, log: (line) => scene.logs.push(line) });
  const tokens = new TokenStore();
  const { grant } = tokens.issue(session, scene.clock.now());
  const move = (args: object = {}, signal = new AbortController().signal) =>
    calls.call(grant, { name: "session_move_to_worktree", args, signal, load: () => {} });
  return { move, grant, tokens };
}

function moveRow(scene: Scene) {
  return scene.db.prepare("SELECT phase, saved, cleared, index_cleared FROM worktree_moves").get();
}

async function restartMove(scene: Scene) {
  const next = await open({ db: scene.db });
  await vi.waitFor(() => expect(next.logs.some((line) => line.includes("Recovery "))).toBe(true), {
    timeout: 20_000,
  });
  return next;
}

function atPhase(scene: Scene, phase: string, action: () => void) {
  scene.db.function("during_move", () => {
    action();
    return null;
  });
  scene.db.exec(
    "CREATE TRIGGER during_move AFTER UPDATE OF phase ON worktree_moves WHEN NEW.phase='" +
      phase +
      "' BEGIN SELECT during_move(); END",
  );
}

describe("move guards and recovery", () => {
  test("refuses absent, archived, clean, already attached and busy sessions before creating anything", async () => {
    const scene = await open();
    const session = await inProject(scene);
    const move = (id = session) => failure(scene.call("sessions.moveToWorktree", { session: id }));
    expect(await move("private")).toEqual({
      code: "not_found",
      message: expect.not.stringContaining("private"),
    });
    expect(await move()).toEqual({
      code: "invalid_params",
      message: "There are no uncommitted changes to move",
    });
    write(repo, "a.txt", "change");
    await scene.call("sessions.archive", { session, archived: true });
    expect((await move()).code).toBe("session_archived");
    await scene.call("sessions.archive", { session, archived: false });
    await scene.call("sessions.send", { session, text: "go" });
    expect((await move()).code).toBe("session_busy");
    await vi.waitFor(() => expect(scene.agent.last().turns).toEqual(["go"]));
    scene.agent.report({ type: "turn-ended", outcome: "done" });
    const tools = scene.toolOptions.sessions();
    tools.setHold(session, { reason: "Wait", until: scene.clock.now() + 10000 });
    expect((await move()).code).toBe("session_busy");
    tools.setHold(session, undefined);
    expect(branches()).toEqual(["main"]);
    expect(worktreeList()).toEqual([repo]);
    const tree = await scene.start();
    expect(await move(tree)).toEqual({
      code: "invalid_params",
      message: "This session already has a worktree",
    });
    expect(status()).toBe(" M a.txt\n");
  });

  test.each(["rebase-merge", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "BISECT_LOG"])(
    "refuses the operation marked by %s",
    async (file) => {
      const scene = await open();
      const session = await inProject(scene);
      write(repo, ".git/" + file, "");
      write(repo, "a.txt", "dirty");
      await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
        code: "operation_in_progress",
      });
      expect(privateRefs()).toBe("");
      expect(branches()).toEqual(["main"]);
    },
  );

  test("refuses conflicts anywhere in the index", async () => {
    git(env, repo, "checkout", "-b", "other");
    write(repo, "a.txt", "other");
    commitAll(env, repo);
    git(env, repo, "checkout", "main");
    write(repo, "a.txt", "one more");
    commitAll(env, repo);
    expect(() => git(env, repo, "merge", "other")).toThrow();
    rmSync(join(repo, ".git", "MERGE_HEAD"));
    const scene = await open();
    const session = await inProject(scene);
    await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
      code: "operation_in_progress",
      message: expect.stringContaining("conflict"),
    });
    expect(status()).toContain("UU a.txt");
  });

  test("refuses missing or old Git, missing folders, non-repositories and unborn HEAD", async () => {
    const plain = join(root, "plain");
    mkdirSync(plain);
    const scene = await open();
    const session = await inProject(scene, await scene.add(plain));
    const attempt = () => failure(scene.call("sessions.moveToWorktree", { session }));
    expect((await attempt()).code).toBe("not_a_repository");
    initRepository(env, plain);
    expect(await attempt()).toMatchObject({
      code: "not_found",
      message: expect.stringContaining("no commit"),
    });
    rmSync(plain, { recursive: true });
    expect((await attempt()).code).toBe("not_found");
    const bin = join(root, "bin");
    writeGitWrapper(bin, env, "echo git version 2.33.9; exit 0");
    for (const PATH of [bin, join(root, "missing")]) {
      const missing = await open({ environment: { ...env, PATH } });
      await expect(
        missing.call("sessions.moveToWorktree", { session: await inProject(missing) }),
      ).rejects.toMatchObject({ code: "git_unavailable" });
    }
  });

  test("refuses invalid and taken names and rolls back a session folder absent from HEAD", async () => {
    const scene = await open();
    write(repo, "new/a", "new");
    const session = await inProject(scene, await scene.add(join(repo, "new")));
    for (const [branch, code] of [
      ["..", "invalid_branch"],
      ["main", "branch_exists"],
      ["feature", "not_found"],
    ]) {
      await expect(
        scene.call("sessions.moveToWorktree", { session, branch }),
      ).rejects.toMatchObject({ code });
      expect(status()).toBe("?? new/a\n");
      expect(branches()).toEqual(["main"]);
      expect(worktreeList()).toEqual([repo]);
      expect(privateRefs()).toBe("");
    }
  });

  test("counts busy sessions in the same checkout, but allows another linked checkout", async () => {
    write(repo, "nested/x", "x");
    commitAll(env, repo);
    const scene = await open();
    const other = await inProject(scene, await scene.add(join(repo, "nested")));
    const own = await inProject(scene);
    const session = await inProject(scene);
    const tree = await scene.start();
    const hold = (id: string) =>
      scene.toolOptions
        .sessions()
        .setHold(id, { reason: "testing", until: scene.clock.now() + 10000 });
    write(repo, "a.txt", "change");
    hold(tree);
    hold(own);
    await scene.call("sessions.send", { session: other, text: "work" });
    expect(await failure(scene.call("sessions.moveToWorktree", { session }))).toMatchObject({
      code: "session_busy",
      message: expect.stringContaining("(2)"),
    });
    scene.toolOptions.sessions().setHold(own, undefined);
    await vi.waitFor(() => expect(scene.agent.last().turns).toHaveLength(1));
    scene.agent.report({ type: "turn-ended", outcome: "done" });
    expect((await scene.call("sessions.moveToWorktree", { session })).left.count).toBe(0);
  });

  test("the private ref protects raw and staged states before branch creation, excluding source actions and writes", async () => {
    const steps = steppedGit(["branch --no-track"]);
    const scene = await open({ environment: steps.environment });
    const session = await inProject(scene);
    const other = await inProject(scene);
    write(repo, "a.txt", "staged");
    git(env, repo, "add", "a.txt");
    write(repo, "a.txt", "later");
    const moving = scene.call("sessions.moveToWorktree", { session });
    await waitForStep(steps, "branch --no-track");
    const ref = privateRefs().trim().split("\t")[1]!;
    expect(ref).toMatch(/^refs\/whaleshark\/moves\//);
    expect(git(env, repo, "show", ref + ":a.txt")).toBe("later");
    expect(git(env, repo, "show", ref + "^2:a.txt")).toBe("staged");
    expect(moveRow(scene)?.phase).toBe("saved");
    expect(branches()).toEqual(["main"]);
    for (const id of [session, other]) {
      expect(() =>
        scene.toolOptions
          .sessions()
          .setHold(id, { reason: "hold", until: scene.clock.now() + 10000 }),
      ).toThrow();
      await expect(scene.call("sessions.compact", { session: id })).rejects.toMatchObject({
        code: "session_busy",
      });
      await expect(
        scene.call("sessions.send", { session: id, text: "sent" }),
      ).rejects.toMatchObject({ code: "session_busy" });
    }
    await expect(scene.call("sessions.archive", { session, archived: true })).rejects.toMatchObject(
      { code: "session_busy" },
    );
    await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
      code: "session_busy",
    });
    await expect(scene.call("git.stage", { target: { session }, all: true })).rejects.toMatchObject(
      { code: "git_busy" },
    );
    await expect(scene.call("sessions.moveToWorktree", { session: other })).rejects.toMatchObject({
      code: "git_busy",
    });
    steps.open("branch --no-track");
    await moving;
    expect(status()).toBe("");
    expect(privateRefs()).toBe("");
  });

  test("shares the limit of four starts including waits", async () => {
    const steps = steppedGit(["worktree add"]);
    const scene = await open({ environment: steps.environment });
    const session = await inProject(scene);
    write(repo, "a.txt", "dirty");
    const moving = scene.call("sessions.moveToWorktree", { session });
    await waitForStep(steps, "worktree add");
    const starts = Array.from({ length: 3 }, (_, i) => scene.start({ branch: "other-" + i }));
    await vi.waitFor(() =>
      expect(
        steps.calls().filter((line) => line.includes("--git-common-dir")).length,
      ).toBeGreaterThanOrEqual(5),
    );
    await expect(
      scene.call("sessions.moveToWorktree", { session: await inProject(scene) }),
    ).rejects.toMatchObject({ code: "git_busy", message: worktreeStartsBusyMessage });
    await expect(scene.start()).rejects.toMatchObject({ code: "git_busy" });
    steps.open("worktree add");
    await Promise.all([moving, ...starts]);
  });

  test("10,001 changed paths fail before saving anything", async () => {
    const scene = await open();
    for (let i = 0; i <= 10000; i++) write(repo, "new/" + i);
    await expect(
      scene.call("sessions.moveToWorktree", { session: await inProject(scene) }),
    ).rejects.toMatchObject({ code: "too_large", message: expect.stringContaining("10,000") });
    expect(privateRefs()).toBe("");
    expect(branches()).toEqual(["main"]);
  });

  test("the final source comparison catches an extra untracked file and a later save", async () => {
    const steps = steppedGit(["cat-file"]);
    const scene = await open({ environment: steps.environment });
    const session = await inProject(scene);
    write(repo, "a.txt", "first");
    const moving = scene.call("sessions.moveToWorktree", { session });
    await waitForStep(steps, "cat-file");
    write(repo, "a.txt", "later");
    write(repo, "extra", "new");
    steps.open("cat-file");
    await expect(moving).rejects.toMatchObject({ code: "changed" });
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("later");
    expect(status()).toContain("?? extra");
    expect(worktreeList()).toEqual([repo]);
    expect(privateRefs()).toBe("");
    expect(branches()).toEqual(["main"]);
  });

  test("a mismatch on destination read-back cannot clear the source", async () => {
    const scene = await open();
    write(repo, "a.txt", "original");
    const read = originalFileMethod("read");
    let wrong = false;
    vi.spyOn(MoveFiles.prototype, "read").mockImplementation(async function (
      this: MoveFiles,
      ...args
    ) {
      const [folder, path] = args;
      if (!wrong && folder !== repo && path === "a.txt" && existsSync(join(folder, ".git"))) {
        wrong = true;
        write(folder, path, "OriginAl");
        const mismatch = await read.call(this, ...args);
        write(folder, path, "original");
        return mismatch;
      }
      return read.call(this, ...args);
    });
    await expect(
      scene.call("sessions.moveToWorktree", { session: await inProject(scene) }),
    ).rejects.toMatchObject({ code: "git_failed" });
    expect(wrong).toBe(true);
    expect(status()).toBe(" M a.txt\n");
    expect(branches()).toEqual(["main"]);
    expect(worktreeList()).toEqual([repo]);
  });

  test("later edits, a staged write and a replaced link survive clearing, with at most 20 paths reported", async () => {
    const scene = await open();
    for (let i = 0; i < 22; i++) write(repo, "file" + i, "work");
    write(repo, "a.txt", "new");
    symlinkSync("a.txt", join(repo, "link"));
    atPhase(scene, "applied", () => {
      for (let i = 0; i < 22; i++) write(repo, "file" + i, "later");
      git(env, repo, "add", "file1");
      rmSync(join(repo, "link"));
      symlinkSync("later", join(repo, "link"));
    });
    const result = await scene.call("sessions.moveToWorktree", { session: await inProject(scene) });
    expect(result.left.count).toBe(23);
    expect(result.left.paths).toHaveLength(20);
    expect(readlinkSync(join(repo, "link"))).toBe("later");
    expect(readFileSync(join(repo, "file0"), "utf8")).toBe("later");
    expect(git(env, repo, "show", ":file1")).toBe("later");
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("one\n");
  });

  test("an unavailable destination stays protected across two restarts and recovers without starting a turn", async () => {
    const scene = await open();
    const session = await inProject(scene);
    write(repo, "a.txt", "pending");
    let folder = "";
    atPhase(scene, "applied", () => {
      folder = worktreeList().find((path) => path !== repo)!;
      renameSync(folder, folder + "-away");
    });
    await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
      code: "git_failed",
      message: expect.stringContaining("pending"),
    });
    expect(moveRow(scene)?.phase).toBe("applied");
    const ref = privateRefs();
    expect(ref).not.toBe("");
    let current = scene;
    for (let i = 0; i < 2; i++) {
      current = await restartMove(current);
      expect(moveRow(current)?.phase).toBe("applied");
      expect(privateRefs()).toBe(ref);
      await expect(current.call("sessions.send", { session, text: "go" })).rejects.toMatchObject({
        code: "session_busy",
      });
      expect(current.agent.opened).toEqual([]);
    }
    renameSync(folder + "-away", folder);
    const next = await restartMove(scene);
    expect(await next.details(session)).toMatchObject({ folder, state: "ready" });
    expect(readFileSync(join(folder, "a.txt"), "utf8")).toBe("pending");
    expect(privateRefs()).toBe("");
    expect(moveRow(next)).toBeUndefined();
    expect(next.agent.opened).toEqual([]);
  });

  test.each(["saving", "saved", "applied", "done"])(
    "a failed %s transaction cannot lose the source or the recovery copy",
    async (phase) => {
      const scene = await open();
      const session = await inProject(scene);
      write(repo, "a.txt", "pending");
      const event = phase === "saving" ? "INSERT" : "UPDATE OF phase";
      scene.db.exec(
        "CREATE TRIGGER fail_phase BEFORE " +
          event +
          " ON worktree_moves WHEN NEW.phase='" +
          phase +
          "' BEGIN SELECT RAISE(ABORT,'disk error'); END",
      );
      await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
        code: "git_failed",
      });
      expect(scene.failed).toHaveLength(1);
      if (phase === "done") {
        expect(moveRow(scene)?.phase).toBe("applied");
        expect(privateRefs()).not.toBe("");
        expect(status()).toBe("");
        write(repo, "a.txt", "later");
        scene.db.exec("DROP TRIGGER fail_phase");
        const next = await restartMove(scene);
        expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("later");
        expect((await next.details(session)).state).toBe("ready");
        const again = await open({ db: scene.db });
        expect((await again.details(session)).state).toBe("ready");
      } else {
        expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("pending");
        expect(worktreeList()).toEqual([repo]);
        expect(branches()).toEqual(["main"]);
      }
      expect(moveRow(scene)).toBeUndefined();
      expect(privateRefs()).toBe("");
    },
  );
});

describe("requests to move at turn end", () => {
  test("the last successful request runs first and resumes the same conversation for a queued follow-up", async () => {
    const scene = await open();
    const session = await inProject(scene);
    const { move } = toolsFor(scene, session);
    expect(await move()).toMatchObject({ error: expect.stringContaining("no turn") });
    write(repo, "a.txt", "work");
    await scene.call("sessions.send", { session, text: "begin" });
    await vi.waitFor(() => expect(scene.agent.last().turns).toEqual(["begin"]));
    const first = scene.agent.last();
    scene.agent.report({ type: "reference", reference: "conversation" });
    for (const branch of ["first", "last"])
      expect(await move({ branch })).toEqual({ text: '{"pending":true}' });
    expect(await move({ session })).toHaveProperty("error");
    expect(await move({ branch: "cancelled" }, AbortSignal.abort())).toHaveProperty("error");
    await scene.call("sessions.send", { session, text: "next", delivery: "queue" });
    expect(worktreeList()).toEqual([repo]);
    scene.agent.report({ type: "turn-ended", outcome: "done" });
    await expect(scene.call("sessions.send", { session, text: "racing" })).rejects.toMatchObject({
      code: "session_busy",
    });
    await vi.waitFor(() => expect(scene.agent.opened).toHaveLength(2), { timeout: 20000 });
    const details = await scene.details(session);
    expect(details.branch).toBe("last");
    expect(first.closes).toBe(1);
    expect(scene.agent.last().options).toMatchObject({
      reference: "conversation",
      folder: details.sessionFolder,
      sessionId: session,
    });
    expect(scene.agent.last().turns).toEqual(["next"]);
    const { items } = await scene.call("timeline.fetch", { session });
    expect(items.slice(-2)).toMatchObject([
      { kind: "notice", text: expect.stringContaining("last") },
      { kind: "user", text: "next" },
    ]);
    expect(await scene.call("git.status", { target: { session } })).toMatchObject({
      folder: details.sessionFolder,
    });
  });

  test.each(["failed", "interrupted", "held", "clean"] as const)(
    "a %s turn or refusal leaves follow-ups alone and adds one notice",
    async (reason) => {
      const scene = await open();
      const session = await inProject(scene);
      await scene.call("sessions.send", { session, text: "begin" });
      await vi.waitFor(() => expect(scene.agent.last().turns).toHaveLength(1));
      if (reason !== "clean") write(repo, "a.txt", "work");
      expect(await toolsFor(scene, session).move()).toHaveProperty("text");
      await scene.call("sessions.send", { session, text: "queued", delivery: "queue" });
      if (reason === "held")
        scene.toolOptions
          .sessions()
          .setHold(session, { until: scene.clock.now() + 60000, reason: "held" });
      scene.agent.report(
        reason === "failed"
          ? { type: "turn-ended", outcome: "failed", error: "failure" }
          : { type: "turn-ended", outcome: reason === "interrupted" ? reason : "done" },
      );
      await vi.waitFor(
        async () =>
          expect(
            (await scene.call("timeline.fetch", { session })).items.filter(
              (item) => item.kind === "notice",
            ),
          ).toHaveLength(1),
        { timeout: 10000 },
      );
      expect((await scene.data(session)).queue?.count).toBe(1);
      expect(worktreeList()).toEqual([repo]);
      expect(scene.agent.last().turns).toEqual(["begin"]);
    },
  );

  test.each(["cancel", "revoke", "end", "timeout"])(
    "%s during preflight cannot register a move on this or a later turn",
    async (reason) => {
      const steps = steppedGit(["rev-parse"]);
      const clock = new TestClock();
      const scene = await open({ environment: steps.environment, clock });
      const session = await inProject(scene);
      write(repo, "a.txt", "change");
      await scene.call("sessions.send", { session, text: "first" });
      await vi.waitFor(() => expect(scene.agent.last().turns).toHaveLength(1));
      const controller = new AbortController();
      const { grant, tokens, move } = toolsFor(scene, session);
      const call = move({}, controller.signal);
      await waitForStep(steps, "rev-parse");
      if (reason === "cancel") controller.abort();
      else if (reason === "revoke") {
        tokens.remove(grant);
        endCalls(grant, agentClosedText);
      } else if (reason === "timeout") {
        clock.advance(29999);
        expect(controller.signal.aborted).toBe(false);
        clock.advance(1);
      } else {
        scene.agent.report({ type: "turn-ended", outcome: "done" });
        await scene.call("sessions.send", { session, text: "second" });
        steps.open("rev-parse");
      }
      expect(await call).toHaveProperty("error");
      steps.open("rev-parse");
      scene.agent.report({ type: "turn-ended", outcome: "done" });
      await scene.call("sessions.archive", { session, archived: true });
      expect(scene.logs.filter((line) => line.includes("session_move_to_worktree"))).toHaveLength(
        1,
      );
      expect(scene.logs.some((line) => line.startsWith("Worktree move "))).toBe(false);
      expect(scene.failed).toEqual([]);
    },
  );
});

test("a Git read returning a cut listing never creates a branch or moves a file", async () => {
  const scene = await open();
  const spy = vi.spyOn(MoveGit.prototype, "records");
  let cut = false;
  spy.mockImplementationOnce(async function (this: MoveGit, args) {
    const run = this.run;
    spy.mockRestore();
    this.run = async (command) => {
      cut = true;
      return { ...(await run(command)), cut: true };
    };
    return this.records(args);
  });
  const session = await inProject(scene);
  write(repo, "a.txt", "change");
  await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
    code: "git_failed",
  });
  expect(branches()).toEqual(["main"]);
  expect(status()).toBe(" M a.txt\n");
  expect(cut).toBe(true);
});

describe("move snapshots and restart boundaries", () => {
  test("leaves submodule checkouts alone even when Git normally ignores them, listing only twenty", async () => {
    for (let i = 0; i < 21; i++) {
      const name = "module-" + i;
      const folder = join(repo, name);
      initRepository(env, folder);
      write(folder, "file", "inside");
      commitAll(env, folder);
      git(env, repo, "update-index", "--add", "--cacheinfo", "160000," + head(folder) + "," + name);
      write(folder, "file", "local edits");
    }
    git(env, repo, "commit", "-m", "modules");
    git(env, repo, "config", "diff.ignoreSubmodules", "all");
    const scene = await open();
    write(repo, "a.txt", "move this");
    const session = await inProject(scene);
    const result = await scene.call("sessions.moveToWorktree", { session });
    expect(result.moved.paths).toBe(1);
    expect(result.submodules.count).toBe(21);
    expect(result.submodules.paths).toHaveLength(20);
    expect(readFileSync(join(repo, "module-0", "file"), "utf8")).toBe("local edits");
    expect(existsSync(join((await scene.details(session)).folder, "module-0", "file"))).toBe(false);
  });

  test("carries actual raw bytes even when Git normalises line endings, and swaps a file with a folder", async () => {
    write(repo, ".gitattributes", "*.txt text eol=lf\n");
    write(repo, "dir/file", "old");
    commitAll(env, repo);
    write(repo, "a.txt", "one\r\n");
    rmSync(join(repo, "dir"), { recursive: true });
    write(repo, "dir", "new file");
    const scene = await open();
    const session = await inProject(scene);
    const { left } = await scene.call("sessions.moveToWorktree", { session });
    expect(left.count).toBe(0);
    const { folder } = await scene.details(session);
    expect(readFileSync(join(folder, "a.txt"), "utf8")).toBe("one\r\n");
    expect(readFileSync(join(folder, "dir"), "utf8")).toBe("new file");
    expect(readFileSync(join(repo, "dir/file"), "utf8")).toBe("old");
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("one\n");
  });

  test("an index a move cannot represent and a nested repository are never copied or cleared", async () => {
    const scene = await open();
    const session = await inProject(scene);
    write(repo, "intent", "value");
    git(env, repo, "add", "--intent-to-add", "intent");
    const before = status();
    await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
      code: "git_failed",
    });
    expect(status()).toBe(before);
    git(env, repo, "reset", "--", "intent");
    const nested = join(repo, "nested");
    initRepository(env, nested);
    write(nested, "untracked", "private");
    await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
      code: "git_failed",
    });
    expect(branches()).toEqual(["main"]);
    expect(privateRefs()).toBe("");
    expect(readFileSync(join(nested, "untracked"), "utf8")).toBe("private");
  });

  test("a held index lock is preserved and later work is counted, never overwritten", async () => {
    const scene = await open();
    write(repo, "a.txt", "pending");
    git(env, repo, "add", "a.txt");
    atPhase(scene, "applied", () => write(repo, ".git/index.lock", "someone else"));
    const result = await scene.call("sessions.moveToWorktree", { session: await inProject(scene) });
    expect(result.left).toEqual({ count: 1, paths: ["a.txt"] });
    expect(git(env, repo, "show", ":a.txt")).toBe("pending");
    expect(readFileSync(join(repo, ".git/index.lock"), "utf8")).toBe("someone else");
  });

  test("a changed HEAD after applied leaves every source path alone", async () => {
    const scene = await open();
    write(repo, "a.txt", "to move");
    atPhase(scene, "applied", () => git(env, repo, "checkout", "--detach"));
    const result = await scene.call("sessions.moveToWorktree", { session: await inProject(scene) });
    expect(result.left).toEqual({ count: 1, paths: ["a.txt"] });
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("to move");
  });

  test.each(["displacement", "leftovers"])(
    "recovery stops before clearing files with malformed %s",
    async (column) => {
      const scene = await open();
      const session = await inProject(scene);
      write(repo, "a.txt", "pending");
      scene.db.exec(
        "CREATE TRIGGER partial BEFORE UPDATE OF index_cleared ON worktree_moves BEGIN SELECT RAISE(ABORT,'partial'); END",
      );
      await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
        message: expect.stringContaining("pending"),
      });
      scene.db.exec("DROP TRIGGER partial");
      scene.db.prepare("UPDATE worktree_moves SET " + column + " = ?").run("{}");
      const next = await open({ db: scene.db });
      await vi.waitFor(() => expect(next.failed).toHaveLength(1));
      expect(moveRow(next)?.phase).toBe("applied");
      expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("pending");
    },
  );

  test.each(["index_cleared", "cleared"])(
    "recovery after the %s checkpoint distinguishes the two saved states and leaves later changes",
    async (column) => {
      const scene = await open();
      const session = await inProject(scene);
      write(repo, "a.txt", "staged");
      git(env, repo, "add", "a.txt");
      write(repo, "a.txt", "unstaged");
      write(repo, "z", "untracked");
      scene.db.exec(
        "CREATE TRIGGER partial BEFORE UPDATE OF " +
          column +
          " ON worktree_moves BEGIN SELECT RAISE(ABORT,'partial'); END",
      );
      await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
        message: expect.stringContaining("pending"),
      });
      expect(moveRow(scene)?.phase).toBe("applied");
      expect(git(env, repo, "show", ":a.txt")).toBe("one\n");
      scene.db.exec("DROP TRIGGER partial");
      write(repo, "z", "after");
      const next = await restartMove(scene);
      expect(status()).toBe("?? z\n");
      expect(readFileSync(join(repo, "z"), "utf8")).toBe("after");
      const { folder } = await next.details(session);
      expect(git(env, folder, "show", ":a.txt")).toBe("staged");
      expect(readFileSync(join(folder, "a.txt"), "utf8")).toBe("unstaged");
      expect(privateRefs()).toBe("");
      expect(next.logs.join("\n")).toContain("left 1");
    },
  );

  test.each(["saving", "saved"])(
    "recovery retries a failed rollback of %s without ordinary recovery deleting its worktree",
    async (phase) => {
      write(repo, "a.txt", "pending");
      const bin = join(root, "injected");
      writeGitWrapper(
        bin,
        env,
        'case " $* " in *" ' +
          (phase === "saving" ? "update-ref --no-deref" : "worktree unlock") +
          ' "*) exit 1;; esac',
      );
      const scene = await open({ environment: { ...env, PATH: pathWith(env, bin) } });
      const session = await inProject(scene);
      scene.db.exec(
        "CREATE TRIGGER fail_rollback BEFORE UPDATE OF phase ON worktree_moves WHEN NEW.phase='failed' BEGIN SELECT RAISE(ABORT,'rollback'); END",
      );
      await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
        code: "git_failed",
      });
      expect(moveRow(scene)?.phase).toBe(phase);
      expect(rows(scene, "worktrees")).toMatchObject([{ state: "creating" }]);
      expect(privateRefs() !== "").toBe(phase === "saved");
      scene.db.exec("DROP TRIGGER fail_rollback");
      const next = await restartMove(scene);
      expect(next.logs.join("\n")).not.toContain("a start left unfinished");
      expect(moveRow(next)).toBeUndefined();
      expect(privateRefs()).toBe("");
      expect(branches()).toEqual(["main"]);
      expect(status()).toBe(" M a.txt\n");
      expect(worktreeList()).toEqual([repo]);
      expect(rows(await open({ db: scene.db }), "worktrees")).toEqual([]);
    },
  );

  test("only the expected ref is removed, including on repeated cleanup after done", async () => {
    const bin = join(root, "ref");
    writeGitWrapper(bin, env, 'case " $* " in *" update-ref --no-deref -d "*) exit 1;; esac');
    const scene = await open({ environment: { ...env, PATH: pathWith(env, bin) } });
    const session = await inProject(scene);
    write(repo, "a.txt", "work");
    await scene.call("sessions.moveToWorktree", { session });
    expect(moveRow(scene)?.phase).toBe("done");
    const ref = privateRefs().trim().split("\t")[1]!;
    const tip = head(repo, ref);
    expect(scene.logs.join(" ")).toContain(ref);
    git(env, repo, "update-ref", ref, head(repo));
    write(repo, "a.txt", "after");
    const retry = await restartMove(scene);
    expect(head(repo, ref)).toBe(head(repo));
    expect(moveRow(retry)?.phase).toBe("done");
    git(env, repo, "update-ref", ref, tip);
    const next = await restartMove(retry);
    expect(privateRefs()).toBe("");
    expect(moveRow(next)).toBeUndefined();
    expect((await next.details(session)).state).toBe("ready");
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("after");
  });

  test.each(["before", "after"])(
    "a deadline %s the applied transaction protects the remaining paths",
    async (when) => {
      const clock = new TestClock();
      const scene = await open({ clock });
      const session = await inProject(scene);
      write(repo, "a.txt", "work");
      atPhase(scene, when === "before" ? "saved" : "applied", () => clock.jump(600001));
      const moving = scene.call("sessions.moveToWorktree", { session });
      if (when === "before") {
        await expect(moving).rejects.toMatchObject({ code: "timed_out" });
        expect(branches()).toEqual(["main"]);
        expect(worktreeList()).toEqual([repo]);
      } else expect((await moving).left).toEqual({ count: 1, paths: ["a.txt"] });
      expect(privateRefs()).toBe("");
      expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("work");
    },
  );
});

test("move copies skip nested repositories even when the entire folder is ignored and listed", async () => {
  const scene = await open();
  write(repo, ".gitignore", ".env\nignored/\n");
  commitAll(env, repo);
  const nested = join(repo, "ignored");
  initRepository(env, nested);
  write(nested, "inside", "private");
  await scene.call("projects.setWorktreeSettings", {
    project: scene.project,
    copyIgnored: ["ignored"],
  });
  write(repo, "a.txt", "change");
  const session = await inProject(scene);
  const result = await scene.call("sessions.moveToWorktree", { session });
  expect(result.copied.files).toBe(0);
  expect(existsSync(join((await scene.details(session)).folder, "ignored", "inside"))).toBe(false);
  expect(readFileSync(join(nested, "inside"), "utf8")).toBe("private");
});

test("a secret in a branch is refused and a supplied hint is scrubbed before the move, notice and log", async () => {
  const scene = await open();
  const session = await inProject(scene);
  const { move } = toolsFor(scene, session);
  write(repo, "a.txt", "work");
  await scene.call("sessions.send", { session, text: "begin" });
  await vi.waitFor(() => expect(scene.agent.last().turns).toHaveLength(1));
  const secret = "keepitprivate";
  const pending = scene.toolOptions
    .sessions()
    .askForSecret(session, { label: "Test", reason: null }, new AbortController().signal);
  await scene.call("sessions.answer", {
    session,
    request: (await scene.data(session)).request!.id,
    answer: { kind: "secret", value: secret },
  });
  await pending;
  const rejected = await move({ branch: "work-" + secret });
  expect(rejected).toMatchObject({ error: expect.stringContaining("invalid_input") });
  expect(await move({ hint: "work " + secret })).toHaveProperty("text");
  scene.agent.report({ type: "turn-ended", outcome: "done" });
  await vi.waitFor(
    async () =>
      expect((await scene.call("timeline.fetch", { session })).items.at(-1)).toMatchObject({
        kind: "notice",
      }),
    { timeout: 20000 },
  );
  const { branch } = await scene.details(session);
  expect(branch).toBe("ws/work-secret");
  expect(
    JSON.stringify([
      rejected,
      scene.logs,
      scene.db.prepare("SELECT body FROM timeline_items").all(),
    ]),
  ).not.toContain(secret);
  expect(scene.logs.filter((line) => line.includes("session_move_to_worktree"))).toHaveLength(2);
  expect(scene.logs.filter((line) => line.startsWith("Worktree move "))).toHaveLength(1);
  expect(scene.logs.join(" ")).not.toContain(branch);
});

test("held steer entries stay held when a move starts after the turn", async () => {
  const scene = await open();
  const session = await inProject(scene);
  write(repo, "a.txt", "work");
  await scene.call("sessions.send", { session, text: "begin" });
  await vi.waitFor(() => expect(scene.agent.last().turns).toHaveLength(1));
  await scene.call("sessions.send", { session, text: "steer", delivery: "steer" });
  scene.agent.report({
    type: "message-pending",
    key: scene.agent.last().steers[0]!.key,
    pending: true,
  });
  expect(await toolsFor(scene, session).move()).toHaveProperty("text");
  scene.agent.report({ type: "turn-ended", outcome: "done" });
  await vi.waitFor(
    async () =>
      expect((await scene.call("timeline.fetch", { session })).items.at(-1)).toMatchObject({
        kind: "notice",
      }),
    { timeout: 20000 },
  );
  expect((await scene.data(session)).worktree?.state).toBe("ready");
  expect((await scene.call("sessions.queue", { session })).entries).toMatchObject([
    { kind: "follow-up", text: "steer" },
  ]);
  expect(
    scene.db.prepare("SELECT kind FROM queue_entries WHERE session_id = ?").get(session),
  ).toEqual({ kind: "held" });
  expect(scene.agent.opened).toHaveLength(1);
});

test("a changed destination and failed rollback retain the ref and the session claim until a safe retry", async () => {
  const steps = steppedGit(["cat-file"]);
  const scene = await open({ environment: steps.environment });
  const session = await inProject(scene);
  write(repo, "a.txt", "work");
  const moving = scene.call("sessions.moveToWorktree", { session });
  await waitForStep(steps, "cat-file");
  const folder = worktreeList().find((path) => path !== repo)!;
  write(folder, "a.txt", "edited after verification");
  write(repo, "a.txt", "later");
  steps.open("cat-file");
  await expect(moving).rejects.toMatchObject({ message: expect.stringContaining("pending") });
  expect(privateRefs()).not.toBe("");
  expect(moveRow(scene)?.phase).toBe("saved");
  const next = await restartMove(scene);
  expect(readFileSync(join(folder, "a.txt"), "utf8")).toBe("edited after verification");
  await expect(next.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
    code: "session_busy",
  });
  write(folder, "a.txt", "work");
  await restartMove(next);
  expect(worktreeList()).toEqual([repo]);
  expect(privateRefs()).toBe("");
  expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("later");
});

test("clearing preserves an entire replacement folder, even with the same file bytes", async () => {
  const scene = await open();
  write(repo, "src/file", "old");
  commitAll(env, repo);
  write(repo, "src/file", "dirty");
  atPhase(scene, "applied", () => {
    renameSync(join(repo, "src"), join(root, "previous"));
    write(repo, "src/file", "dirty");
  });
  const session = await inProject(scene);
  const result = await scene.call("sessions.moveToWorktree", { session });
  expect(result.left).toEqual({ count: 1, paths: ["src/file"] });
  for (const path of [join(repo, "src"), join(root, "previous")])
    expect(readFileSync(join(path, "file"), "utf8")).toBe("dirty");
});

test("a growing file fails during the bounded read", async () => {
  const path = join(repo, "large");
  writeFileSync(path, Buffer.alloc(1024 * 1024));
  let checks = 0;
  const files = new MoveFiles(head(repo), () => {
    if (++checks === 3) truncateSync(path, 1024 * 1024 + 1);
  });
  await expect(files.read(repo, "large")).rejects.toMatchObject({ code: "changed" });
});

test("a save between the first comparison and removal is restored to its original name", async () => {
  const path = join(repo, "a.txt");
  const expected = await new MoveFiles(head(repo), () => {}).read(repo, "a.txt");
  let checks = 0;
  const files = new MoveFiles(head(repo), () => {
    if (++checks === 4) writeFileSync(path, "just saved");
  });
  await expect(files.replace(repo, "a.txt", expected, null, "", false)).rejects.toMatchObject({
    code: "changed",
  });
  expect(readFileSync(path, "utf8")).toBe("just saved");
  expect(readdirSync(repo).filter((name) => name.startsWith(".whaleshark-"))).toEqual([]);
});

test("a fifth simultaneous move is refused and can be retried when the other four release their places", async () => {
  const steps = steppedGit(["branch --no-track"]);
  const scene = await open({ environment: steps.environment });
  const sessions: string[] = [];
  for (let i = 0; i < 5; i++) {
    const path = join(root, "project-" + i);
    initRepository(env, path);
    write(path, "a", "base");
    commitAll(env, path);
    write(path, "a", "edit");
    sessions.push(await inProject(scene, await scene.add(path)));
  }
  const move = (session: string) => scene.call("sessions.moveToWorktree", { session });
  const running = Promise.allSettled(sessions.slice(0, 4).map(move));
  try {
    await waitForStep(steps, "branch --no-track", 4);
    await expect(move(sessions[4]!)).rejects.toMatchObject({
      code: "git_busy",
      message: worktreeStartsBusyMessage,
    });
  } finally {
    steps.open("branch --no-track");
    await running;
  }
  for (const result of await running)
    expect(result).toMatchObject({ status: "fulfilled", value: { moved: { paths: 1 } } });
  expect(
    scene.logs.filter(
      (line) =>
        line.startsWith("Worktree move ") &&
        line.includes(sessions[4]!) &&
        line.includes("git_busy"),
    ),
  ).toHaveLength(1);
  expect((await move(sessions[4]!)).moved.paths).toBe(1);
});

test("a new index entry after the index checkpoint protects the working file too", async () => {
  const scene = await open();
  const session = await inProject(scene);
  write(repo, "a.txt", "draft");
  scene.db.function("stage_file", () => {
    git(env, repo, "add", "a.txt");
    return null;
  });
  scene.db.exec(
    "CREATE TRIGGER stage_file AFTER UPDATE OF index_cleared ON worktree_moves BEGIN SELECT stage_file(); END",
  );
  const moved = await scene.call("sessions.moveToWorktree", { session });
  expect(moved.left).toEqual({ count: 1, paths: ["a.txt"] });
  expect(git(env, repo, "show", ":a.txt")).toBe("draft");
  expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("draft");
});

test.each(["branch --no-track", "worktree add"])(
  "a failure at %s releases the branch, recovery ref and claim",
  async (step) => {
    const bin = join(root, "fail-creation");
    writeGitWrapper(bin, env, 'case " $* " in *" ' + step + ' "*) exit 1;; esac');
    const scene = await open({ environment: { ...env, PATH: pathWith(env, bin) } });
    const session = await inProject(scene);
    write(repo, "a.txt", "dirty");
    await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
      code: "git_failed",
    });
    expect(privateRefs()).toBe("");
    expect(moveRow(scene)).toBeUndefined();
    expect(branches()).toEqual(["main"]);
    expect(worktreeList()).toEqual([repo]);
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("dirty");
    await scene.turnDone(session);
  },
);

test("an interrupted worktree add with its own lock but no index or checkout can be undone", async () => {
  const steps = steppedGit(["worktree add"]);
  const scene = await open({ environment: steps.environment });
  const session = await inProject(scene);
  write(repo, "a.txt", "pending");
  const moving = scene.call("sessions.moveToWorktree", { session });
  await waitForStep(steps, "worktree add");
  const { id, folder, branch } = rows(scene, "worktrees")[0] as {
    id: string;
    folder: string;
    branch: string;
  };
  git(
    env,
    repo,
    "worktree",
    "add",
    "--lock",
    "--reason",
    "Whaleshark is making the worktree " + id,
    "--no-checkout",
    folder,
    branch,
  );
  expect(existsSync(join(folder, "a.txt"))).toBe(false);
  steps.open("worktree add");
  await expect(moving).rejects.toMatchObject({ code: "git_failed" });
  expect(moveRow(scene)).toBeUndefined();
  expect(privateRefs()).toBe("");
  expect(worktreeList()).toEqual([repo]);
  expect(branches()).toEqual(["main"]);
  expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("pending");
});

describe("move review", () => {
  test("a save through an open descriptor during final confirmation survives clearing", async () => {
    const path = join(repo, "draft");
    write(repo, "draft", "draft");
    const fd = openSync(path, "r+");
    const files = new MoveFiles(head(repo), () => {});
    const expected = await files.read(repo, "draft");
    let checks = 0;
    try {
      await expect(
        files.replace(repo, "draft", expected, null, "", false, false, undefined, async () => {
          if (++checks === 3) writeSync(fd, "later", 0);
        }),
      ).rejects.toMatchObject({ code: "changed" });
      expect(readFileSync(path, "utf8")).toBe("later");
    } finally {
      closeSync(fd);
    }
  });

  test.each(["edit", "delete"])(
    "rollback preserves a destination %s after publication",
    async (change) => {
      const scene = await open();
      write(repo, "a.txt", "dirty");
      const original = originalFileMethod("replace");
      vi.spyOn(MoveFiles.prototype, "replace").mockImplementation(async function (
        this: MoveFiles,
        ...args
      ) {
        await original.call(this, ...args);
        if (args[0] !== repo && args[3] && args[1] === "a.txt") {
          if (change === "edit") write(args[0], "a.txt", "later");
          else rmSync(join(args[0], "a.txt"));
          write(repo, "a.txt", "newer");
        }
      });
      const session = await inProject(scene);
      await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
        message: expect.stringContaining("pending"),
      });
      const folder = worktreeList().find((path) => path !== repo)!;
      expect(moveRow(scene)?.phase).toBe("saved");
      const next = await restartMove(scene);
      expect(moveRow(next)?.phase).toBe("saved");
      if (change === "edit") expect(readFileSync(join(folder, "a.txt"), "utf8")).toBe("later");
      else expect(existsSync(join(folder, "a.txt"))).toBe(false);
      expect(privateRefs()).not.toBe("");
    },
  );

  test("a timeout before branch creation keeps a competing branch at the same commit", async () => {
    const clock = new TestClock();
    const scene = await open({ clock });
    const session = await inProject(scene);
    write(repo, "a.txt", "dirty");
    atPhase(scene, "saved", () => {
      git(env, repo, "branch", "other");
      clock.jump(600001);
    });
    await expect(
      scene.call("sessions.moveToWorktree", { session, branch: "other" }),
    ).rejects.toMatchObject({ message: expect.stringContaining("pending") });
    expect(branches()).toEqual(["main", "other"]);
    expect(moveRow(await restartMove(scene))?.phase).toBe("saved");
    expect(privateRefs()).not.toBe("");
  });

  test("live cleanup and recovery leave a replacement scratch directory alone", async () => {
    const clock = new TestClock();
    const scene = await open({ clock });
    const session = await inProject(scene);
    write(repo, "a.txt", "dirty");
    let temp = "";
    atPhase(scene, "saved", () => {
      temp = JSON.parse(String(moveRow(scene)!.saved)).temp;
      renameSync(temp, temp + "-away");
      write(temp, "later", "mine");
      clock.jump(600001);
    });
    await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
      message: expect.stringContaining("pending"),
    });
    expect(readFileSync(join(temp, "later"), "utf8")).toBe("mine");
    expect(moveRow(await restartMove(scene))?.phase).toBe("saved");
    expect(readFileSync(join(temp, "later"), "utf8")).toBe("mine");
  });

  test.each(["tracked intent", "sparse"])("refuse a %s entry before saving", async (kind) => {
    const scene = await open();
    const session = await inProject(scene);
    if (kind === "tracked intent") {
      git(env, repo, "rm", "--cached", "a.txt");
      write(repo, "a.txt", "edit");
      git(env, repo, "add", "-N", "a.txt");
    } else git(env, repo, "update-index", "--skip-worktree", "a.txt");
    write(repo, "extra", "move");
    const before = git(env, repo, "ls-files", "--debug");
    await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
      code: "git_failed",
    });
    expect(git(env, repo, "ls-files", "--debug")).toBe(before);
    expect(worktreeList()).toEqual([repo]);
    expect(privateRefs()).toBe("");
  });

  test("an empty staged file changed to intent-to-add after applied stays in the source", async () => {
    const scene = await open();
    const session = await inProject(scene);
    write(repo, "empty", "");
    git(env, repo, "add", "empty");
    atPhase(scene, "applied", () => {
      git(env, repo, "rm", "--cached", "-f", "empty");
      git(env, repo, "add", "-N", "empty");
    });
    const result = await scene.call("sessions.moveToWorktree", { session });
    expect(result.left).toEqual({ count: 1, paths: ["empty"] });
    expect(git(env, repo, "ls-files", "--debug", "empty")).toContain("20004000");
    expect(existsSync(join(repo, "empty"))).toBe(true);
  });

  test.each(["turn", "move"])(
    "checkout aliases exclude concurrent work with the %s first",
    async (first) => {
      const steps = steppedGit(["branch --no-track"]);
      const scene = await open({ environment: steps.environment });
      const session = await inProject(scene);
      const alias = join(root, "alias");
      mkdirSync(alias);
      const other = await inProject(scene, await scene.add(alias));
      rmSync(alias, { recursive: true });
      symlinkSync(repo, alias);
      write(repo, "a.txt", "edit");
      const send = () => scene.call("sessions.send", { session: other, text: "begin" });
      if (first === "turn") {
        steps.open("branch --no-track");
        await send();
        await vi.waitFor(() => expect(scene.agent.last().turns).toHaveLength(1));
        await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
          code: "session_busy",
        });
        expect(status()).toBe(" M a.txt\n");
      } else {
        const moving = scene.call("sessions.moveToWorktree", { session });
        await waitForStep(steps, "branch --no-track");
        const response = await failure(send()).catch(() => ({ code: "sent" }));
        steps.open("branch --no-track");
        await moving;
        expect(response.code).toBe("session_busy");
      }
    },
  );

  test("the move scrubs a title set before a secret was given even after revoking the grant", async () => {
    const scene = await open({ grant: true });
    const session = await inProject(scene);
    const secret = "titleprivate";
    await scene.call("sessions.rename", { session, title: "task " + secret });
    write(repo, "a.txt", "draft");
    await scene.call("sessions.send", { session, text: "go" });
    await vi.waitFor(() => expect(scene.agent.last().turns).toHaveLength(1));
    const pending = scene.toolOptions
      .sessions()
      .askForSecret(session, { label: "test", reason: null }, new AbortController().signal);
    await scene.call("sessions.answer", {
      session,
      request: (await scene.data(session)).request!.id,
      answer: { kind: "secret", value: secret },
    });
    await pending;
    expect(await toolsFor(scene, session).move()).toHaveProperty("text");
    scene.agent.report({ type: "turn-ended", outcome: "done" });
    await vi.waitFor(
      async () =>
        expect((await scene.call("timeline.fetch", { session })).items.at(-1)).toMatchObject({
          kind: "notice",
        }),
      { timeout: 20000 },
    );
    const details = await scene.details(session);
    const notice = (await scene.call("timeline.fetch", { session })).items.at(-1);
    expect(JSON.stringify([details, notice, scene.logs]).includes(secret)).toBe(false);
    expect(details.branch).toBe("ws/task-secret");
  });

  test("a raw LF file moves when its clean checkout would use CRLF", async () => {
    write(repo, ".gitattributes", "*.txt text eol=crlf\n");
    commitAll(env, repo);
    write(repo, "a.txt", "one\n");
    write(repo, "extra", "move");
    const scene = await open();
    const session = await inProject(scene);
    const result = await scene.call("sessions.moveToWorktree", { session });
    expect(result.moved.paths).toBe(2);
    expect(readFileSync(join((await scene.details(session)).folder, "a.txt"), "utf8")).toBe(
      "one\n",
    );
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("one\r\n");
    expect(privateRefs()).toBe("");
  });

  test("a regular file replacing a gitlink refuses the move", async () => {
    git(env, repo, "update-index", "--add", "--cacheinfo", "160000," + head(repo) + ",module");
    git(env, repo, "commit", "-m", "gitlink");
    write(repo, "module", "file");
    write(repo, "other", "move");
    const scene = await open();
    const session = await inProject(scene);
    await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
      code: "git_failed",
    });
    expect(readFileSync(join(repo, "module"), "utf8")).toBe("file");
    expect(readFileSync(join(repo, "other"), "utf8")).toBe("move");
    expect(privateRefs()).toBe("");
  });
});

test("recovery restores a journalled displacement before retrying a tracked file", async () => {
  const scene = await open();
  const session = await inProject(scene);
  write(repo, "a.txt", "edit");
  let held = "";
  const original = originalFileMethod("replace");
  vi.spyOn(MoveFiles.prototype, "replace").mockImplementation(async function (
    this: MoveFiles,
    ...args
  ) {
    if (args[0] === repo && args[1] === "a.txt") {
      const confirm = args[8];
      args[8] = async () => {
        await confirm?.();
        const name = readdirSync(repo).find((name) => name.endsWith(".old"));
        if (name && !held) {
          held = join(repo, name);
          renameSync(held, join(root, "interrupted"));
          throw new Error("interrupted");
        }
      };
    }
    await original.call(this, ...args);
  });
  await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
    message: expect.stringContaining("pending"),
  });
  expect(moveRow(scene)?.phase).toBe("applied");
  expect(privateRefs()).not.toBe("");
  expect(existsSync(join(repo, "a.txt"))).toBe(false);
  renameSync(join(root, "interrupted"), held);
  const next = await restartMove(scene);
  expect(status()).toBe("");
  expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("one\n");
  expect(readFileSync(join((await next.details(session)).folder, "a.txt"), "utf8")).toBe("edit");
  expect(privateRefs()).toBe("");
  expect(moveRow(next)).toBeUndefined();
});

test("a wrong byte in the apply input aborts publication and rolls back the checkout", async () => {
  const scene = await open();
  const session = await inProject(scene);
  write(repo, "a.txt", "draft");
  let wrong = false;
  const original = originalFileMethod("replace");
  vi.spyOn(MoveFiles.prototype, "replace").mockImplementation(async function (
    this: MoveFiles,
    ...args
  ) {
    if (args[5] && !wrong) {
      wrong = true;
      write(root, "incorrect", "draFt");
      args[4] = join(root, "incorrect");
    }
    await original.call(this, ...args);
  });
  await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
    code: "git_failed",
  });
  expect(wrong).toBe(true);
  expect(privateRefs()).toBe("");
  expect(branches()).toEqual(["main"]);
  expect(worktreeList()).toEqual([repo]);
  expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("draft");
});

test("a file arriving after rollback inspection keeps the destination and recovery ref", async () => {
  const steps = steppedGit(["cat-file"]);
  const scene = await open({ environment: steps.environment });
  const session = await inProject(scene);
  write(repo, "a.txt", "draft");
  const moving = scene.call("sessions.moveToWorktree", { session });
  await waitForStep(steps, "cat-file");
  const folder = worktreeList().find((path) => path !== repo)!;
  write(repo, "a.txt", "changed");
  const original = originalFileMethod("replace");
  let late = false;
  vi.spyOn(MoveFiles.prototype, "replace").mockImplementation(async function (
    this: MoveFiles,
    ...args
  ) {
    if (!late && args[0] === folder) {
      write(folder, "late", "later");
      late = true;
    }
    await original.call(this, ...args);
  });
  steps.open("cat-file");
  await expect(moving).rejects.toMatchObject({ message: expect.stringContaining("pending") });
  expect(late).toBe(true);
  expect(readFileSync(join(folder, "late"), "utf8")).toBe("later");
  const next = await restartMove(scene);
  expect(moveRow(next)?.phase).toBe("saved");
  expect(privateRefs()).not.toBe("");
  rmSync(join(folder, "late"));
  const done = await restartMove(next);
  expect(moveRow(done)).toBeUndefined();
  expect(privateRefs()).toBe("");
});

describe("move verification", () => {
  test.each([
    "same length",
    "zero byte",
    "index only",
    "mode",
    "rename",
    "HEAD",
    "branch",
    "operation",
    "count",
  ])("the last source check catches a change to %s", async (kind) => {
    const steps = steppedGit(["cat-file"]);
    const scene = await open({ environment: steps.environment });
    const session = await inProject(scene);
    write(repo, "a.txt", "draft");
    if (kind === "count") write(repo, "other", "draft");
    const moving = scene.call("sessions.moveToWorktree", { session });
    await waitForStep(steps, "cat-file");
    switch (kind) {
      case "same length":
        write(repo, "a.txt", "later");
        break;
      case "zero byte":
        write(repo, "empty", "");
        break;
      case "index only":
        git(env, repo, "add", "a.txt");
        break;
      case "mode":
        chmodSync(join(repo, "a.txt"), 0o755);
        break;
      case "rename":
        write(repo, "b.txt", "draft");
        write(repo, "a.txt", "one\n");
        break;
      case "HEAD":
        git(env, repo, "commit", "--allow-empty", "-m", "next");
        break;
      case "branch":
        git(env, repo, "checkout", "--detach");
        break;
      case "operation":
        write(repo, ".git/MERGE_HEAD", head(repo) + "\n");
        break;
      case "count":
        vi.spyOn(MoveFiles.prototype, "size").mockResolvedValueOnce(6);
        break;
    }
    steps.open("cat-file");
    await expect(moving).rejects.toMatchObject({ code: "changed" });
    expect(worktreeList()).toEqual([repo]);
    expect(privateRefs()).toBe("");
    expect(readFileSync(join(repo, kind === "rename" ? "b.txt" : "a.txt"), "utf8")).toBe(
      kind === "same length" ? "later" : "draft",
    );
  });

  test("a different repository identity at the final source check stops the move", async () => {
    const steps = steppedGit(["cat-file"]);
    const scene = await open({ environment: steps.environment });
    const session = await inProject(scene);
    write(repo, "a.txt", "draft");
    const moving = scene.call("sessions.moveToWorktree", { session });
    await waitForStep(steps, "cat-file");
    vi.spyOn(GitTargets.prototype, "repository").mockResolvedValueOnce({
      root: repo,
      gitDir: join(root, "different"),
    });
    steps.open("cat-file");
    await expect(moving).rejects.toMatchObject({ code: "changed" });
    expect(status()).toBe(" M a.txt\n");
    expect(worktreeList()).toEqual([repo]);
  });
  test("the planned base must still be the saved commit", async () => {
    const steps = steppedGit(["write-tree"]);
    const scene = await open({ environment: steps.environment });
    const session = await inProject(scene);
    write(repo, "a.txt", "draft");
    const moving = scene.call("sessions.moveToWorktree", { session });
    await waitForStep(steps, "write-tree");
    git(env, repo, "commit", "--allow-empty", "-m", "next");
    steps.open("write-tree");
    await expect(moving).rejects.toMatchObject({ code: "changed" });
    expect(steps.calls().some((line) => line.includes("branch --no-track"))).toBe(false);
    expect(privateRefs()).toBe("");
  });

  test.each(["commit", "branch", "mark", "folder"])(
    "check the destination %s again before clearing",
    async (change) => {
      const scene = await open();
      const session = await inProject(scene);
      write(repo, "a.txt", "draft");
      atPhase(scene, "applied", () => {
        const folder = worktreeList().find((p) => p !== repo)!;
        if (change === "commit") git(env, folder, "commit", "--allow-empty", "-m", "next");
        if (change === "branch") git(env, folder, "checkout", "--detach");
        if (change === "mark")
          write(git(env, folder, "rev-parse", "--absolute-git-dir").trim(), markFile, randomUUID());
        if (change === "folder") {
          renameSync(folder, folder + "-away");
          mkdirSync(folder);
          for (const name of readdirSync(folder + "-away"))
            linkSync(join(folder + "-away", name), join(folder, name));
        }
      });
      await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
        message: expect.stringContaining("pending"),
      });
      expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("draft");
      expect(moveRow(scene)?.phase).toBe("applied");
      expect(privateRefs()).not.toBe("");
    },
  );

  test.each(["live", "applied", "recovery", "rollback"])(
    "a missing saved blob blocks %s verification",
    async (when) => {
      const scene = await open();
      const session = await inProject(scene);
      write(repo, "a.txt", "never in the index");
      let lost = false;
      const remove = () => {
        const id = JSON.parse(String(moveRow(scene)!.saved)).changes[0].work.oid as string;
        rmSync(join(repo, ".git", "objects", id.slice(0, 2), id.slice(2)));
        lost = true;
      };
      if (when === "live" || when === "applied")
        atPhase(scene, when === "live" ? "saved" : "applied", remove);
      if (when === "recovery") {
        scene.db.exec(
          "CREATE TRIGGER fail_index BEFORE UPDATE OF index_cleared ON worktree_moves BEGIN SELECT RAISE(ABORT,'interrupted'); END",
        );
      }
      if (when === "rollback") {
        const original = originalFileMethod("read");
        vi.spyOn(MoveFiles.prototype, "read").mockImplementation(async function (
          this: MoveFiles,
          ...args
        ) {
          if (
            !lost &&
            args[0] === repo &&
            moveRow(scene)?.phase === "saved" &&
            args[1] === "a.txt"
          ) {
            remove();
            write(repo, "a.txt", "later save");
          }
          return original.call(this, ...args);
        });
      }
      await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
        message: expect.stringContaining("pending"),
      });
      if (when === "recovery") {
        scene.db.exec("DROP TRIGGER fail_index");
        remove();
      }
      expect(lost).toBe(true);
      const expected = when === "live" || when === "rollback" ? "saved" : "applied";
      expect(moveRow(scene)?.phase).toBe(expected);
      const next = await restartMove(scene);
      expect(moveRow(next)?.phase).toBe(expected);
      expect(privateRefs()).not.toBe("");
      expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe(
        when === "rollback" ? "later save" : "never in the index",
      );
    },
  );

  test("a colliding private ref is never advanced or removed", async () => {
    const scene = await open();
    const session = await inProject(scene);
    write(repo, "a.txt", "draft");
    const previous = head(repo);
    scene.db.function("collision", (ref) => {
      git(env, repo, "update-ref", String(ref), previous);
      return null;
    });
    scene.db.exec(
      "CREATE TRIGGER collision AFTER INSERT ON worktree_moves BEGIN SELECT collision(json_extract(NEW.saved,'$.ref')); END",
    );
    await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
      code: "git_failed",
    });
    expect(privateRefs()).toContain(previous);
    expect(branches()).toEqual(["main"]);
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("draft");
  });
  test("only local Git commands run from saving through cleanup", async () => {
    const bin = join(root, "local");
    writeGitWrapper(
      bin,
      env,
      'case " $* " in *" --version "*) ;; *) [ "$GIT_NO_LAZY_FETCH" = 1 ] && [ "$GIT_ALLOW_PROTOCOL" = "" ] && [ "$' +
        '{GIT_ALLOW_PROTOCOL+x}" = x ] || exit 1;; esac',
    );
    const scene = await open({ environment: { ...env, PATH: pathWith(env, bin) } });
    const session = await inProject(scene);
    write(repo, "a.txt", "draft");
    await scene.call("sessions.moveToWorktree", { session });
    expect(privateRefs()).toBe("");
    expect(status()).toBe("");
  });
  test.each([419999, 420000])(
    "the creation budget at %i ms remains inside the move budget",
    async (elapsed) => {
      const clock = new TestClock();
      const scene = await open({ clock });
      const session = await inProject(scene);
      write(repo, "a.txt", "draft");
      atPhase(scene, "saved", () => clock.jump(elapsed));
      const moving = scene.call("sessions.moveToWorktree", { session });
      if (elapsed === 420000) await expect(moving).rejects.toMatchObject({ code: "timed_out" });
      else expect((await moving).left.count).toBe(0);
      expect(worktreeList()).toHaveLength(elapsed === 420000 ? 1 : 2);
    },
  );
});

test.each(["draft", "a.txt"])(
  "the method reports a descriptor save to %s during final confirmation as a leftover",
  async (name) => {
    const scene = await open();
    const session = await inProject(scene);
    const path = join(repo, name);
    write(repo, name, "draft");
    const fd = openSync(path, "r+");
    const original = originalFileMethod("replace");
    vi.spyOn(MoveFiles.prototype, "replace").mockImplementation(async function (
      this: MoveFiles,
      ...args
    ) {
      if (args[0] === repo && args[1] === name) {
        let at = 0;
        const confirm = args[8];
        args[8] = async () => {
          await confirm?.();
          if (++at === 3) writeSync(fd, "later", 0);
        };
      }
      await original.call(this, ...args);
    });
    try {
      const moved = await scene.call("sessions.moveToWorktree", { session });
      expect(moved.left).toEqual({ count: 1, paths: [name] });
      expect(readFileSync(path, "utf8")).toBe("later");
      expect(readFileSync(join((await scene.details(session)).folder, name), "utf8")).toBe("draft");
      expect(readdirSync(repo).filter((path) => path.startsWith(".whaleshark-"))).toEqual([]);
      expect(moveRow(scene)).toBeUndefined();
      expect(privateRefs()).toBe("");
    } finally {
      closeSync(fd);
    }
  },
);

test("a second recovery recognises the scratch directory created by the first", async () => {
  const scene = await open();
  const session = await inProject(scene);
  write(repo, "a.txt", "draft");
  scene.db.exec(
    "CREATE TRIGGER partial BEFORE UPDATE OF index_cleared ON worktree_moves BEGIN SELECT RAISE(ABORT,'interrupted'); END",
  );
  await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
    message: expect.stringContaining("pending"),
  });
  scene.db.exec("DROP TRIGGER partial");
  let path = "";
  scene.db.function("replace_clear", (temp) => {
    if (!path && String(temp).includes("whaleshark-clear-")) {
      path = String(temp);
      renameSync(path, path + "-away");
      write(path, "new", "other");
    }
    return null;
  });
  scene.db.exec(
    "CREATE TRIGGER replace_clear AFTER UPDATE OF saved ON worktree_moves BEGIN SELECT replace_clear(json_extract(NEW.saved,'$.temp')); END",
  );
  const failed = await restartMove(scene);
  expect(path).toContain("whaleshark-clear-");
  expect(moveRow(failed)?.phase).toBe("applied");
  const next = await restartMove(failed);
  expect(readFileSync(join(path, "new"), "utf8")).toBe("other");
  expect(moveRow(next)?.phase).toBe("applied");
  renameSync(path, path + "-other");
  renameSync(path + "-away", path);
  const done = await restartMove(next);
  expect((await done.details(session)).state).toBe("ready");
  expect(privateRefs()).toBe("");
});

test("a preflight finishing one millisecond before the deadline registers the move", async () => {
  const steps = steppedGit(["rev-parse"]);
  const clock = new TestClock();
  const scene = await open({ environment: steps.environment, clock });
  const session = await inProject(scene);
  write(repo, "a.txt", "draft");
  await scene.call("sessions.send", { session, text: "first" });
  await vi.waitFor(() => expect(scene.agent.last().turns).toHaveLength(1));
  const request = toolsFor(scene, session).move();
  await waitForStep(steps, "rev-parse");
  clock.advance(29999);
  steps.open("rev-parse");
  expect(await request).toHaveProperty("text");
  scene.agent.report({ type: "turn-ended", outcome: "interrupted" });
});

test("the method scrubs an explicit hint before deriving a branch after closing the adapter", async () => {
  const scene = await open({ grant: true });
  const session = await inProject(scene);
  const secret = "hintprivate";
  write(repo, "a.txt", "draft");
  await scene.call("sessions.send", { session, text: "go" });
  await vi.waitFor(() => expect(scene.agent.last().turns).toHaveLength(1));
  const pending = scene.toolOptions
    .sessions()
    .askForSecret(session, { label: "test", reason: null }, new AbortController().signal);
  await scene.call("sessions.answer", {
    session,
    request: (await scene.data(session)).request!.id,
    answer: { kind: "secret", value: secret },
  });
  await pending;
  scene.agent.report({ type: "turn-ended", outcome: "done" });
  const moved = await scene.call("sessions.moveToWorktree", { session, hint: "task " + secret });
  expect((await scene.details(session)).branch).toBe("ws/task-secret");
  expect(JSON.stringify([moved, scene.logs, branches()]).includes(secret)).toBe(false);
});

test("a pre-existing private ref at the expected tip does not belong to the move", async () => {
  const scene = await open();
  const session = await inProject(scene);
  write(repo, "a.txt", "draft");
  scene.db.function("take_ref", (ref, tip) => {
    git(env, repo, "update-ref", String(ref), String(tip));
    return null;
  });
  scene.db.exec(
    "CREATE TRIGGER take_ref AFTER INSERT ON worktree_moves BEGIN SELECT take_ref(json_extract(NEW.saved,'$.ref'),json_extract(NEW.saved,'$.tip')); END",
  );
  await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
    code: "git_failed",
  });
  const refs = privateRefs();
  expect(refs).not.toBe("");
  expect(worktreeList()).toEqual([repo]);
  const next = await restartMove(scene);
  expect(privateRefs()).toBe(refs);
  expect(moveRow(next)).toBeDefined();
  expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("draft");
});

test("rollback removes empty checkout folders after publishing a deletion", async () => {
  write(repo, "sub/only", "content");
  commitAll(env, repo);
  rmSync(join(repo, "sub/only"));
  const steps = steppedGit(["cat-file"]);
  const scene = await open({ environment: steps.environment });
  const session = await inProject(scene);
  const moving = scene.call("sessions.moveToWorktree", { session });
  await waitForStep(steps, "cat-file");
  write(repo, "later", "later");
  steps.open("cat-file");
  await expect(moving).rejects.toMatchObject({ code: "changed" });
  expect(worktreeList()).toEqual([repo]);
  expect(privateRefs()).toBe("");
  expect(readFileSync(join(repo, "later"), "utf8")).toBe("later");
});

test("rollback preserves a replacement for an emptied checkout directory", async () => {
  write(repo, "sub/only", "content");
  commitAll(env, repo);
  rmSync(join(repo, "sub/only"));
  const steps = steppedGit(["cat-file"]);
  const scene = await open({ environment: steps.environment });
  const session = await inProject(scene);
  const moving = scene.call("sessions.moveToWorktree", { session });
  await waitForStep(steps, "cat-file");
  const folder = worktreeList().find((path) => path !== repo)!;
  renameSync(join(folder, "sub"), join(root, "original"));
  mkdirSync(join(folder, "sub"));
  write(repo, "later", "later");
  steps.open("cat-file");
  await expect(moving).rejects.toMatchObject({ message: expect.stringContaining("pending") });
  expect(existsSync(join(folder, "sub"))).toBe(true);
  expect(privateRefs()).not.toBe("");
  expect(moveRow(await restartMove(scene))?.phase).toBe("saved");
});

test("rollback keeps an index staged after inspection even when working bytes match", async () => {
  const steps = steppedGit(["cat-file"]);
  const scene = await open({ environment: steps.environment });
  const session = await inProject(scene);
  write(repo, "a.txt", "draft");
  const moving = scene.call("sessions.moveToWorktree", { session });
  await waitForStep(steps, "cat-file");
  const folder = worktreeList().find((path) => path !== repo)!;
  write(repo, "a.txt", "later");
  const original = Object.getOwnPropertyDescriptor(MoveGit.prototype, "entries")!
    .value as MoveGit["entries"];
  let staged = false;
  vi.spyOn(MoveGit.prototype, "entries").mockImplementation(async function (
    this: MoveGit,
    ...args
  ) {
    const entries = await original.call(this, ...args);
    if (!staged && this.cwd === folder && !args[1] && !args[2]) {
      write(folder, "a.txt", "staged later");
      git(env, folder, "add", "a.txt");
      write(folder, "a.txt", "draft");
      staged = true;
    }
    return entries;
  });
  steps.open("cat-file");
  await expect(moving).rejects.toMatchObject({ message: expect.stringContaining("pending") });
  expect(staged).toBe(true);
  expect(moveRow(await restartMove(scene))?.phase).toBe("saved");
  expect(git(env, folder, "show", ":a.txt")).toBe("staged later");
  expect(readFileSync(join(folder, "a.txt"), "utf8")).toBe("draft");
  expect(privateRefs()).not.toBe("");
});

test("recovery returns a later tracked save to its source path after installing the base", async () => {
  const scene = await open();
  const session = await inProject(scene);
  write(repo, "a.txt", "draft");
  let held = "";
  const original = originalFileMethod("replace");
  vi.spyOn(MoveFiles.prototype, "replace").mockImplementation(async function (
    this: MoveFiles,
    ...args
  ) {
    if (args[0] === repo && args[1] === "a.txt" && !held) {
      let count = 0;
      const confirm = args[8];
      args[8] = async () => {
        await confirm?.();
        if (++count !== 3) return;
        held = join(
          repo,
          readdirSync(repo).find((name) => name.endsWith(".old"))!,
        );
        writeFileSync(held, "later");
        renameSync(held, join(root, "interrupted"));
        throw new Error("interrupted");
      };
    }
    return original.call(this, ...args);
  });
  await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
    message: expect.stringContaining("pending"),
  });
  expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("one\n");
  renameSync(join(root, "interrupted"), held);
  const next = await restartMove(scene);
  expect(moveRow(next)).toBeUndefined();
  expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("later");
  expect(readFileSync(join((await next.details(session)).folder, "a.txt"), "utf8")).toBe("draft");
  expect(readdirSync(repo).filter((name) => name.startsWith(".whaleshark-"))).toEqual([]);
  expect(privateRefs()).toBe("");
  expect(next.logs.some((line) => line.includes("Recovery ok") && line.includes("left 1"))).toBe(
    true,
  );
});

test.each(["index", "index.lock"])(
  "rollback preserves a changed %s before deleting Git's record",
  async (name) => {
    const steps = steppedGit(["cat-file"]);
    const scene = await open({ environment: steps.environment });
    const session = await inProject(scene);
    write(repo, "a.txt", "draft");
    let path = "";
    const original = Object.getOwnPropertyDescriptor(Worktrees.prototype, "moveTurn")!
      .value as Worktrees["moveTurn"];
    const injected = vi.spyOn(Worktrees.prototype, "moveTurn");
    injected.mockImplementation(function (this: Worktrees, project, run, deadline, expired, work) {
      return original.call(this, project, run, deadline, expired, (turn) =>
        work({
          ...turn,
          undo: async (...args) => {
            writeFileSync(path, "later index");
            return turn.undo(...args);
          },
        }),
      );
    });
    const moving = scene.call("sessions.moveToWorktree", { session });
    await waitForStep(steps, "cat-file");
    const folder = worktreeList().find((path) => path !== repo)!;
    const admin = git(env, folder, "rev-parse", "--absolute-git-dir").trim();
    path = join(admin, name);
    write(repo, "a.txt", "later");
    steps.open("cat-file");
    await expect(moving).rejects.toMatchObject({ message: expect.stringContaining("pending") });
    expect(readFileSync(path, "utf8")).toBe("later index");
    injected.mockRestore();
    expect(moveRow(await restartMove(scene))?.phase).toBe("saved");
    expect(readFileSync(path, "utf8")).toBe("later index");
    expect(privateRefs()).not.toBe("");
  },
);

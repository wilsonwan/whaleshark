import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { errorCode, type WorktreeBase } from "@whaleshark/protocol";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import {
  commitAll,
  git,
  initRepository,
  pathWith,
  write,
  writeGitWrapper,
  type GitEnvironment,
} from "./git-test-support.ts";
import {
  branchNameGraceMs,
  fingerprintKeptMs,
  maxKeptFingerprints,
  SessionWorktrees,
  uncheckedRemovalMessage,
  worktreeStartsBusyMessage,
} from "./session-worktrees.ts";
import * as gitRuns from "./git-run.ts";
import { PatientDatabase, roomFrom } from "./full-disk.ts";
import { SessionStore } from "./session-store.ts";
import { migrations } from "./migrations.ts";
import { piAdapter } from "./pi.ts";
import { defaultSettings } from "./settings.ts";
import { memoryDatabase } from "./test-connection.ts";
import { testAdapter, TestClock } from "./test-sessions.ts";
import { piStandIn } from "./test-setups.ts";
import { sessionTools } from "./tools/session-tools.ts";
import { presenceLimitMs, systemPresenceFiles, type PresenceFiles } from "./worktree-presence.ts";
import { waitForStep, watchedClock } from "./worktree-test-support.ts";
import { maxListingBytes, submodulesMessage } from "./worktrees.ts";
import {
  branches,
  dataDir,
  env,
  expectNothingLeft,
  failure,
  head,
  heldPresence,
  hook,
  inProject,
  makeCreating,
  open,
  remoteWithClone,
  repo,
  root,
  rows,
  type Scene,
  steppedGit,
  stopScenes,
  storeCreating,
  useWorktreeScene,
  worktreeId,
  worktreeList,
  worktreeRow,
} from "./session-worktrees-test-support.ts";

vi.setConfig({ testTimeout: 120_000 });

useWorktreeScene();

test("project removal refuses a session added after confirmation", async () => {
  const scene = await open();
  const id = scene.project;
  const { sessions } = await scene.call("projects.removal", { id });
  const added = await inProject(scene);
  const confirmed = { id, sessions };
  expect(await failure(scene.call("projects.remove", confirmed))).toMatchObject({
    code: errorCode.changed,
  });
  expect(await scene.data(added)).toBeDefined();
});

test("project removal counts sessions started while checking worktrees", async () => {
  const scene = await open();
  await scene.start({ branch: "first" });
  const preview = scene.call("projects.removal", { id: scene.project });
  await inProject(scene);
  expect((await preview).sessions).toBe(2);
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

describe("starting a session in a new worktree", () => {
  test.each([
    ["model", "--version"],
    ["worktree add", "worktree unlock"],
    ["ls-files --others", "copying ignored files"],
  ])("a start cancelled during %s skips %s and leaves the project alone", async (step, next) => {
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
      input: tool.input.parse({ text: "Check", worktree: true, model: "large" }),
      signal: controller.signal,
      sessions: scene.toolOptions.sessions(),
      conversation: scene.toolOptions.conversation?.(),
      now: () => scene.clock.now(),
      load: () => {},
    });
    if (step === "model") await vi.waitFor(() => expect(scene.agent.listings).toHaveLength(1));
    else await waitForStep(steps, step);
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
    expect(branches()).toEqual(["main"]);
    expect(worktreeList()).toEqual([repo]);
    expect(scene.agent.opened).toHaveLength(0);
    expect(scene.failed).toEqual([]);
  });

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
        branch: `whaleshark/kind-${index}`,
        base: { given: base, commit },
        state: "ready",
        created: scene.clock.now(),
      });
      expect(details.folder.startsWith(join(dataDir, "worktrees"))).toBe(true);
      expect(head(details.folder)).toBe(commit);
      expect(readFileSync(join(details.sessionFolder, ".env"), "utf8")).toBe("SECRET=1\n");
      expect((await scene.data(session.id)).worktree).toEqual({
        branch: `whaleshark/kind-${index}`,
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
      `Started session ${started[0]} in a new worktree on the branch "whaleshark/kind-0"`,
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

  test("a full disk after checkout prevents publishing the session", async () => {
    const db = new PatientDatabase(":memory:");
    onTestFinished(() => db.close());
    for (const migration of migrations) migration.run(db);
    const scene = await open({ db });
    const marker = join(root, "checked-out");
    hook("post-checkout", `touch '${marker}'`);
    db.watchDisk({ free: () => (existsSync(marker) ? 0 : roomFrom), log: vi.fn(), fail: vi.fn() });
    await expect(scene.start()).rejects.toMatchObject({ code: errorCode.storageFull });
    expect(rows(scene, "sessions")).toEqual([]);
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

  test("two starts at once with the same hint make two worktrees on two branches", async () => {
    const scene = await open();
    const ids = await Promise.all([
      scene.start({ hint: "Fix login" }),
      scene.start({ hint: "Fix login" }),
    ]);
    const made = await Promise.all(ids.map((id) => scene.details(id)));
    expect(made.map((details) => details.branch).sort()).toEqual([
      "whaleshark/fix-login",
      "whaleshark/fix-login-2",
    ]);
    expect(made[0]?.folder).not.toBe(made[1]?.folder);
    expect(worktreeList().sort()).toEqual([repo, ...made.map((details) => details.folder)].sort());
  });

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
    expect({ branch, state }).toEqual({ branch: "whaleshark/fix-login", state: "ready" });
    expect(worktreeList()).toEqual([repo, folder]);
    expect(branches()).toEqual(["main", "whaleshark/fix-login"]);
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
    expect(made.map(({ folder }) => basename(folder)).sort()).toEqual([
      "whaleshark-same",
      "whaleshark-same-2",
    ]);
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
    expect(rows(first, "worktrees")).toMatchObject([
      { state: "creating", branch: "whaleshark/stuck" },
    ]);
    git(env, repo, "branch", "-D", "whaleshark/stuck");
    expect((await first.details(await first.start({ hint: "Stuck" }))).branch).toBe(
      "whaleshark/stuck-2",
    );
    expect(await failure(first.start({ branch: "whaleshark/stuck" }))).toEqual({
      code: errorCode.branchExists,
      message: "The branch whaleshark/stuck belongs to another session's worktree.",
    });
    const scene = await open({ db: first.db });
    await vi.waitFor(() => expect(rows(scene, "worktrees")).toMatchObject([{ state: "ready" }]));
    expect((await scene.details(await scene.start({ hint: "Stuck" }))).branch).toBe(
      "whaleshark/stuck",
    );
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
  test.each([true, false])(
    "startup preserves files inside an uninitialized submodule (interrupted: %s)",
    async (interrupted) => {
      const first = await open();
      git(env, repo, "update-index", "--add", "--cacheinfo", `160000,${head(repo)},vendor`);
      git(env, repo, "commit", "-m", "vendor");
      const folder = join(root, "made");
      makeCreating(
        first,
        { folder, branch: "topic", commit: head(repo) },
        interrupted ? "before the mark" : "after the mark",
      );
      if (interrupted) interruptCheckout();
      write(folder, "vendor/new.txt", "personal");
      const next = await open({ db: first.db });
      await next.recovered;
      expect(readFileSync(join(folder, "vendor/new.txt"), "utf8")).toBe("personal");
      rmSync(join(folder, "vendor/new.txt"));
      const retried = await open({ db: first.db });
      await retried.recovered;
      expectNothingLeft(retried, ["main"]);
    },
  );

  function interruptCheckout() {
    const admin = join(repo, ".git", "worktrees", "made");
    rmSync(join(admin, "index"));
    writeFileSync(join(admin, "index.lock"), "");
  }

  test("startup recovers a rename saved by an older server", async () => {
    const first = await open();
    const folder = join(root, "whaleshark-original");
    const id = makeCreating(first, { folder, branch: "whaleshark/original", commit: head(repo) });
    first.db.prepare("UPDATE worktrees SET branch=? WHERE id=?").run("suggested", id);
    const next = await open({ db: first.db });
    await next.recovered;
    expectNothingLeft(next, ["main"]);
  });

  test.each(["before", "after"])(
    "startup rolls back a worktree %s Git renames its branch",
    async (when) => {
      const first = await open();
      const folder = join(root, "made");
      const id = makeCreating(first, { folder, branch: "original", commit: head(repo) });
      write(folder, ".env", readFileSync(join(repo, ".env"), "utf8"));
      new SessionStore(first.db).setWorktreeBranch(id, "suggested");
      if (when === "after") {
        git(env, repo, "branch", "-m", "original", "suggested");
        write(folder, "personal", "edited");
        commitAll(env, folder, "later work");
        const moved = await open({ db: first.db });
        await moved.recovered;
        expect(readFileSync(join(folder, "personal"), "utf8")).toBe("edited");
        git(env, folder, "reset", "--hard", head(repo));
      }
      const other = when === "after" ? "original" : "suggested";
      git(env, repo, "branch", other);
      const next = await open({ db: first.db });
      await next.recovered;
      expectNothingLeft(next, ["main", other]);
    },
  );

  test.each([null, "a.txt", "new.txt", ".env"])(
    "startup checks an interrupted initial checkout for personal files (%s)",
    async (file) => {
      const first = await open();
      const folder = join(root, "made");
      makeCreating(first, { folder, branch: "topic", commit: head(repo) }, "before the mark");
      interruptCheckout();
      rmSync(join(folder, ".gitignore"));
      if (file) write(folder, file, "personal");
      const next = await open({ db: first.db });
      await next.recovered;
      if (file) {
        expect(readFileSync(join(folder, file), "utf8")).toBe("personal");
        expect(rows(next, "worktrees")).toHaveLength(1);
        rmSync(join(folder, file));
        const retried = await open({ db: first.db });
        await retried.recovered;
        expectNothingLeft(retried, ["main"]);
      } else expectNothingLeft(next, ["main"]);
    },
  );

  test.each(["a.txt", "new.txt", ".env"])(
    "startup preserves changes to %s in an unfinished worktree",
    async (file) => {
      const first = await open();
      const folder = join(root, "made");
      makeCreating(first, { folder, branch: "topic", commit: head(repo) });
      write(folder, file, "personal");
      const scene = await open({ db: first.db });
      await scene.recovered;
      expect(readFileSync(join(folder, file), "utf8")).toBe("personal");
      expect(rows(scene, "worktrees")).toHaveLength(1);
    },
  );

  test("a start cut off after its record was written is rolled back at the next start-up", async () => {
    const first = await open();
    const base = head(repo);
    const made = join(root, "made");
    const unmarked = join(root, "unmarked");
    const moved = join(root, "moved");
    const records = [
      makeCreating(first, { folder: made, branch: "whaleshark/made", commit: base }),
      makeCreating(
        first,
        { folder: unmarked, branch: "whaleshark/unmarked", commit: base },
        "before the mark",
      ),
      makeCreating(first, { folder: moved, branch: "whaleshark/moved", commit: base }),
    ];
    write(moved, "m.txt", "m\n");
    commitAll(env, moved, "moved on");
    const decoy = join(root, "decoy");
    mkdirSync(decoy);
    write(decoy, "keep.txt", "keep\n");
    records.push(
      storeCreating(first, {
        folder: join(root, "never"),
        branch: "whaleshark/never",
        commit: base,
      }),
      storeCreating(first, { folder: decoy, branch: "whaleshark/decoy", commit: base }),
    );
    const scene = await open({ db: first.db });
    await scene.recovered;
    expect(rows(scene, "worktrees")).toEqual([]);
    expect(worktreeList()).toEqual([repo]);
    expect(branches()).toEqual(["main", "whaleshark/moved"]);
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

  test("startup keeps the last branch holding the original base after an amend", async () => {
    const first = await open();
    write(repo, "original");
    commitAll(env, repo, "original");
    const commit = head(repo);
    makeCreating(first, { folder: join(root, "made"), branch: "topic", commit });
    git(env, repo, "commit", "--amend", "-m", "replacement");
    const scene = await open({ db: first.db });
    await scene.recovered;
    expect(branches()).toContain("topic");
    expect(head(repo, "topic")).toBe(commit);
    expect(rows(scene, "worktrees")).toEqual([]);
  });

  test("a roll-back that cannot read the branch keeps its record, and the next start-up deletes the branch", async () => {
    const first = await open();
    const made = join(root, "made");
    const record = makeCreating(first, {
      folder: made,
      branch: "whaleshark/made",
      commit: head(repo),
    });
    const bin = join(root, "bin");
    writeGitWrapper(
      bin,
      env,
      `case " $* " in *" refs/heads/whaleshark/made^{commit} "*) exit 128;; esac`,
    );
    const failing = await open({
      db: first.db,
      environment: { ...env, PATH: pathWith(env, bin) },
    });
    await failing.recovered;
    expect(failing.logs).toContain(
      `Could not roll back the worktree ${record}, so it is tried again at the next start: ${errorCode.gitFailed}`,
    );
    expect(rows(failing, "worktrees")).toMatchObject([{ id: record, state: "creating" }]);
    expect(branches()).toEqual(["main", "whaleshark/made"]);
    const scene = await open({ db: first.db });
    await scene.recovered;
    expect(rows(scene, "worktrees")).toEqual([]);
    expect(branches()).toEqual(["main"]);
  });

  test("a roll-back that fails at start-up is tried again at the next", async () => {
    const first = await open();
    const made = join(root, "made");
    const record = makeCreating(first, {
      folder: made,
      branch: "whaleshark/made",
      commit: head(repo),
    });
    const failing = await open({ db: first.db, environment: { ...env, PATH: join(root, "none") } });
    await failing.recovered;
    expect(failing.logs).toContain(
      `Could not roll back the worktree ${record}, so it is tried again at the next start: ${errorCode.gitUnavailable}`,
    );
    expect(rows(failing, "worktrees")).toMatchObject([{ state: "creating" }]);
    expect(existsSync(made)).toBe(true);
    const scene = await open({ db: first.db });
    await scene.recovered;
    expect(rows(scene, "worktrees")).toEqual([]);
    expect(existsSync(made)).toBe(false);
    expect(branches()).toEqual(["main"]);
  });

  test("a session started while an earlier roll-back still waits keeps its worktree and files when that runs", async () => {
    const first = await open();
    const folder = join(dataDir, "worktrees", "repo", "whaleshark-fix-login");
    const record = storeCreating(first, {
      folder,
      branch: "whaleshark/fix-login",
      commit: head(repo),
    });
    const away = join(root, "away");
    renameSync(repo, away);
    const second = await open({ db: first.db });
    await second.recovered;
    expect(second.logs).toContain(
      `Could not roll back the worktree ${record}, so it is tried again at the next start: ${errorCode.notFound}`,
    );
    renameSync(away, repo);
    const id = await second.start({ hint: "Fix login" });
    const made = await second.details(id);
    write(made.folder, "work.txt", "work\n");
    const third = await open({ db: first.db });
    await third.recovered;
    expect(third.logs).toContain(`Rolled back the worktree ${record} that a start left unfinished`);
    expect(readFileSync(join(made.folder, "work.txt"), "utf8")).toBe("work\n");
    expect(branches()).toEqual(["main", made.branch]);
    expect({ folder: made.folder, branch: made.branch }).toEqual({
      folder: `${folder}-2`,
      branch: "whaleshark/fix-login-2",
    });
    await third.turnDone(id);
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

describe("restore on send", () => {
  const features = ["worktree-restore"];
  const text = "continue here";
  const key = "f5577da2-d30d-42a2-9abe-4589854a5679";
  test("reopens the same session and subfolder at the local branch tip once for duplicate sends", async () => {
    write(repo, "app/task", "first");
    commitAll(env, repo, "app");
    const scene = await open();
    const project = await scene.add(join(repo, "app"));
    const session = await scene.start({ branch: "feature/search" }, project);
    const id = worktreeId(scene, session);
    const details = await scene.details(session);
    await scene.turnDone(session);
    git(env, repo, "worktree", "remove", details.folder);
    const other = join(root, "later");
    git(env, repo, "worktree", "add", other, details.branch);
    write(other, "app/task", "later");
    commitAll(env, other, "later");
    git(env, repo, "worktree", "remove", other);
    expect((await scene.data(session)).worktree?.state).toBe("ready");
    const send = () => scene.call("sessions.send", { session, text, key }, features);
    await Promise.all([send(), send()]);
    expect(worktreeId(scene, session)).toBe(id);
    expect(await scene.details(session)).toEqual(details);
    expect(readFileSync(join(details.sessionFolder, "task"), "utf8")).toBe("later");
    expect(git(env, details.folder, "branch", "--show-current").trim()).toBe(details.branch);
    await vi.waitFor(() => expect(scene.agent.opened[1]?.turns).toHaveLength(1));
    expect(scene.agent.opened).toHaveLength(2);
    expect(scene.agent.last().options.folder).toBe(details.sessionFolder);
    expect(
      scene.db
        .prepare(
          "SELECT body FROM timeline_items WHERE session_id=? AND json_extract(body,'$.kind')='notice' AND body LIKE '%Restored the worktree%'",
        )
        .all(session),
    ).toHaveLength(1);
  });

  test("remembers the branch after a turn across restart and unarchives on send", async () => {
    const scene = await open();
    const session = await scene.start({ branch: "feature/search" });
    const details = await scene.details(session);
    write(details.folder, "new.txt", "later");
    commitAll(env, details.folder, "work");
    const tip = head(details.folder);
    await scene.turnDone(session);
    await scene.call("sessions.archive", { session, archived: true });
    await stopScenes();
    git(env, repo, "worktree", "remove", details.folder);
    git(env, repo, "branch", "-D", details.branch);
    const again = await open({ db: scene.db });
    await again.recovered;
    expect(existsSync(details.folder)).toBe(false);
    expect((await again.data(session)).worktree?.state).toBe("missing");
    await again.call("sessions.send", { session, text, delivery: "start" }, features);
    expect(await again.details(session)).toEqual(details);
    expect(head(details.folder)).toBe(tip);
    expect(head(repo, "refs/heads/" + details.branch)).toBe(tip);
    expect((await again.data(session)).archivedAt).toBeNull();
    expect(
      JSON.stringify(
        scene.db.prepare("SELECT body FROM timeline_items WHERE session_id=?").all(session),
      ),
    ).toContain("recreated");
  });

  test("refuses an occupied path, another checkout and an unavailable commit without consuming the key", async () => {
    const scene = await open();
    const session = await scene.start({ branch: "feature/search" });
    const { folder, branch } = await scene.details(session);
    const send = () => scene.call("sessions.send", { session, text, key }, features);
    git(env, repo, "worktree", "remove", folder);
    mkdirSync(folder);
    await expect(send()).rejects.toThrow(/occupied/);
    renameSync(folder, folder + "-aside");
    symlinkSync(repo, folder);
    await expect(send()).rejects.toThrow(/occupied/);
    renameSync(folder, folder + "-link");
    const other = join(root, "other");
    git(env, repo, "worktree", "add", other, branch);
    await expect(send()).rejects.toThrow(/another worktree/);
    git(env, repo, "worktree", "remove", other);
    git(env, repo, "branch", "-D", branch);
    new SessionStore(scene.db).rememberTip(worktreeId(scene, session), "f".repeat(40));
    await expect(send()).rejects.toThrow(/last known commit cannot be recovered/);
    expect(existsSync(folder)).toBe(false);
    expect(scene.agent.opened).toHaveLength(0);
    expect((await scene.data(session)).worktree?.state).toBe("missing");
    git(env, repo, "branch", branch);
    await send();
    await vi.waitFor(() => expect(scene.agent.last().turns).toHaveLength(1));
  });

  test("records the last commit at cleanup and restores after restart only for an ordinary send", async () => {
    const clock = new TestClock();
    const scene = await open({ clock });
    const session = await scene.start();
    const tree = await scene.details(session);
    write(tree.folder, "later", "work");
    commitAll(env, tree.folder, "latest");
    const tip = head(tree.folder);
    clock.advance(15 * 86_400_000);
    const { plan, proposed } = await scene.call("worktrees.cleanupPlan", {});
    expect(proposed.map((item) => item.session)).toContain(session);
    const { results } = await scene.call("worktrees.cleanUp", {
      plan,
      remove: [session],
      deleteBranches: [session],
    });
    expect(results).toMatchObject([{ outcome: "removed", branchDeleted: true }]);
    await stopScenes();
    const again = await open({ db: scene.db });
    await again.recovered;
    expect((await again.data(session)).worktree).toEqual({
      branch: tree.branch,
      state: "removed",
      cleaned: true,
    });
    expect(await failure(again.call("sessions.send", { session, text }))).toEqual(removedError);
    expect(
      await failure(again.call("sessions.send", { session, text, delivery: "queue" }, features)),
    ).toEqual(removedError);
    expect(existsSync(tree.folder)).toBe(false);
    await again.call("sessions.send", { session, text }, features);
    expect(head(tree.folder)).toBe(tip);
    expect((await again.data(session)).worktree).toEqual({ branch: tree.branch, state: "ready" });
  });

  test("a conflicting registration blocks a send and a returned marked checkout needs no restoration", async () => {
    const scene = await open();
    const session = await scene.start();
    const { folder } = await scene.details(session);
    renameSync(folder, folder + "-away");
    const send = () => scene.call("sessions.send", { session, text, key }, features);
    await expect(send()).rejects.toThrow(/registered/);
    expect(existsSync(folder)).toBe(false);
    renameSync(folder + "-away", folder);
    await send();
    await vi.waitFor(() => expect(scene.agent.last().turns).toEqual([text]));
    expect((await scene.data(session)).worktree?.state).toBe("ready");
    expect(
      scene.db
        .prepare("SELECT 1 FROM timeline_items WHERE body LIKE '%Restored the worktree%'")
        .get(),
    ).toBeUndefined();
  });

  test("Stop during the presence check prevents restoration", async () => {
    const presence = heldPresence();
    const scene = await open({ presenceFiles: presence.files, clock: presence.clock });
    const session = await scene.start();
    const { folder } = await scene.details(session);
    git(env, repo, "worktree", "remove", folder);
    presence.hold(true);
    const sending = scene.call("sessions.send", { session, text }, features);
    await vi.waitFor(() => expect(presence.waiting()).toBe(1));
    await scene.call("sessions.stop", { session });
    presence.hold(false);
    presence.release();
    await expect(sending).rejects.toMatchObject({ code: errorCode.conflict });
    expect(existsSync(folder)).toBe(false);
    expect(scene.agent.opened).toHaveLength(0);
  });

  test("sending from a copy restores the creation commit and publishes ready to both sessions", async () => {
    const scene = await open();
    const owner = await scene.start();
    const copy = await inProject(scene);
    const { folder, branch, base } = await scene.details(owner);
    const id = worktreeId(scene, owner);
    await stopScenes();
    scene.db.prepare("UPDATE sessions SET worktree_id=? WHERE id=?").run(id, copy);
    git(env, repo, "worktree", "remove", folder);
    git(env, repo, "branch", "-D", branch);
    write(repo, "unrelated", "later");
    commitAll(env, repo, "a different tip");
    const next = await open({ db: scene.db });
    await next.recovered;
    expect((await next.data(owner)).worktree?.state).toBe("missing");
    expect((await next.data(copy)).worktree?.state).toBe("missing");
    await next.call("sessions.send", { session: copy, text }, features);
    expect(head(folder)).toBe(base.commit);
    expect((await next.data(owner)).worktree?.state).toBe("ready");
    expect((await next.data(copy)).worktree?.state).toBe("ready");
    await vi.waitFor(() => expect(next.agent.last().turns).toEqual([text]));
    expect(next.agent.last().options.folder).toBe(folder);
  });

  test("restores after a restart when only the repository device number changed", async () => {
    const scene = await open();
    const session = await scene.start();
    const id = worktreeId(scene, session);
    const details = await scene.details(session);
    const { dev, ino } = lstatSync(join(repo, ".git"));
    await stopScenes();
    git(env, repo, "worktree", "remove", details.folder);
    const changed = scene.db
      .prepare(
        "UPDATE worktree_restore SET repository_id=? WHERE worktree_id=? AND repository_id=?",
      )
      .run(`${dev + 1}/${ino}`, id, `${dev}/${ino}`);
    expect(changed.changes).toBe(1);

    const again = await open({ db: scene.db });
    await again.recovered;
    await again.call("sessions.send", { session, text }, features);
    expect(await again.details(session)).toEqual(details);
    await vi.waitFor(() => expect(again.agent.last().turns).toEqual([text]));
  });

  test("refuses a replacement repository even at the same path with a matching branch", async () => {
    const scene = await open();
    const session = await scene.start({ branch: "feature/search" });
    const { folder, branch } = await scene.details(session);
    git(env, repo, "worktree", "remove", folder);
    renameSync(repo, repo + "-original");
    initRepository(env, repo);
    write(repo, "different", "other project");
    commitAll(env, repo, "different project");
    git(env, repo, "branch", branch);
    await expect(scene.call("sessions.send", { session, text }, features)).rejects.toThrow(
      /different Git repository/,
    );
    expect(existsSync(folder)).toBe(false);
    expect(scene.agent.opened).toHaveLength(0);
  });

  test("leaves explicitly removed worktrees alone", async () => {
    const scene = await open();
    const session = await scene.start();
    const { folder } = await scene.details(session);
    await scene.checkThenRemove(session);
    expect(await failure(scene.call("sessions.send", { session, text }, features))).toEqual(
      removedError,
    );
    expect(existsSync(folder)).toBe(false);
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

  test("removing a worktree with a symbolic branch preserves main", async () => {
    const scene = await open();
    const session = await scene.start({ branch: "topic" });
    git(env, (await scene.details(session)).folder, "switch", "--detach");
    git(env, repo, "symbolic-ref", "refs/heads/topic", "refs/heads/main");
    const check = await scene.call("worktrees.check", { session });
    const result = await scene.call("worktrees.remove", {
      session,
      fingerprint: check.fingerprint,
    });
    expect(branches()).toContain("main");
    expect(check.branch.delete).toBe(false);
    expect(result).toEqual({ removed: true });
    expect(branches()).toContain("topic");
  });

  test("removal keeps the last copy if another branch disappears during deletion", async () => {
    const steps = steppedGit(["update-ref"]);
    const scene = await open({ environment: steps.environment });
    const session = await scene.start({ branch: "topic" });
    const { folder } = await scene.details(session);
    write(folder, "only");
    commitAll(env, folder, "only");
    git(env, repo, "branch", "holder", "topic");
    const tip = head(repo, "topic");
    const check = await scene.call("worktrees.check", { session });
    expect(check.branch.delete).toBe(true);
    const removing = scene.call("worktrees.remove", { session, fingerprint: check.fingerprint });
    await waitForStep(steps, "update-ref");
    git(env, repo, "branch", "-D", "holder");
    steps.open("update-ref");
    expect(await removing).toEqual({ removed: true });
    expect(branches()).toContain("topic");
    expect(head(repo, "topic")).toBe(tip);
  });

  test("removal finishes with the branch kept when the list of holders is too large", async () => {
    const bin = join(root, "bin");
    writeGitWrapper(
      bin,
      env,
      `case " $* " in *" for-each-ref --contains="*) head -c ${maxListingBytes + 1} /dev/zero; exit 0;; esac`,
    );
    const scene = await open({ environment: { ...env, PATH: pathWith(env, bin) } });
    const session = await scene.start({ branch: "topic" });
    expect(await scene.checkThenRemove(session)).toEqual({ removed: true });
    expect((await scene.details(session)).state).toBe("removed");
    expect(branches()).toContain("topic");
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
    const tip = head(repo, "whaleshark/kept");
    expect((await scene.call("worktrees.check", { session: kept })).branch.delete).toBe(false);
    expect(await scene.checkThenRemove(kept)).toEqual({ removed: true });
    expect(await scene.checkThenRemove(deleted, true)).toEqual({ removed: true });
    expect(branches()).toEqual(["main", "whaleshark/kept"]);
    expect(head(repo, "whaleshark/kept")).toBe(tip);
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
    expect(made.branch).toBe("whaleshark/fix-login-2");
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
    ["a static prefix", {}, "Add search.", "whaleshark/add-search"],
    ["a semantic prefix", { branchNaming: "semantic" }, "feat/add-search", "feat/add-search"],
    [
      "custom instructions",
      { branchNaming: "custom", branchInstructions: "Start with the issue number." },
      "#12_Add.Search",
      "#12_Add.Search",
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

  test("a branch hint with a project variable is withheld before the session starts", async () => {
    const branchName = vi.fn(async () => "generated-name");
    const scene = await open({
      writer: { ...testAdapter("writer").adapter, title: async () => "Title", branchName },
    });
    const value = "synthetic-value";
    await scene.call("projects.setSecret", {
      project: scene.project,
      name: "TEST_VARIABLE",
      value,
    });
    await scene.call("settings.update", {
      titleWriter: { agent: "writer", model: null, thinkingLevel: null },
    });
    await scene.start({ hint: `Fix ${value}` });
    expect(branchName).not.toHaveBeenCalled();
    await scene.start({ hint: "Safe hint" });
    expect(branchName).toHaveBeenCalledTimes(1);
  });

  test("a semantic name from Pi replaces the fallback branch when it answers in time", async () => {
    const pi = piAdapter(() => piStandIn(undefined, 0, "semantic"));
    const scene = await open({ branchName: pi.branchName!.bind(pi) });
    await scene.call("settings.update", { branchNaming: "semantic" });
    const id = await scene.start({ hint: "修复登录" });
    expect((await scene.data(id)).worktree).toEqual({ branch: "feat/add-search", state: "ready" });
    expect((await scene.details(id)).branch).toBe("feat/add-search");
    expect(branches()).toEqual(["feat/add-search", "main"]);
    expect(scene.logs).toContain(
      `Started session ${id} in a new worktree on the branch "feat/add-search"`,
    );
  });

  test("gets a suffix when it is taken, and keeps its own name when the model gives the same", async () => {
    let answer = "add-search";
    const scene = await open({ branchName: async () => answer });
    git(env, repo, "branch", "whaleshark/add-search");
    const first = await scene.start({ hint });
    expect((await scene.details(first)).branch).toBe("whaleshark/add-search-2");
    const second = await scene.start({ hint });
    expect((await scene.details(second)).branch).toBe("whaleshark/add-search-3");
    answer = firstWords;
    const third = await scene.start({ hint });
    expect((await scene.details(third)).branch).toBe(`whaleshark/${firstWords}`);
    const fourth = await scene.start({ hint });
    expect((await scene.details(fourth)).branch).toBe(`whaleshark/${firstWords}-2`);
  });

  test.each([
    ["an error", async () => Promise.reject(new Error("no"))],
    ["a name Git refuses", async () => "two words..lock"],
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

  test("falls back with the prefix once the model has had its time", async () => {
    const clock = new TestClock();
    let endNaming = () => {};
    let signal: AbortSignal | undefined;
    const scene = await open({
      clock,
      branchName: (options) => {
        signal = options.signal;
        return new Promise((resolve) => {
          endNaming = () => resolve("too-late");
        });
      },
    });
    const started = scene.start({ hint });
    await vi.waitFor(() => expect(worktreeList()).toHaveLength(2), { timeout: 10_000 });
    await vi.waitFor(
      () => {
        clock.advance(1000);
        expect(signal?.aborted).toBe(true);
      },
      { timeout: 10_000 },
    );
    const id = await started;
    expect((await scene.details(id)).branch).toBe(`whaleshark/${firstWords}`);
    expect(scene.logs).toContain(
      `Waited ${branchNameGraceMs} ms for the name of a new worktree's branch, and none came`,
    );
    endNaming();
  }, 30_000);

  test("is not asked for with a typed name or without a hint", async () => {
    const branchName = vi.fn(async () => "add-search");
    const scene = await open({ branchName });
    const typed = await scene.start({ branch: "mine", hint });
    const bare = await scene.start();
    expect((await scene.details(typed)).branch).toBe("mine");
    expect((await scene.details(bare)).branch).toBe("whaleshark/session");
    expect(branchName).not.toHaveBeenCalled();
  });

  test("is not waited for when the worktree cannot be made", async () => {
    let endNaming = () => {};
    let signal: AbortSignal | undefined;
    const scene = await open({
      branchName: (options) => {
        signal = options.signal;
        return new Promise((resolve) => {
          endNaming = () => resolve("too-late");
        });
      },
    });
    await expect(
      scene.start({ base: { kind: "local", branch: "gone" }, hint }),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(signal?.aborted ?? true).toBe(true);
    expectNothingLeft(scene, ["main"]);
    endNaming();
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
            branch: `whaleshark/${session}`,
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
              branch: `whaleshark/${session}`,
              state: "ready",
              folder: `/w/${session}`,
              sessionFolder: `/w/${session}`,
              repository: "/r/.git",
            },
            () => Promise.resolve(),
          ),
      },
      worktrees: {
        restore: () => Promise.reject(new Error("No restoration in these tests")),
        remember: () => Promise.resolve(),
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
});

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
  test.each(["queue", "steer", "send now"] as const)(
    "Stop wins over %s waiting for the worktree",
    async (delivery) => {
      const presence = heldPresence();
      const scene = await open({ presenceFiles: presence.files, clock: presence.clock });
      const session = await scene.start({ hint: "Stopping" });
      await scene.call("sessions.send", { session, text: "first" });
      await vi.waitFor(() => expect(scene.agent.last().turns).toEqual(["first"]));
      await scene.call("sessions.send", { session, text: "queued", delivery: "queue" });
      const entry = (await scene.call("sessions.queue", { session })).entries[0]!.id;
      presence.hold(true);
      const sending =
        delivery === "send now"
          ? scene.call("sessions.sendQueued", { session, entry })
          : scene.call("sessions.send", { session, text: "later", delivery });
      await vi.waitFor(() => expect(presence.waiting()).toBe(1));
      const stopping = scene.call("sessions.stop", { session });
      scene.agent.report({ type: "turn-ended", outcome: "interrupted" });
      await stopping;
      presence.hold(false);
      presence.release();
      await expect(sending).rejects.toMatchObject({ code: errorCode.conflict });
      expect((await scene.data(session)).state).toBe("stopped");
      expect(scene.agent.last().turns).toEqual(["first"]);
      expect((await scene.call("sessions.queue", { session })).entries).toMatchObject([
        { id: entry },
      ]);
    },
  );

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

  const owners = [
    {
      owner: "project",
      save: (scene: Scene, value: string) =>
        scene.call("projects.setSecret", { project: scene.project, name: "TOKEN", value }),
    },
    {
      owner: "agent",
      save: (scene: Scene, value: string) =>
        scene.call("agents.setSecret", { agent: "test", name: "TOKEN", value }),
    },
  ];
  const openedWith = (scene: Scene) =>
    scene.agent.opened.map(({ options, turns }) => ({ value: options.env.TOKEN, turns }));

  test.each(owners)(
    "an agent opens with the variables its $owner has once the worktree is checked, and one changed while the agent opens closes it when its turn ends",
    async ({ save }) => {
      const presence = heldPresence();
      const scene = await open({ presenceFiles: presence.files, clock: presence.clock });
      await save(scene, "first-value");
      const id = await scene.start({ hint: "Values" });
      presence.hold(true);
      const sending = scene.call("sessions.send", { session: id, text: "one" });
      for (const path of ["the worktree's folder", "the session's folder"]) {
        await vi.waitFor(() => expect(presence.waiting(), path).toBe(1));
        presence.release();
      }
      await sending;
      await vi.waitFor(() => expect(presence.waiting()).toBe(1));
      await save(scene, "second-value");
      let finishOpening = () => {};
      scene.agent.failures.hold = new Promise((resolve) => (finishOpening = resolve));
      presence.hold(false);
      presence.release();
      await vi.waitFor(() => expect(scene.agent.opens.held).toBe(1));
      await save(scene, "third-value");
      finishOpening();
      await vi.waitFor(() =>
        expect(openedWith(scene)).toEqual([{ value: "second-value", turns: ["one"] }]),
      );
      scene.agent.report({ type: "turn-ended", outcome: "done" });
      await vi.waitFor(() => expect(scene.agent.last().closes).toBe(1));
      await scene.call("sessions.send", { session: id, text: "two" });
      await vi.waitFor(() =>
        expect(openedWith(scene)).toEqual([
          { value: "second-value", turns: ["one"] },
          { value: "third-value", turns: ["two"] },
        ]),
      );
    },
  );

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

  test.each(["queued", "restored"])(
    "a %s message runs once after a restart during the worktree check",
    async (kind) => {
      const { scene, id, presence } = await queuedScene();
      const store = new SessionStore(scene.db);
      if (kind === "restored") {
        const entry = (await scene.call("sessions.queue", { session: id })).entries[0]!.id;
        await scene.call("sessions.unqueue", { session: id, entry });
        expect(store.delayedQueues()).toEqual([]);
        presence.release();
        await vi.waitFor(() => expect(presence.checking()).toBe(0));
        presence.hold(true);
        await scene.call("sessions.restoreQueued", { session: id, entry });
        await vi.waitFor(() => expect(presence.waiting()).toBe(1));
        presence.hold(false);
      }
      await stopScenes();
      const restarted = await open({ db: scene.db });
      presence.release();
      await vi.waitFor(() => expect(presence.checking()).toBe(0));
      await vi.waitFor(() => expect(restarted.agent.last().turns).toEqual(["queued"]));
      expect(store.delayedQueues()).toEqual([]);
      restarted.agent.report({ type: "turn-ended", outcome: "done" });
      await vi.waitFor(async () => expect((await restarted.data(id)).state).toBe("done"));
      expect((await restarted.call("sessions.queue", { session: id })).entries).toEqual([]);
      expect(scene.agent.last().turns).toEqual(["first"]);
      expect(restarted.agent.opened.flatMap((opened) => opened.turns)).toEqual(["queued"]);
    },
  );

  test("a follow-up restored while a child stops stays queued before and after restart", async () => {
    const seed = await open();
    const session = await seed.start({ hint: "Parent" });
    const child = await inProject(seed);
    await stopScenes();
    const { db } = seed;
    db.prepare("UPDATE sessions SET parent_id=?,started_by=? WHERE id=?").run(
      session,
      session,
      child,
    );
    const presence = heldPresence();
    const scene = await open({ db, presenceFiles: presence.files, clock: presence.clock });
    await scene.call("sessions.send", { session, text: "first" });
    await vi.waitFor(() => expect(scene.agent.last().turns).toEqual(["first"]));
    await scene.call("sessions.send", { session, text: "later", delivery: "queue" });
    const entry = (await scene.call("sessions.queue", { session })).entries[0]!.id;
    await scene.call("sessions.unqueue", { session, entry });
    scene.agent.report({ type: "turn-ended", outcome: "done" });
    await scene.call("sessions.send", { session: child, text: "work" });
    await vi.waitFor(() => expect(scene.agent.last().turns).toEqual(["work"]));
    const stopping = scene.call("sessions.stop", { session });
    await vi.waitFor(() => expect(scene.agent.last().interrupts).toBe(1));
    presence.hold(true);
    await scene.call("sessions.restoreQueued", { session, entry });
    scene.agent.report({ type: "turn-ended", outcome: "interrupted" });
    await stopping;
    presence.hold(false);
    presence.release();
    await vi.waitFor(() => expect(presence.checking()).toBe(0));
    expect((await scene.call("sessions.queue", { session })).entries).toMatchObject([
      { id: entry },
    ]);
    await stopScenes();
    expect(new SessionStore(db).delayedQueues()).toEqual([]);
    const next = await open({ db });
    await next.recovered;
    expect((await next.call("sessions.queue", { session })).entries).toMatchObject([{ id: entry }]);
    expect(next.agent.opened).toEqual([]);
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

const preparationFeatures = ["worktree-preparation"];

function watchCheckouts(gate?: Promise<void>) {
  const make = gitRuns.gitRunner;
  const adds = vi.fn();
  vi.spyOn(gitRuns, "gitRunner").mockImplementation((options) => {
    const run = make(options);
    return async (command) => {
      if (command.args.includes("worktree") && command.args.includes("add")) {
        adds(command.args);
        if (gate) await gate;
      }
      return run(command);
    };
  });
  return adds;
}

test("a large checkout made while typing becomes the session folder without another checkout", async () => {
  const adds = watchCheckouts();
  for (let i = 0; i < 512; i++) write(repo, "nested/file-" + i, "sample".repeat(500));
  commitAll(env, repo, "larger folder");
  const scene = await open();
  const project = await scene.add(join(repo, "nested"));
  const preparation = crypto.randomUUID();
  const base = { kind: "current" } as const;
  const prepare = () =>
    scene.call("worktrees.prepare", { project, preparation, base }, preparationFeatures);
  const start = (branch: string) =>
    scene.call(
      "sessions.start",
      { project, agent: "test", worktree: { base, branch, preparation } },
      preparationFeatures,
    );

  expect(await prepare()).toEqual({ accepted: false });
  await start("ordinary");
  expect(adds).toHaveBeenCalledTimes(1);
  await scene.call("settings.update", { prepareWorktrees: true }, preparationFeatures);
  expect(await prepare()).toEqual({ accepted: true });
  expect(await prepare()).toEqual({ accepted: true });
  const folder = () =>
    git(env, repo, "worktree", "list", "--porcelain")
      .split("\n")
      .find((line) => line.includes(".prepare-"))
      ?.slice(9);
  await vi.waitFor(() => expect(folder()).toBeTruthy(), { timeout: 10000 });
  const path = folder()!;
  expect(git(env, repo, "worktree", "list", "--porcelain")).toContain("detached");
  expect(existsSync(join(path, ".env"))).toBe(false);
  const { session } = await start("reused");
  const details = await scene.details(session.id);
  expect(details.sessionFolder).toBe(join(details.folder, "nested"));
  expect(readFileSync(join(details.sessionFolder, "file-511"), "utf8")).toBe("sample".repeat(500));
  expect(adds).toHaveBeenCalledTimes(2);
  expect(existsSync(path)).toBe(false);
  expect(git(env, details.folder, "branch", "--show-current").trim()).toBe("reused");
});

test("two drafts stay separate and a start takes over an unfinished checkout", async () => {
  let resume!: () => void;
  const adds = watchCheckouts(
    new Promise<void>((done) => {
      resume = done;
    }),
  );
  const scene = await open();
  const project = scene.project;
  const base = { kind: "current" } as const;
  await scene.call("settings.update", { prepareWorktrees: true }, preparationFeatures);
  const drafts = [crypto.randomUUID(), crypto.randomUUID()];
  for (const preparation of drafts)
    await scene.call("worktrees.prepare", { project, preparation, base }, preparationFeatures);
  await vi.waitFor(() => expect(adds).toHaveBeenCalledOnce());
  const started = drafts.map((preparation, i) =>
    scene.call(
      "sessions.start",
      { project, agent: "test", worktree: { base, branch: "draft-" + i, preparation } },
      preparationFeatures,
    ),
  );
  resume();
  const result = await Promise.all(started);
  expect(result[0].session.id).not.toBe(result[1].session.id);
  expect(adds).toHaveBeenCalledTimes(2);
});

test.each(["advanced", "different"])(
  "a base that is %s uses the submitted revision at Send",
  async (change) => {
    const scene = await open();
    const project = scene.project;
    git(env, repo, "branch", "previous");
    await scene.call("settings.update", { prepareWorktrees: true }, preparationFeatures);
    const preparation = crypto.randomUUID();
    await scene.call(
      "worktrees.prepare",
      { project, preparation, base: { kind: "current" } },
      preparationFeatures,
    );
    await vi.waitFor(() => expect(git(env, repo, "worktree", "list")).toContain(".prepare-"), {
      timeout: 10000,
    });
    write(repo, "a.txt", "new");
    commitAll(env, repo, "second");
    const base: WorktreeBase =
      change === "advanced" ? { kind: "current" } : { kind: "local", branch: "previous" };
    const { session } = await scene.call(
      "sessions.start",
      { project, agent: "test", worktree: { base, branch: "result", preparation } },
      preparationFeatures,
    );
    expect(head((await scene.details(session.id)).folder)).toBe(
      head(repo, change === "advanced" ? "HEAD" : "previous"),
    );
  },
);

test.each([true, false])(
  "only Send fetches a remote base and respects fetch = %s",
  async (fetch) => {
    remoteWithClone();
    const scene = await open();
    const project = scene.project;
    const base = { kind: "remote", remote: "origin", branch: "main", fetch } as const;
    const preparation = crypto.randomUUID();
    git(env, repo, "remote", "set-url", "origin", join(root, "missing.git"));
    await scene.call("settings.update", { prepareWorktrees: true }, preparationFeatures);
    await scene.call("worktrees.prepare", { project, preparation, base }, preparationFeatures);
    await vi.waitFor(() => expect(git(env, repo, "worktree", "list")).toContain(".prepare-"));
    const start = scene.call(
      "sessions.start",
      { project, agent: "test", worktree: { base, preparation, branch: "sent" } },
      preparationFeatures,
    );
    if (fetch) {
      expect((await failure(start)).code).toBe(errorCode.fetchFailed);
      await vi.waitFor(() => expect(git(env, repo, "worktree", "list")).not.toContain(".prepare-"));
      expect(branches()).toEqual(["main"]);
    } else {
      const { session, copied } = await start;
      const { folder } = await scene.details(session.id);
      expect(head(folder)).toBe(head(repo, "origin/main"));
      expect(copied?.files).toBe(1);
      expect(readFileSync(join(folder, ".env"), "utf8")).toBe("SECRET=1\n");
    }
  },
);

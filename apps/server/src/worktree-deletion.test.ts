import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  deleteSessionFeature,
  deleteSessionWorktreeFeature,
  errorCode,
  methods,
  privateFilesFeature,
} from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { commitAll, git, write } from "./git-test-support.ts";
import {
  branches,
  env,
  failure,
  open,
  repo,
  rows,
  steppedGit,
  useWorktreeScene,
  worktreeList,
  type Scene,
  type SceneOptions,
} from "./session-worktrees-test-support.ts";
import { fingerprintKeptMs, uncheckedRemovalMessage } from "./session-worktrees.ts";
import { TestClock } from "./test-sessions.ts";
import { removeTimeLimitMs } from "./worktrees.ts";
import { waitForStep } from "./worktree-test-support.ts";
import { deletionCheckLimitMs, uncheckedInTimeMessage } from "./worktree-deletion.ts";

vi.setConfig({ testTimeout: 60_000 });
useWorktreeScene();

const announced = [deleteSessionFeature, privateFilesFeature, deleteSessionWorktreeFeature];
const branch = "topic";
const fingerprint = expect.stringMatching(/^[0-9a-f]{64}$/);
const refused = { code: errorCode.invalidParams, message: uncheckedRemovalMessage };

async function archived(scene: Scene, name = branch) {
  const session = await scene.start({ branch: name });
  const { folder } = await scene.details(session);
  await scene.call("sessions.archive", { session, archived: true });
  return { session, folder };
}

async function setup(options: SceneOptions = {}) {
  const scene = await open(options);
  return { scene, ...(await archived(scene)) };
}

async function ask(scene: Scene, session: string) {
  const result = await scene.call("sessions.privateFiles", { session }, announced);
  return methods["sessions.privateFiles"].result.parse(result).worktree;
}

async function offered(scene: Scene, session: string) {
  const worktree = await ask(scene, session);
  if (!worktree?.fingerprint) throw new Error(`Not offered: ${JSON.stringify(worktree)}`);
  return worktree.fingerprint;
}

async function remove(scene: Scene, session: string, removeWorktree?: string) {
  const params = { session, ...(removeWorktree && { removeWorktree }) };
  const result = await scene.call("sessions.delete", params, announced);
  return methods["sessions.delete"].result.parse(result);
}

const sessions = (scene: Scene) => rows(scene, "sessions").map(({ id }) => id);

function untouched(folder: string, name = branch) {
  expect(existsSync(folder)).toBe(true);
  expect(worktreeList()).toContain(folder);
  expect(branches()).toContain(name);
}

describe("what becomes of the worktree", () => {
  test("an untouched one can be removed", async () => {
    const { scene, session, folder } = await setup();
    expect(await ask(scene, session)).toEqual({
      folder,
      branch,
      state: "removable",
      commits: 0,
      fingerprint,
    });
  });

  test("commits that are nowhere else are counted and do not count against it", async () => {
    const { scene, session, folder } = await setup();
    for (const file of ["b.txt", "c.txt"]) {
      write(folder, file);
      commitAll(env, folder);
    }
    expect(await ask(scene, session)).toMatchObject({ state: "removable", commits: 2 });
  });

  test("changed, new and changed ignored files are counted together", async () => {
    const { scene, session, folder } = await setup();
    write(folder, "b.txt");
    commitAll(env, folder);
    write(folder, "new.txt");
    expect(await ask(scene, session)).toEqual({
      folder,
      branch,
      state: "changes",
      files: 1,
      commits: 1,
    });
    write(folder, "a.txt", "two\n");
    write(folder, ".env", "SECRET=2\n");
    expect(await ask(scene, session)).toMatchObject({ state: "changes", files: 3 });
  });

  test.each([
    {
      why: "a detached checkout with a commit of its own",
      arrange: (folder: string) => {
        git(env, folder, "checkout", "-q", "--detach");
        write(folder, "b.txt");
        commitAll(env, folder);
      },
      message: "HEAD is not on the worktree's branch.",
    },
    {
      why: "a lock",
      arrange: (folder: string) => git(env, repo, "worktree", "lock", folder),
      message: "Git has the worktree locked.",
    },
    {
      why: "another repository in an ignored folder",
      arrange: (folder: string) => {
        write(repo, ".git/info/exclude", "deps/\n");
        mkdirSync(join(folder, "deps", "inner"), { recursive: true });
        git(env, join(folder, "deps", "inner"), "init", "-q");
      },
      message: "Nested Git repository at 'deps/inner/.git'",
    },
  ])("$why keeps it", async ({ arrange, message }) => {
    const { scene, session, folder } = await setup();
    arrange(folder);
    expect(await ask(scene, session)).toEqual({
      folder,
      branch,
      state: "kept",
      message: expect.stringContaining(message.replace(/'.*'/, "")),
    });
  });

  test("one that a copy or a subagent also uses is shared, seen from each of them", async () => {
    const before = await open();
    const owner = await before.start({ branch });
    const { folder } = await before.details(owner);
    const start = async () =>
      (await before.call("sessions.start", { project: before.project, agent: "test" })).session.id;
    const [copy, child] = [await start(), await start()];
    for (const session of [owner, copy, child])
      await before.call("sessions.archive", { session, archived: true });
    before.db
      .prepare(
        "UPDATE sessions SET worktree_id = (SELECT worktree_id FROM sessions WHERE id = ?) WHERE id = ?",
      )
      .run(owner, copy);
    const adopt = before.db.prepare("UPDATE sessions SET parent_id = ? WHERE id = ?");
    adopt.run(owner, child);

    const steps = steppedGit(["status"]);
    const scene = await open({ db: before.db, environment: steps.environment });
    const asked = steps.calls().length;
    const shared = { folder, branch, state: "shared" };
    for (const session of [owner, copy, child]) expect(await ask(scene, session)).toEqual(shared);
    expect(steps.calls()).toHaveLength(asked);
    expect(await remove(scene, copy)).toEqual({});
    expect(await ask(scene, owner)).toEqual(shared);
    expect(await remove(scene, child)).toEqual({});
    untouched(folder);
    steps.open("status");
    expect(await ask(scene, owner)).toMatchObject({ state: "removable" });
  });

  test("one deleted by hand, or with another repository in its place, is missing", async () => {
    const { scene, session, folder } = await setup();
    rmSync(folder, { recursive: true });
    const missing = { folder, branch, state: "missing" };
    expect(await ask(scene, session)).toEqual(missing);
    mkdirSync(folder);
    git(env, folder, "init", "-q");
    expect(await ask(scene, session)).toEqual(missing);
  });

  test("a session without one, with a removed one, or of an older app says nothing", async () => {
    const { scene, session } = await setup();
    const older = [deleteSessionFeature, privateFilesFeature];
    expect(await scene.call("sessions.privateFiles", { session }, older)).toEqual({});
    await scene.checkThenRemove(session);
    expect(await ask(scene, session)).toBeUndefined();
    const other = (await scene.call("sessions.start", { project: scene.project, agent: "test" }))
      .session.id;
    await scene.call("sessions.archive", { session: other, archived: true });
    expect(await ask(scene, other)).toBeUndefined();
  });

  test("a check that takes too long keeps it, and the session can still be deleted", async () => {
    const { scene: before, session, folder } = await setup();
    const clock = new TestClock();
    const steps = steppedGit(["status"]);
    const scene = await open({ db: before.db, environment: steps.environment, clock });
    const asked = ask(scene, session);
    await waitForStep(steps, "status");
    clock.advance(deletionCheckLimitMs);
    expect(await asked).toEqual({ folder, branch, state: "kept", message: uncheckedInTimeMessage });
    steps.open("status");
    expect(await remove(scene, session)).toEqual({});
    untouched(folder);
  });

  test("a check that fails keeps it", async () => {
    const { scene, session, folder } = await setup();
    rmSync(join(repo, ".git", "HEAD"));
    expect(await ask(scene, session)).toMatchObject({ folder, branch, state: "kept" });
  });
});

describe("deleting the session", () => {
  test("removes the worktree and a branch whose commits are elsewhere", async () => {
    const { scene, session, folder } = await setup();
    write(folder, "deps/package.js");
    write(repo, ".git/info/exclude", "deps/\n");
    const changed = vi.spyOn(scene.directory, "forgetSessions");
    const print = await offered(scene, session);
    changed.mockImplementation(() => expect(existsSync(folder)).toBe(true));
    expect(await remove(scene, session, print)).toEqual({});
    expect(changed).toHaveBeenCalledOnce();
    expect(existsSync(folder)).toBe(false);
    expect(worktreeList()).toEqual([repo]);
    expect(branches()).toEqual(["main"]);
    expect(sessions(scene)).toEqual([]);
    expect(rows(scene, "worktrees")).toMatchObject([{ state: "removed" }]);
  });

  test("keeps a branch with commits of its own", async () => {
    const { scene, session, folder } = await setup();
    write(folder, "b.txt");
    commitAll(env, folder, "only here");
    expect(await remove(scene, session, await offered(scene, session))).toEqual({});
    expect(existsSync(folder)).toBe(false);
    expect(worktreeList()).toEqual([repo]);
    expect(git(env, repo, "log", "-1", "--format=%s", branch).trim()).toBe("only here");
  });

  test("leaves the worktree, its branch and its record when it is not asked for", async () => {
    const { scene, session, folder } = await setup();
    await offered(scene, session);
    expect(await remove(scene, session)).toEqual({});
    untouched(folder);
    expect(rows(scene, "worktrees")).toMatchObject([{ state: "ready", session_id: null }]);
  });

  test.each([
    {
      what: "a new file",
      arrange: (folder: string) => write(folder, "late.txt"),
      message: "The worktree has uncommitted changes.",
    },
    {
      what: "a commit",
      arrange: (folder: string) => {
        write(folder, "late.txt");
        commitAll(env, folder);
      },
      message: "The worktree changed after it was checked.",
    },
    {
      what: "a repository in an ignored folder",
      arrange: (folder: string) => {
        write(repo, ".git/info/exclude", "deps/\n");
        mkdirSync(join(folder, "deps"));
        git(env, join(folder, "deps"), "init", "-q");
      },
      message: expect.stringContaining("Nested Git repository"),
    },
  ])("$what after the question keeps the worktree and says where", async (late) => {
    const { scene, session, folder } = await setup();
    const print = await offered(scene, session);
    late.arrange(folder);
    expect(await remove(scene, session, print)).toEqual({
      keptWorktree: { folder, message: late.message },
    });
    expect(sessions(scene)).toEqual([]);
    untouched(folder);
    expect(rows(scene, "worktrees")).toMatchObject([{ state: "ready", session_id: null }]);
  });

  test("a folder that is gone after the question is not reported as kept", async () => {
    const { scene, session, folder } = await setup();
    const print = await offered(scene, session);
    rmSync(folder, { recursive: true });
    expect(await remove(scene, session, print)).toEqual({});
    expect(sessions(scene)).toEqual([]);
  });

  test("a fingerprint that the question did not give deletes nothing", async () => {
    const clock = new TestClock();
    const { scene, session, folder } = await setup({ clock });
    const other = await archived(scene, "other");
    const { fingerprint: checked } = await scene.call("worktrees.check", { session });
    const elsewhere = await offered(scene, other.session);
    for (const print of ["0".repeat(64), checked, elsewhere])
      expect(await failure(remove(scene, session, print))).toEqual(refused);
    const print = await offered(scene, session);
    expect(print).toBe(checked);
    expect(
      await failure(
        scene.call("sessions.delete", { session, deleteFiles: true, removeWorktree: print }),
      ),
    ).toMatchObject({ code: errorCode.invalidParams });
    clock.jump(fingerprintKeptMs + 1);
    expect(await failure(remove(scene, session, print))).toEqual(refused);
    expect(sessions(scene)).toHaveLength(2);
    untouched(folder);
    untouched(other.folder, "other");
    const again = await offered(scene, session);
    clock.jump(fingerprintKeptMs);
    expect(await remove(scene, session, again)).toEqual({});
    expect(existsSync(folder)).toBe(false);
  });

  test("a deletion refused for another reason leaves the worktree untouched", async () => {
    const { scene, session, folder } = await setup();
    const print = await offered(scene, session);
    await scene.call("sessions.archive", { session, archived: false });
    expect(await failure(remove(scene, session, print))).toMatchObject({
      code: errorCode.notAllowed,
    });
    expect(sessions(scene)).toEqual([session]);
    untouched(folder);
  });

  test("a removal that takes too long is reported, and the session is gone at once", async () => {
    const clock = new TestClock();
    const steps = steppedGit(["remove"]);
    const { scene, session, folder } = await setup({ clock, environment: steps.environment });
    const print = await offered(scene, session);
    const deleting = remove(scene, session, print);
    await waitForStep(steps, "remove");
    expect(sessions(scene)).toEqual([]);
    clock.advance(removeTimeLimitMs);
    expect(await deleting).toEqual({
      keptWorktree: { folder, message: "The worktree could not be removed in time." },
    });
    untouched(folder);
  });
});

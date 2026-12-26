import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vite-plus/test";
import { commitAll, git, pathWith, write, writeGitWrapper } from "./git-test-support.ts";
import { TestClock } from "./test-sessions.ts";
import { waitForStep } from "./worktree-test-support.ts";
import {
  branches,
  env,
  failure,
  head,
  open,
  remoteWithClone,
  repo,
  root,
  type Scene,
  steppedGit,
  storeCreating,
  useWorktreeScene,
} from "./session-worktrees-test-support.ts";

vi.setConfig({ testTimeout: 120_000 });

useWorktreeScene();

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

  test("a local tag cannot stand in for a missing remote target", async () => {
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
    git(env, repo, "tag", ref, "topic");
    clock.jump(2 * 3_600_000);
    expect((await plan(scene)).proposed).toEqual([]);
  });

  test.each([
    ["after", "present"],
    ["before", "absent"],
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

  test.each(["last copy", "symbolic branch"])(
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

  test("a failed reply after update-ref reports the actual removal", async () => {
    const clock = new TestClock();
    const bin = join(root, "bin");
    writeGitWrapper(
      bin,
      env,
      `case " $* " in *" update-ref "*) "$real" "$@" || exit $?; exit 1;; esac`,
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

  test("a long turn settling without usage protects the worktree through restart", async () => {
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
    expect((await restarted.data(session)).lastActivity).toBe(sent + 20 * day);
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
});

test("a removal before an automatic continue leaves a notice when the continue comes", async () => {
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
  const { results } = await scene.call("worktrees.cleanUp", {
    plan,
    remove: [session],
    deleteBranches: [],
  });
  expect(results).toMatchObject([{ outcome: "removed" }]);
  clock.advance(60_000);
  await vi.waitFor(async () =>
    expect((await scene.call("timeline.fetch", { session })).items.at(-1)).toMatchObject({
      kind: "notice",
      text: expect.stringContaining("its worktree is gone"),
    }),
  );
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
  const closing = new Promise<void>((resolve) => {
    scene.agent.failures.onClose = resolve;
  });
  const removing = scene.call("worktrees.cleanUp", { plan, remove: [session], deleteBranches: [] });
  await closing;
  expect(scene.agent.last().closes).toBe(1);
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

test("a plan reports the runner's diagnostic for old Git", async () => {
  const clock = new TestClock();
  const scene = await open({ clock });
  const session = await scene.start({ branch: "diagnostic" });
  clock.jump(15 * 86_400_000);
  const bin = join(root, "bin");
  writeGitWrapper(bin, env, "echo 'git version 2.33.9'; exit 0");
  const next = await open({ clock, db: scene.db, environment: { ...env, PATH: bin } });
  const review = await next.call("worktrees.cleanupPlan", {});
  expect(review.skipped).toMatchObject([
    {
      session,
      reason: "check_failed",
      message: expect.stringContaining("Git 2.33.9 is older than 2.34.0"),
    },
  ]);
});

test.each(["H", "S"])(
  "a large tracked listing of %s records keeps only local hidden entries",
  async (tag) => {
    const bin = join(root, "bin");
    writeGitWrapper(
      bin,
      env,
      `case " $* " in *" ls-files -v -z "*)
    "${process.execPath}" -e 'const path = ("x".repeat(225) + "/").repeat(10); for (let i = 0; i < 15000; i++) process.stdout.write("${tag} " + path + i + "\\0")'
  ;; esac`,
    );
    const scene = await open({ environment: { ...env, PATH: pathWith(env, bin) } });
    const session = await scene.start({ branch: "large" });
    const { folder } = await scene.details(session);
    write(folder, "config", "shared");
    commitAll(env, folder);
    expect((await scene.call("worktrees.check", { session })).changed.count).toBe(0);
    git(env, folder, "update-index", "--assume-unchanged", "config");
    write(folder, "config", "local");
    expect((await scene.call("worktrees.check", { session })).changed.paths).toEqual(["config"]);
  },
);

test.each(["--assume-unchanged", "--skip-worktree"])(
  "a sweep keeps merged work with local edits hidden by %s",
  async (flag) => {
    remoteWithClone();
    git(env, repo, "remote", "set-head", "origin", "main");
    const clock = new TestClock();
    const scene = await open({ clock });
    const session = await scene.start({ branch: "swept" });
    const { folder } = await scene.details(session);
    write(folder, "config", "shared");
    commitAll(env, folder);
    git(env, repo, "push", "origin", "swept:main");
    git(env, folder, "update-index", flag, "config");
    write(folder, "config", "local");
    clock.jump(15 * 86_400_000);
    await scene.call("settings.update", { worktreeSweep: true });
    clock.advance(60_000);
    await vi.waitFor(
      () =>
        expect(scene.logs.some((line) => line.includes("Automatic worktree cleanup removed"))).toBe(
          true,
        ),
      { timeout: 10_000 },
    );
    expect((await scene.details(session)).state).toBe("ready");
    expect(readFileSync(join(folder, "config"), "utf8")).toBe("local");
    const check = await scene.call("worktrees.check", { session });
    expect(check.changed).toEqual({ count: 1, paths: ["config"] });
    write(folder, "config", "another edit");
    expect((await scene.call("worktrees.check", { session })).fingerprint).not.toBe(
      check.fingerprint,
    );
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

test("expiry at update-ref records the removed checkout even when the branch stays", async () => {
  const clock = new TestClock();
  const steps = steppedGit(["update-ref"]);
  const scene = await open({ clock, environment: steps.environment });
  const session = await scene.start({ branch: "late" });
  clock.jump(15 * 86_400_000);
  const { plan } = await scene.call("worktrees.cleanupPlan", {});
  const running = scene.call("worktrees.cleanUp", {
    plan,
    remove: [session],
    deleteBranches: [],
  });
  await waitForStep(steps, "update-ref");
  clock.advance(300_000);
  expect((await running).results).toEqual([
    { session, outcome: "removed", branchDeleted: false, folderLeft: false },
  ]);
  expect((await scene.details(session)).state).toBe("removed");
  expect(branches()).toContain("late");
});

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

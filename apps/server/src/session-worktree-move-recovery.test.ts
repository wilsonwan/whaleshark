import {
  chmodSync,
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vite-plus/test";
import { fullBelow, PatientDatabase, roomFrom } from "./full-disk.ts";
import { migrations } from "./migrations.ts";
import {
  git,
  gitExitCode,
  pathWith,
  write,
  writeGitWrapper,
  commitAll,
} from "./git-test-support.ts";
import { MoveFiles } from "./git-move-files.ts";
import { TestClock } from "./test-sessions.ts";
import { waitForStep } from "./worktree-test-support.ts";
import {
  atPhase,
  branches,
  env,
  failure,
  head,
  inProject,
  moveRow,
  open,
  originalFileMethod,
  privateRefs,
  repo,
  restartMove,
  root,
  rows,
  status,
  steppedGit,
  useWorktreeScene,
  worktreeList,
} from "./session-worktrees-test-support.ts";

vi.setConfig({ testTimeout: 120_000 });

useWorktreeScene();

describe("move guards and recovery", () => {
  test.for(["parent", "reftable"])(
    "recovery keeps an unrecorded %s branch and releases the session",
    async (kind, { skip }) => {
      const branch = kind === "parent" ? "feature/test" : "feature";
      if (
        kind === "reftable" &&
        gitExitCode(env, repo, "refs", "migrate", "--ref-format=reftable") !== 0
      )
        skip();
      const scene = await open();
      const session = await inProject(scene);
      write(repo, "a.txt", "edit");
      atPhase(scene, "saved", () => {
        git(env, repo, "branch", "feature");
      });
      scene.db.exec(
        "CREATE TRIGGER interrupt BEFORE UPDATE OF phase ON worktree_moves WHEN NEW.phase='failed' BEGIN SELECT RAISE(ABORT,'interrupt'); END",
      );
      await expect(scene.call("sessions.moveToWorktree", { session, branch })).rejects.toThrow();
      expect(moveRow(scene)?.phase).toBe("saved");
      scene.db.exec("DROP TRIGGER interrupt; DROP TRIGGER during_move");
      const next = await restartMove(scene);
      await next.call("sessions.moveToWorktree", { session, branch: "retry" });
      expect(branches()).toEqual(["feature", "main", "retry"]);
      expect(privateRefs()).toBe("");
    },
  );

  test("clearing a nested folder preserves a later file inside it", async () => {
    const scene = await open();
    const session = await inProject(scene);
    write(repo, "a", "base");
    commitAll(env, repo);
    rmSync(join(repo, "a"));
    write(repo, "a/b/c/file", "nested");
    atPhase(scene, "applied", () => write(repo, "a/b/later", "later"));
    const result = await scene.call("sessions.moveToWorktree", { session });
    expect(readdirSync(join(repo, "a/b"))).toEqual(["later"]);
    expect(result.left.paths).toContain("a");
    expect(readFileSync(join(repo, "a/b/later"), "utf8")).toBe("later");
    expect(readFileSync(join((await scene.details(session)).folder, "a/b/c/file"), "utf8")).toBe(
      "nested",
    );
  });

  test("rolls back a nested directory replacement after the source changes", async () => {
    const steps = steppedGit(["cat-file"]);
    const scene = await open({ environment: steps.environment });
    const session = await inProject(scene);
    write(repo, "a/b/file", "base");
    commitAll(env, repo);
    rmSync(join(repo, "a"), { recursive: true });
    write(repo, "a", "replacement");
    const moving = scene.call("sessions.moveToWorktree", { session });
    await waitForStep(steps, "cat-file");
    write(repo, "a", "later");
    steps.open("cat-file");
    await expect(moving).rejects.toMatchObject({ code: "changed" });
    expect(readFileSync(join(repo, "a"), "utf8")).toBe("later");
    expect(worktreeList()).toEqual([repo]);
    expect(privateRefs()).toBe("");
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

  async function fillingDisk(point: "snapshot" | "branch" | "destination" | "completion") {
    const db = new PatientDatabase(":memory:");
    for (const migration of migrations) migration.run(db);
    let free = roomFrom;
    db.watchDisk({ free: () => free, log: () => {}, fail: vi.fn() });
    const scene = await open({ db });
    const session = await inProject(scene);
    write(repo, "a.txt", "pending");
    const fill = () => {
      free = fullBelow - 1;
    };
    if (point === "snapshot") fill();
    else if (point === "destination") {
      db.function("fill_disk", () => {
        fill();
        return null;
      });
      db.exec(
        "CREATE TRIGGER during_move AFTER UPDATE OF saved ON worktree_moves WHEN NEW.applied_index=1 BEGIN SELECT fill_disk(); END",
      );
    } else atPhase(scene, point === "branch" ? "saved" : "applied", fill);
    const crash = () => {
      expect(db.isFull()).toBe(true);
      // PatientDatabase expects an open transaction to commit when space returns.
      db.exec("ROLLBACK; BEGIN IMMEDIATE");
      free = roomFrom;
      db.exec("DROP TRIGGER IF EXISTS during_move");
    };
    return { scene, session, crash };
  }

  test("a buffered initial move leaves no orphaned recovery ref after a crash", async () => {
    const { scene, session, crash } = await fillingDisk("snapshot");
    const result = await failure(scene.call("sessions.moveToWorktree", { session }));
    expect(result.code).toBe("storage_full");
    crash();
    expect(moveRow(scene)).toBeUndefined();
    const next = await open({ db: scene.db });
    await next.recovered;
    expect(privateRefs()).toBe("");
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("pending");
    await next.turnDone(session);
  });

  test.each(["destination", "branch"] as const)(
    "a full disk while recording the %s leaves the source usable after a crash",
    async (point) => {
      const { scene, session, crash } = await fillingDisk(point);
      const result = await failure(scene.call("sessions.moveToWorktree", { session }));
      expect(result.code).toBe("storage_full");
      expect(branches()).toEqual(["main"]);
      expect(worktreeList()).toEqual([repo]);
      if (point === "branch")
        expect(
          scene.db.prepare("SELECT applied_files FROM worktree_moves").get()?.applied_files,
        ).toBe(0);
      crash();
      expect(moveRow(scene)?.phase).toBe("saved");
      const next = await restartMove(scene);
      await next.turnDone(session);
      expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("pending");
      expect(worktreeList()).toEqual([repo]);
      expect(branches()).toEqual(["main"]);
      expect(privateRefs()).toBe("");
      expect(moveRow(next)).toBeUndefined();
    },
  );

  test("a buffered completion keeps the destination private until recovery", async () => {
    const { scene, session, crash } = await fillingDisk("completion");
    await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
      code: "git_failed",
      message: expect.stringContaining("pending"),
    });
    expect((await scene.data(session)).worktree).toBeNull();
    expect(moveRow(scene)?.phase).toBe("applied");
    await expect(scene.call("sessions.send", { session, text: "go" })).rejects.toMatchObject({
      code: "session_busy",
    });
    const folder = worktreeList().find((path) => path !== repo)!;
    crash();
    expect(moveRow(scene)?.phase).toBe("applied");
    const next = await restartMove(scene);
    await next.turnDone(session);
    expect(await next.details(session)).toMatchObject({ folder, state: "ready" });
    expect(privateRefs()).toBe("");
    expect(moveRow(next)).toBeUndefined();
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

  test.each(["saving", "done"])(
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

describe("move snapshots and restart boundaries", () => {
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

  test("recovery after an interrupted clearing distinguishes the two saved states and leaves later changes", async () => {
    const scene = await open();
    const session = await inProject(scene);
    write(repo, "a.txt", "staged");
    git(env, repo, "add", "a.txt");
    write(repo, "a.txt", "unstaged");
    write(repo, "z", "untracked");
    scene.db.exec(
      "CREATE TRIGGER partial BEFORE UPDATE OF index_cleared ON worktree_moves BEGIN SELECT RAISE(ABORT,'partial'); END",
    );
    await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
      message: expect.stringContaining("pending"),
    });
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
  });

  test("recovery retries a failed rollback without ordinary recovery deleting its worktree", async () => {
    write(repo, "a.txt", "pending");
    const bin = join(root, "injected");
    writeGitWrapper(bin, env, 'case " $* " in *" worktree unlock "*) exit 1;; esac');
    const scene = await open({ environment: { ...env, PATH: pathWith(env, bin) } });
    const session = await inProject(scene);
    scene.db.exec(
      "CREATE TRIGGER fail_rollback BEFORE UPDATE OF phase ON worktree_moves WHEN NEW.phase='failed' BEGIN SELECT RAISE(ABORT,'rollback'); END",
    );
    await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
      code: "git_failed",
    });
    expect(privateRefs()).not.toBe("");
    scene.db.exec("DROP TRIGGER fail_rollback");
    const next = await restartMove(scene);
    expect(next.logs.join("\n")).not.toContain("a start left unfinished");
    expect(privateRefs()).toBe("");
    expect(branches()).toEqual(["main"]);
    expect(status()).toBe(" M a.txt\n");
    expect(worktreeList()).toEqual([repo]);
    expect(rows(await open({ db: scene.db }), "worktrees")).toEqual([]);
  });

  test("a deadline after the applied transaction protects the remaining paths", async () => {
    const clock = new TestClock();
    const scene = await open({ clock });
    const session = await inProject(scene);
    write(repo, "a.txt", "work");
    atPhase(scene, "applied", () => clock.jump(600001));
    const moved = await scene.call("sessions.moveToWorktree", { session });
    expect(moved.left).toEqual({ count: 1, paths: ["a.txt"] });
    expect(privateRefs()).toBe("");
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("work");
  });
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

test("a failure at worktree add releases the branch, recovery ref and claim", async () => {
  const bin = join(root, "fail-creation");
  writeGitWrapper(bin, env, 'case " $* " in *" worktree add "*) exit 1;; esac');
  const scene = await open({ environment: { ...env, PATH: pathWith(env, bin) } });
  const session = await inProject(scene);
  write(repo, "a.txt", "dirty");
  await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
    code: "git_failed",
  });
  expect(privateRefs()).toBe("");
  expect(branches()).toEqual(["main"]);
  expect(worktreeList()).toEqual([repo]);
  expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("dirty");
  await scene.turnDone(session);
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
});

describe("move verification", () => {
  test.each(["same length", "index only", "HEAD"])(
    "the last source check catches a change to %s",
    async (kind) => {
      const steps = steppedGit(["cat-file"]);
      const scene = await open({ environment: steps.environment });
      const session = await inProject(scene);
      write(repo, "a.txt", "draft");
      const moving = scene.call("sessions.moveToWorktree", { session });
      await waitForStep(steps, "cat-file");
      if (kind === "same length") write(repo, "a.txt", "later");
      if (kind === "index only") git(env, repo, "add", "a.txt");
      if (kind === "HEAD") git(env, repo, "commit", "--allow-empty", "-m", "next");
      steps.open("cat-file");
      await expect(moving).rejects.toMatchObject({ code: "changed" });
      expect(worktreeList()).toEqual([repo]);
      expect(privateRefs()).toBe("");
      expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe(
        kind === "same length" ? "later" : "draft",
      );
    },
  );

  test.each([true, false])(
    "a permission change at the destination keeps the original private file (tracked: %s)",
    async (tracked) => {
      const scene = await open();
      const session = await inProject(scene);
      write(repo, "private", "draft");
      if (tracked) {
        commitAll(env, repo);
        write(repo, "a.txt", "edit");
      }
      chmodSync(join(repo, "private"), 0o600);
      atPhase(scene, "applied", () => {
        const folder = worktreeList().find((path) => path !== repo)!;
        chmodSync(join(folder, "private"), 0o644);
      });
      await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
        message: expect.stringContaining("pending"),
      });
      expect(readFileSync(join(repo, "private"), "utf8")).toBe("draft");
      expect(privateRefs()).not.toBe("");
    },
  );

  test("a destination that changes before clearing leaves the source and the recovery copy", async () => {
    const scene = await open();
    const session = await inProject(scene);
    write(repo, "a.txt", "draft");
    atPhase(scene, "applied", () => {
      const folder = worktreeList().find((path) => path !== repo)!;
      git(env, folder, "commit", "--allow-empty", "-m", "next");
    });
    await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
      message: expect.stringContaining("pending"),
    });
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("draft");
    expect(privateRefs()).not.toBe("");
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

  test("a creation that uses up the move budget times out and leaves no worktree", async () => {
    const clock = new TestClock();
    const scene = await open({ clock });
    const session = await inProject(scene);
    write(repo, "a.txt", "draft");
    atPhase(scene, "saved", () => clock.jump(420000));
    await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
      code: "timed_out",
    });
    expect(worktreeList()).toEqual([repo]);
    expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("draft");
  });
});

test.each(["applied_files", "applied_index", "rolled_back"])(
  "recovery reconciles an interruption before recording %s",
  async (field) => {
    const scene = await open();
    const session = await inProject(scene);
    write(repo, "new.txt", "pending");
    if (field === "applied_index") git(env, repo, "add", "new.txt");
    if (field === "rolled_back")
      scene.db.exec(
        "CREATE TRIGGER stop_apply BEFORE UPDATE OF phase ON worktree_moves WHEN NEW.phase='applied' BEGIN SELECT RAISE(ABORT,'apply'); END",
      );
    scene.db.exec(
      `CREATE TRIGGER stop_progress BEFORE UPDATE OF ${field} ON worktree_moves WHEN NEW.${field}>OLD.${field} BEGIN SELECT RAISE(ABORT,'progress'); END`,
    );
    await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toThrow();
    scene.db.exec("DROP TRIGGER stop_progress");
    expect(moveRow(scene)?.phase).toBe("saved");
    let interrupted = scene;
    if (field !== "rolled_back") {
      const folder = worktreeList().find((path) => path !== repo)!;
      write(folder, "new.txt", "later");
      if (field === "applied_index") {
        git(env, folder, "add", "new.txt");
        write(folder, "new.txt", "pending");
      }
      interrupted = await restartMove(scene);
      expect(moveRow(interrupted)?.phase).toBe("saved");
      if (field === "applied_index") {
        expect(git(env, folder, "show", ":new.txt")).toBe("later");
        git(env, folder, "add", "new.txt");
      } else {
        expect(readFileSync(join(folder, "new.txt"), "utf8")).toBe("later");
        write(folder, "new.txt", "pending");
      }
    }
    const next = await restartMove(interrupted);
    expect(worktreeList()).toEqual([repo]);
    expect(privateRefs()).toBe("");
    expect(readFileSync(join(repo, "new.txt"), "utf8")).toBe("pending");
    await next.turnDone(session);
  },
);

import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vite-plus/test";
import {
  commitAll,
  git,
  gitExitCode,
  initRepository,
  write,
  writeGitWrapper,
} from "./git-test-support.ts";
import { testAdapter } from "./test-sessions.ts";
import { worktreeStartsBusyMessage } from "./session-worktrees.ts";
import { waitForStep } from "./worktree-test-support.ts";
import {
  branches,
  env,
  failure,
  head,
  inProject,
  moveRow,
  open,
  privateRefs,
  repo,
  root,
  rows,
  status,
  steppedGit,
  useWorktreeScene,
  worktreeList,
} from "./session-worktrees-test-support.ts";

vi.setConfig({ testTimeout: 120_000 });

useWorktreeScene();

describe("moving a session into a worktree", () => {
  test.each(["user", "project"] as const)(
    "a saved %s Copilot agent is listed and resumes in the worktree",
    async (source) => {
      const program = testAdapter("copilot");
      const scene = await open({ writer: { ...program.adapter, canResumeInAnotherFolder: true } });
      const { call, project } = scene;
      if (source === "user") write(join(root, "home"), ".copilot/agents/editor.md", "Edit");
      else {
        write(repo, ".github/agents/editor.md", "Edit");
        commitAll(env, repo);
      }
      const features = ["copilot-options"];
      const { agents } = await call("copilot.agents", { target: { project } }, features);
      const copilotAgent = agents[0]!.id;
      const {
        session: { id: session },
      } = await call("sessions.start", { project, agent: "copilot", copilotAgent }, features);
      await call("sessions.send", { session, text: "first" });
      await vi.waitFor(() => expect(program.last().turns).toEqual(["first"]));
      program.report({ type: "reference", reference: "original" });
      program.report({ type: "turn-ended", outcome: "done" });
      await vi.waitFor(async () => expect((await scene.data(session)).state).toBe("done"));
      write(repo, "a.txt", "edit");
      await call("sessions.moveToWorktree", { session, branch: "moved" });
      const { sessionFolder } = await scene.details(session);
      const moved = await call("copilot.agents", { target: { session } }, features);
      expect(moved.agents).toContainEqual(expect.objectContaining({ id: copilotAgent, source }));
      await call("sessions.send", { session, text: "again" });
      await vi.waitFor(() => expect(program.last().turns).toEqual(["again"]));
      expect(program.last().options).toMatchObject({
        folder: sessionFolder,
        copilotAgent: "editor",
        reference: "original",
      });
      program.report({ type: "turn-ended", outcome: "done" });
    },
  );

  test.each([false, true])(
    "a side chat follows the move only if it can resume (resumable: %s)",
    async (resumable) => {
      const program = testAdapter(resumable ? "opencode" : "pi");
      const scene = await open({
        grant: true,
        writer: {
          ...program.adapter,
          tools: "http",
          copies: true,
          onlyTools: true,
          canResumeInAnotherFolder: resumable,
        },
      });
      const { call, project } = scene;
      const {
        session: { id: session },
      } = await call("sessions.start", { project, agent: program.adapter.id });
      await call("sessions.send", { session, text: "start" });
      await vi.waitFor(() => expect(program.last().turns).toHaveLength(1));
      program.report({ type: "reference", reference: "main" });
      program.report({ type: "turn-ended", outcome: "done" });
      await vi.waitFor(async () => expect((await scene.data(session)).state).toBe("done"));
      const { chat } = await call("sideChats.open", { session });
      await call("sideChats.send", { chat: chat.id, text: "first" });
      await vi.waitFor(() => expect(program.last().options.sessionId).toBe(chat.id));
      const first = program.last();
      await vi.waitFor(() => expect(first.turns).toHaveLength(1));
      write(repo, "a.txt", "edit");
      if (resumable)
        await expect(call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
          code: "session_busy",
        });
      program.report({ type: "reference", reference: "aside" });
      program.report({ type: "turn-ended", outcome: "done" });
      if (!resumable) await call("sessions.switchAgent", { session, agent: "test" });
      const move = call("sessions.moveToWorktree", { session, branch: "new" });
      if (!resumable) {
        await expect(move).rejects.toThrow(/cannot resume/);
        expect(readFileSync(join(repo, "a.txt"), "utf8")).toBe("edit");
        return;
      }
      await move;
      expect(first.closes).toBe(1);
      await call("sideChats.send", { chat: chat.id, text: "second" });
      const { sessionFolder } = await scene.details(session);
      await vi.waitFor(() =>
        expect(program.last().options).toMatchObject({ folder: sessionFolder, reference: "aside" }),
      );
      program.report({ type: "turn-ended", outcome: "done" });
    },
  );

  test.each([
    ["feature", "feature/test"],
    ["feature/test", "feature"],
  ])("a branch conflict with %s allows another move after restart", async (existing, branch) => {
    const scene = await open();
    git(env, repo, "branch", existing);
    const session = await inProject(scene);
    write(repo, "a.txt", "edit");
    await expect(scene.call("sessions.moveToWorktree", { session, branch })).rejects.toMatchObject({
      code: "branch_exists",
    });
    expect(moveRow(scene)).toBeUndefined();
    const next = await open({ db: scene.db });
    await next.call("sessions.moveToWorktree", { session, branch: "retry" });
    expect(readFileSync(join((await next.details(session)).folder, "a.txt"), "utf8")).toBe("edit");
  });

  test("checks a configured branch prefix before saving", async () => {
    const scene = await open();
    await scene.call("settings.update", { branchPrefix: "feature/" });
    git(env, repo, "branch", "feature");
    const session = await inProject(scene);
    write(repo, "a.txt", "edit");
    await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
      code: "branch_exists",
    });
    expect(moveRow(scene)).toBeUndefined();
  });

  test("moves edits in a reftable repository", async ({ skip }) => {
    if (gitExitCode(env, repo, "refs", "migrate", "--ref-format=reftable") !== 0) skip();
    const scene = await open();
    const session = await inProject(scene);
    write(repo, "a.txt", "edit");
    await scene.call("sessions.moveToWorktree", { session, branch: "run" });
    expect(readFileSync(join((await scene.details(session)).folder, "a.txt"), "utf8")).toBe("edit");
    expect(status()).toBe("");
    expect(privateRefs()).toBe("");
    expect(moveRow(scene)).toBeUndefined();
  });

  test("swaps nested directories and files in both folders", async () => {
    const scene = await open();
    const session = await inProject(scene);
    write(repo, "a/b/file", "old");
    write(repo, "other", "base");
    commitAll(env, repo);
    rmSync(join(repo, "a"), { recursive: true });
    rmSync(join(repo, "other"));
    write(repo, "a", "new");
    write(repo, "other/b/file", "nested");
    const before = status();
    await scene.call("sessions.moveToWorktree", { session, branch: "run" });
    const { folder } = await scene.details(session);
    expect(status(folder)).toBe(before);
    expect(readFileSync(join(folder, "a"), "utf8")).toBe("new");
    expect(readFileSync(join(folder, "other/b/file"), "utf8")).toBe("nested");
    expect(status()).toBe("");
  });

  test("an unchanged tracked file keeps its private permissions in both folders", async () => {
    const scene = await open();
    const session = await inProject(scene);
    write(repo, "private", "data");
    commitAll(env, repo);
    const original = join(repo, "private");
    chmodSync(original, 0o600);
    const inode = statSync(original).ino;
    write(repo, "a.txt", "edit");
    await scene.call("sessions.moveToWorktree", { session, branch: "run" });
    const { folder } = await scene.details(session);
    expect(statSync(join(folder, "private")).mode & 0o777).toBe(0o600);
    expect(statSync(original).mode & 0o777).toBe(0o600);
    expect(statSync(original).ino).toBe(inode);
    expect(status()).toBe("");
  });

  test("clearing keeps private source permissions and leaves unchanged contents in place", async () => {
    const scene = await open();
    const session = await inProject(scene);
    const paths = ["same", "different"];
    for (const path of paths) write(repo, path, "base");
    commitAll(env, repo);
    for (const path of paths) {
      write(repo, path, "prepared");
      chmodSync(join(repo, path), 0o600);
    }
    git(env, repo, "add", ...paths);
    write(repo, "same", "base");
    const original = statSync(join(repo, "same")).ino;
    await scene.call("sessions.moveToWorktree", { session, branch: "run" });
    const { folder } = await scene.details(session);
    for (const path of paths) {
      expect(statSync(join(folder, path)).mode & 0o777).toBe(0o600);
      expect(readFileSync(join(repo, path), "utf8")).toBe("base");
      expect(statSync(join(repo, path)).mode & 0o777).toBe(0o600);
    }
    expect(statSync(join(repo, "same")).ino).toBe(original);
    expect(status()).toBe("");
  });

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
    write(repo, "private", "data");
    write(repo, "script", "data");
    chmodSync(join(repo, "private"), 0o600);
    chmodSync(join(repo, "script"), 0o700);
    const before = status();
    const result = await scene.call("sessions.moveToWorktree", { session, branch: "run" });
    expect(result).toMatchObject({
      session: { id: session, data: { worktree: { branch: "run", state: "ready" } } },
      moved: { paths: 10, untrackedBytes: 23 },
      copied: { files: 1 },
      left: { count: 0 },
      submodules: { count: 0 },
    });
    const { folder } = await scene.details(session);
    expect(status(folder)).toEqual(before);
    expect(["private", "script"].map((path) => statSync(join(folder, path)).mode & 0o777)).toEqual([
      0o600, 0o700,
    ]);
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
    expect(branch).toBe("whaleshark/a-different-task");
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

  test("refuses each operation Git marks as in progress", async () => {
    const scene = await open();
    const session = await inProject(scene);
    write(repo, "a.txt", "dirty");
    for (const file of [
      "rebase-merge",
      "MERGE_HEAD",
      "CHERRY_PICK_HEAD",
      "REVERT_HEAD",
      "BISECT_LOG",
    ]) {
      write(repo, ".git/" + file, "");
      await expect(scene.call("sessions.moveToWorktree", { session })).rejects.toMatchObject({
        code: "operation_in_progress",
      });
      rmSync(join(repo, ".git", file), { recursive: true });
      expect(privateRefs()).toBe("");
      expect(branches()).toEqual(["main"]);
    }
  });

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

  test("a failed move from detached HEAD releases the session and keeps the only branch", async () => {
    git(env, repo, "checkout", "--detach");
    write(repo, "only");
    commitAll(env, repo);
    const tip = head(repo);
    const scene = await open();
    write(repo, "new/a", "new");
    const session = await inProject(scene, await scene.add(join(repo, "new")));
    await expect(
      scene.call("sessions.moveToWorktree", { session, branch: "topic" }),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(head(repo, "topic")).toBe(tip);
    expect(worktreeList()).toEqual([repo]);
    expect(moveRow(scene)).toBeUndefined();
    expect(privateRefs()).toBe("");
    await scene.call("sessions.send", { session, text: "continue" });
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
      await expect(scene.call("sideChats.open", { session: id })).rejects.toMatchObject({
        code: "session_busy",
      });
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
    await scene.start();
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
});

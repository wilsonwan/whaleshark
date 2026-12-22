import { join } from "node:path";
import { rmSync } from "node:fs";
import { errorCode } from "@whaleshark/protocol";
import { test, expect, vi } from "vite-plus/test";
import { CleanupChecks, type Candidate } from "./cleanup-check.ts";
import { CleanupWindow } from "./cleanup-window.ts";
import type { GitOutput, RunGit } from "./git-run.ts";
import { commitAll, git, write } from "./git-test-support.ts";
import { LinkStore } from "./link-store.ts";
import { MethodError } from "./method-error.ts";
import type { Call } from "./methods.ts";
import { closed, none, open, prepare, pull, pulls } from "./pull-request-test-support.ts";
import { SessionStore } from "./session-store.ts";
import { memoryDatabase, setupHandlers } from "./test-connection.ts";
import { dataDir, folder, home, root, useSessionServers } from "./test-session-server.ts";
import { testAdapter, TestClock } from "./test-sessions.ts";
import { markFile } from "./worktree-presence.ts";

useSessionServers();
vi.setConfig({ testTimeout: 60_000 });
const tip = "a".repeat(40);
const base = "b".repeat(40);

async function forgeScene() {
  const { gh, env, answers, run } = prepare();
  const clock = gh.clock;
  const db = memoryDatabase();
  const handlers = setupHandlers({
    dataDir,
    home,
    db,
    adapters: [testAdapter().adapter],
    sessionClock: clock,
    environment: async () => env,
  });
  const call = {} as Call;
  const project = (await handlers["projects.add"]({ path: folder }, call)).project.id;
  const make = async (branch: string) => {
    const { session } = await handlers["sessions.start"](
      { project, agent: "test", worktree: { branch, base: { kind: "current" } } },
      call,
    );
    const details = await handlers["sessions.worktree"]({ session: session.id }, call);
    write(details.folder, branch);
    commitAll(env, details.folder);
    const sha = git(env, details.folder, "rev-parse", "HEAD").trim();
    return { session: session.id, path: details.folder, sha };
  };
  const squash = await make("squash");
  const direct = await make("direct");
  run("update-ref", "refs/remotes/origin/main", direct.sha);
  run("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  const found = {
    ...pull,
    state: "closed",
    merged_at: "today",
    head: { ...pull.head, ref: "squash", sha: squash.sha },
  };
  gh.answer(none, {
    ...answers,
    [open("squash")]: { json: [] },
    [closed("squash")]: { json: [found] },
    [pulls + "/42"]: { json: found },
    [open("direct")]: { json: [] },
    [closed("direct")]: { json: [] },
  });
  clock.jump(7_200_000);
  const plan = () => handlers["worktrees.cleanupPlan"]({}, call);
  return { plan, gh, clock, db, env, squash, direct, handlers, call };
}

test("a stored squash merge and a local fast-forward survive a forge outage, with no refresh on removal", async () => {
  const { plan, gh, clock, handlers, call, squash, direct } = await forgeScene();
  const first = await plan();
  expect(first.forge).toBe("ok");
  expect(first.proposed).toMatchObject([
    {
      session: squash.session,
      why: "merged",
      evidence: { kind: "pullRequest", number: 42 },
      branchKept: true,
      unpushed: { count: 1 },
    },
    { session: direct.session, why: "merged", evidence: { kind: "git" }, branchKept: false },
  ]);
  const before = gh.api().length;
  await plan();
  expect(gh.api()).toHaveLength(before);
  clock.advance(15_001);
  gh.answer({ code: 1, stderr: "forge offline" });
  const offline = await plan();
  expect(offline.forge).toBe("unreachable");
  expect(offline.forgeMessage).toBeTruthy();
  expect(offline.proposed).toEqual(first.proposed);
  const after = gh.api().length;
  expect(after).toBeGreaterThan(before);
  const { results } = await handlers["worktrees.cleanUp"](
    { plan: offline.plan, remove: [squash.session], deleteBranches: [] },
    call,
  );
  expect(results).toMatchObject([{ outcome: "removed", branchDeleted: false }]);
  expect(gh.api()).toHaveLength(after);
});

test("only a merged link on the recorded branch and current tip counts, even without the checkout", async () => {
  const { plan, gh, db, squash, env } = await forgeScene();
  await plan();
  const store = new SessionStore(db);
  const stored = store.links.main(squash.session)!;
  const proposed = async () =>
    (await plan()).proposed.some((item) => item.session === squash.session);
  const before = gh.api().length;
  rmSync(squash.path, { recursive: true });
  expect(await proposed()).toBe(true);
  expect(gh.api()).toHaveLength(before);
  for (const fields of [{ state: "open" as const }, { head: "other" }, { headCommit: base }]) {
    store.links.savePull(
      squash.session,
      { ...stored, pullRequest: { ...stored.pullRequest, ...fields } },
      "named",
    );
    expect(await proposed()).toBe(false);
  }
  const { pullRequest } = stored;
  for (const other of [
    { ...stored, pullRequest: { ...pullRequest, number: 43, head: "other" } },
    { ...stored, pullRequest: { ...pullRequest, number: 44 }, details: { fromFork: true } },
  ]) {
    store.links.savePull(squash.session, other, "named");
    expect(await proposed()).toBe(false);
  }
  const headCommit = git(env, folder, "rev-parse", "HEAD").trim();
  git(env, folder, "update-ref", "refs/heads/squash", headCommit);
  store.links.savePull(
    squash.session,
    { ...stored, pullRequest: { ...stored.pullRequest, headCommit } },
    "named",
  );
  expect(await proposed()).toBe(false);
});

function checksScene() {
  const clock = new TestClock();
  const window = new CleanupWindow(clock, 60_000, new AbortController().signal);
  const repository = join(root, ".git");
  const record: Candidate = {
    project: "p",
    session: "s",
    id: "w",
    folder,
    repository,
    branch: "topic",
    base: { kind: "current" },
    baseCommit: base,
    created: 0,
    lastUsed: 0,
    lastTurnEnd: null,
    removed: null,
    sessionFolder: folder,
    state: "ready",
  };
  const result = (stdout = "", code = 0): GitOutput => ({
    stdout: Buffer.from(stdout),
    code,
    stderr: "",
    cut: false,
  });
  const runGit = vi.fn<RunGit>();
  const checks = new CleanupChecks({
    clock,
    runGit,
    targets: { folder: async () => root, repository: async () => ({ root, gitDir: repository }) },
    sessions: { links: new LinkStore(memoryDatabase()) },
  });
  return { checks, window, record, result, runGit };
}

test("only exit one against the base and zero against a bounded target prove ancestry", async () => {
  for (const [own, target, expected] of [
    [0, 0, false],
    [128, 0, false],
    [1, 128, false],
    [1, 1, false],
    [1, 0, true],
  ] as const) {
    const { checks, window, record, result, runGit } = checksScene();
    runGit.mockImplementation(async ({ args, timeLimitMs, maxStdout, localOnly }) => {
      expect(localOnly).toBe(true);
      expect(maxStdout).toBe(1_048_576);
      expect(timeLimitMs).toBe(10_000);
      if (args[0] === "show-ref")
        return result((args.at(-1) === "refs/heads/topic" ? tip : "c".repeat(40)) + "\n");
      if (args[0] === "merge-base") return result("", args.at(-1) === base ? own : target);
      if (args[0] === "remote") return result("origin\n");
      if (args[0] === "symbolic-ref") return result("refs/remotes/origin/main\n");
      return result("", 1);
    });
    expect(Boolean(await checks.merged(record, window))).toBe(expected);
    expect(runGit.mock.calls.filter(([cmd]) => cmd.args[0] === "merge-base")).toHaveLength(
      own === 1 ? 2 : 1,
    );
  }
});

test("a cut, partial, warning or timed-out ignored listing cannot pass the check", async () => {
  const { checks, record, window, runGit, result } = checksScene();
  const dir = join(record.repository, "worktrees", "w");
  write(folder, ".git", "gitdir: " + dir);
  write(dir, markFile, "w");
  write(dir, "gitdir", join(folder, ".git"));
  const paths = { count: 0, paths: [] };
  const check = {
    present: true,
    head: tip,
    branch: { tip, name: "topic", delete: true },
    locked: null,
    submodules: false,
    operation: null,
    changed: paths,
    untracked: paths,
    ignoredChanged: paths,
    unpushed: { count: 0, more: false, commits: [] },
    fingerprint: "f".repeat(64),
  };
  for (const output of [
    { ...result(), cut: true },
    result("partial"),
    { ...result(), stderr: "warning" },
    result("ignored/repo/\0"),
    null,
  ]) {
    runGit.mockResolvedValueOnce(result("", 1));
    runGit.mockResolvedValueOnce(result("refs/heads/topic\n"));
    if (output) runGit.mockResolvedValueOnce(output);
    else runGit.mockRejectedValueOnce(new MethodError(errorCode.timedOut, "too late"));
    const inspected = checks.inspect(record, check, window);
    if (!output)
      await expect(inspected).rejects.toMatchObject({
        code: "timed_out",
        message: "Too many ignored files to look for nested repositories",
      });
    else if (output.cut)
      expect(await inspected).toEqual({
        reason: "check_failed",
        message: "Too many ignored files to look for nested repositories",
      });
    else
      expect((await inspected)?.reason).toBe(
        output.stdout.at(-1) === 0 ? "nested_repository" : "check_failed",
      );
    expect(runGit.mock.calls.at(-1)?.[0]).toMatchObject({
      cwd: folder,
      args: ["ls-files", "--others", "--ignored", "--exclude-standard", "-z"],
      maxStdout: 32 * 1024 * 1024,
      timeLimitMs: 60_000,
    });
  }
});

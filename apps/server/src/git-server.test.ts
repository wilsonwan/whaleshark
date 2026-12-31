import { execFileSync } from "node:child_process";
import { callFailure } from "./test-support.ts";
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errorCode } from "@whaleshark/protocol";
import { beforeAll, describe, expect, test, vi } from "vite-plus/test";
import { writeBusyMessage } from "./git-write.ts";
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
import {
  addProject,
  connect,
  folder,
  refusal,
  root,
  start,
  startSession,
  useSessionServers,
} from "./test-session-server.ts";
import { withTimeout, type ProtocolClient } from "./test-support.ts";

vi.setConfig({ testTimeout: 120_000 });

useSessionServers("all");

let env: GitEnvironment;
let client: ProtocolClient;
let project: string;
let holding: string;
let running: string;
let counts: string;
let gate: string;

beforeAll(async () => {
  env = testGitEnvironment(root);
  initRepository(env, folder);
  write(folder, "tracked.txt", "one\ntwo\nthree\n");
  write(folder, "staged.txt", "old\n");
  commitAll(env, folder, "first");
  write(folder, "tracked.txt", "one\n2\nthree\n");
  write(folder, "staged.txt", "new\n");
  git(env, folder, "add", "staged.txt");
  write(folder, "untracked.txt", "fresh\n");

  holding = join(root, "holding");
  running = join(root, "running");
  counts = join(root, "counts");
  gate = join(root, "gate");
  const bin = join(root, "bin");
  writeGitWrapper(
    bin,
    env,
    `case "$*" in *--version*) exec "$real" "$@";; esac
if [ -e '${holding}' ]; then
mkdir -p '${running}'
: > '${running}'/$$
ls '${running}' | wc -l >> '${counts}'
while [ ! -e '${gate}' ] && kill -0 $PPID 2>/dev/null; do sleep 0.01; done
fi`,
    `"$real" "$@"
code=$?
rm -f '${running}'/$$
exit $code`,
  );
  await start("sessions", { GIT_CONFIG_NOSYSTEM: "1", PATH: pathWith(env, bin) });
  client = await connect();
  project = await addProject(client);
});

async function projectAt(path: string): Promise<string> {
  const { id } = (await client.client.call("projects.add", { path })).project;
  await client.client.call("projects.setTrust", { project: id, trust: "trusted" });
  return id;
}

const status = (target: { project: string } | { session: string }, by = client) =>
  by.client.call("git.status", { target } as never);

const diff = (
  target: { project: string } | { session: string },
  path: string,
  side: "staged" | "unstaged",
) => client.client.call("git.diff", { target, path, side } as never);

const call = <M extends "git.stage" | "git.commit" | "git.fetch" | "git.pull" | "git.push">(
  method: M,
  params: Record<string, unknown>,
  by = client,
) => by.client.call(method, params as never);

describe("switching branches", () => {
  function setup() {
    const dir = join(root, "branches-" + crypto.randomUUID());
    initRepository(env, dir);
    const run = (...args: string[]) => git(env, dir, ...args);
    write(dir, "tracked", "first");
    commitAll(env, dir, "first");
    run("branch", "zebra");
    run("branch", "alpha");
    run("switch", "zebra");
    run("switch", "main");
    return { dir, run };
  }

  test("refuses a new branch while a merge is in progress", async () => {
    const { dir, run } = setup();
    const target = { project: await projectAt(dir) };
    writeFileSync(join(dir, ".git", "MERGE_HEAD"), run("rev-parse", "HEAD"));
    expect(
      await refusal(client.client.call("git.createBranch", { target, name: "fresh" })),
    ).toMatchObject({ code: errorCode.operationInProgress });
    expect(run("branch", "--list", "fresh")).toBe("");
  });

  test("creates the exact name at HEAD with staged, unstaged and untracked work intact", async () => {
    const { dir, run } = setup();
    write(dir, "tracked", "second");
    commitAll(env, dir, "second");
    const head = run("rev-parse", "HEAD");
    write(dir, "tracked", "staged");
    run("add", "tracked");
    write(dir, "tracked", "unstaged");
    write(dir, "new", "untracked");
    const target = { project: await projectAt(dir) };
    const create = (name: string) => client.client.call("git.createBranch", { target, name });
    for (const name of ["bad..name", "--force", "@{-1}"])
      expect(await refusal(create(name))).toMatchObject({ code: errorCode.invalidBranch });
    await client.client.call("git.branches", { target });
    run("branch", "taken", "zebra");
    expect(await refusal(create("taken"))).toMatchObject({ code: errorCode.gitFailed });
    expect(run("branch", "--show-current").trim()).toBe("main");
    expect(run("rev-parse", "taken")).toBe(run("rev-parse", "zebra"));
    expect((await create("topic/One")).status?.repository).toMatchObject({
      branch: "topic/One",
      upstream: null,
    });
    expect(run("rev-parse", "HEAD")).toBe(head);
    expect(run("show", ":tracked").trim()).toBe("staged");
    expect(readFileSync(join(dir, "tracked"), "utf8")).toBe("unstaged");
    expect(readFileSync(join(dir, "new"), "utf8")).toBe("untracked");
  });

  test("lists by last checkout, flags other worktrees and tracks remote-only branches", async () => {
    const { dir, run } = setup();
    run("remote", "add", "origin", dir);
    run("update-ref", "refs/remotes/origin/zebra", "HEAD");
    run("update-ref", "refs/remotes/origin/topic/one", "HEAD");
    run("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/zebra");
    run("worktree", "add", join(root, "occupied"), "alpha");
    const target = { session: await startSession(client, "fake", await projectAt(dir)) };
    const { branches } = await client.client.call("git.branches", { target });
    expect(branches).toEqual([
      { name: "main", remote: null, inUse: false },
      { name: "zebra", remote: null, inUse: false },
      { name: "alpha", remote: null, inUse: true },
      { name: "topic/one", remote: "origin", inUse: false },
    ]);
    const review = await client.client.call("git.branches", { target, forComparison: true });
    expect(review.branches).toEqual(
      expect.arrayContaining([...branches, { name: "zebra", remote: "origin", inUse: false }]),
    );
    const change = (name: string, remote: string | null = null) =>
      client.client.call("git.switchBranch", { target, name, remote });
    expect(await refusal(change("alpha"))).toMatchObject({
      code: errorCode.gitBusy,
      message:
        "Another worktree is using this branch. Open that worktree or choose a different branch.",
    });
    expect(await refusal(change("--discard-changes"))).toMatchObject({
      code: errorCode.invalidBranch,
    });
    write(dir, "keep", "mine");
    run("add", "keep");
    expect((await change("zebra")).status?.repository).toMatchObject({
      branch: "zebra",
      counts: { staged: 1 },
    });
    expect((await change("topic/one", "origin")).status?.repository).toMatchObject({
      branch: "topic/one",
      upstream: { name: "origin/topic/one" },
    });
    expect(await refusal(change("topic/one", "origin"))).toMatchObject({
      code: errorCode.invalidBranch,
    });
  });

  test.each(["tracked", "untracked", "ignored"])(
    "keeps %s edits and reports the path",
    async (path) => {
      const { dir, run } = setup();
      write(dir, path, "other");
      commitAll(env, dir, "other");
      run("switch", "zebra");
      if (path === "ignored") write(dir, ".gitignore", "ignored\n");
      write(dir, path, "mine");
      const target = { project: await projectAt(dir) };
      const failure = await refusal(
        client.client.call("git.switchBranch", { target, name: "main", remote: null }),
      );
      expect(failure.message).toContain("\n" + path);
      expect(readFileSync(join(dir, path), "utf8")).toBe("mine");
      expect(run("branch", "--show-current").trim()).toBe("zebra");
    },
  );

  test("a blocked remote switch leaves no local branch and keeps the index", async () => {
    const { dir, run } = setup();
    write(dir, "tracked", "other");
    write(dir, "café.txt", "other");
    commitAll(env, dir, "other");
    run("remote", "add", "origin", dir);
    run("update-ref", "refs/remotes/origin/fix", "HEAD");
    run("switch", "zebra");
    write(dir, "tracked", "staged");
    run("add", "tracked");
    write(dir, "café.txt", "mine");
    const target = { project: await projectAt(dir) };
    const failure = await refusal(
      client.client.call("git.switchBranch", { target, name: "fix", remote: "origin" }),
    );
    expect(failure.message).toContain("tracked");
    expect(failure.message).toContain("café.txt");
    expect(run("branch", "--list", "fix")).toBe("");
    expect(run("show", ":tracked")).toBe("staged");
    expect(run("stash", "list")).toBe("");
  });

  test("a switch cannot remove the session's folder inside a repository", async () => {
    const { dir, run } = setup();
    write(dir, "app/src/file", "first");
    commitAll(env, dir, "add the session folder");
    run("branch", "keeps-folder");
    run("remote", "add", "origin", dir);
    run("update-ref", "refs/remotes/origin/missing-folder", "zebra");
    const projectId = await projectAt(join(dir, "app/src"));
    const target = { session: await startSession(client, "fake", projectId) };
    const change = (name: string) =>
      client.client.call("git.switchBranch", { target, name, remote: null });
    expect((await refusal(change("zebra"))).message).toContain("working folder");
    const remote = client.client.call("git.switchBranch", {
      target,
      name: "missing-folder",
      remote: "origin",
    });
    expect((await refusal(remote)).message).toContain("working folder");
    expect(run("branch", "--list", "missing-folder")).toBe("");
    expect((await status(target)).repository?.branch).toBe("main");
    expect((await change("keeps-folder")).status?.repository?.branch).toBe("keeps-folder");
  });

  test("switches back while an idle session's subfolder is missing", async () => {
    const { dir } = setup();
    write(dir, "nested/file", "first");
    commitAll(env, dir, "add nested");
    const target = { session: await startSession(client, "fake", await projectAt(dir)) };
    const nested = {
      session: await startSession(client, "fake", await projectAt(join(dir, "nested"))),
    };
    const change = (name: string) =>
      client.client.call("git.switchBranch", { target, name, remote: null });
    await change("zebra");
    expect(existsSync(join(dir, "nested"))).toBe(false);
    await change("main");
    expect((await status(nested)).repository?.branch).toBe("main");
  });

  test("names the untracked file blocking a new directory", async () => {
    const { dir, run } = setup();
    write(dir, "config/settings.json", "{}");
    commitAll(env, dir, "add settings");
    run("switch", "zebra");
    write(dir, "config", "mine");
    const target = { project: await projectAt(dir) };
    const failure = await refusal(
      client.client.call("git.switchBranch", { target, name: "main", remote: null }),
    );
    expect(failure.message.split("\n").slice(1)).toEqual(["config"]);
    expect(readFileSync(join(dir, "config"), "utf8")).toBe("mine");
  });

  test("names the blocking edit even when the branch diff lists over a MiB of names", async () => {
    const { dir, run } = setup();
    const blob = run("rev-parse", "HEAD:tracked").trim();
    const input = Array.from(
      { length: 5000 },
      (_, i) => "100644 blob " + blob + "\t" + i + "-" + "a".repeat(215) + "\n",
    ).join("");
    const tree = execFileSync("git", ["mktree"], { cwd: dir, env, input, encoding: "utf8" }).trim();
    run("branch", "large", run("commit-tree", tree, "-m", "large").trim());
    write(dir, "tracked", "mine");
    const target = { project: await projectAt(dir) };
    const failure = await refusal(
      client.client.call("git.switchBranch", { target, name: "large", remote: null }),
    );
    expect(failure.message.split("\n").slice(1)).toEqual(["tracked"]);
  });

  test("a long refusal lists every path in full", async () => {
    const { dir, run } = setup();
    const paths = Array.from({ length: 100 }, (_, i) => "file-" + i + "-" + "a".repeat(175));
    paths.push("nested/".repeat(75) + "last file ");
    for (const path of paths) write(dir, path, "other");
    write(dir, "incoming-only", "other");
    commitAll(env, dir, "other");
    run("switch", "zebra");
    for (const path of paths) write(dir, path, "mine");
    write(dir, "tracked", "unrelated local edit");
    write(dir, "unrelated", "untracked");
    const target = { project: await projectAt(dir) };
    const failure = await refusal(
      client.client.call("git.switchBranch", { target, name: "main", remote: null }),
    );
    expect(failure.message.split("\n").slice(1).sort()).toEqual(paths.sort());
    expect(run("branch", "--show-current").trim()).toBe("zebra");
  });

  test("an agent in another session protects the same folder", async () => {
    const { dir } = setup();
    const projectId = await projectAt(dir);
    const session = await startSession(client, "fake", projectId);
    const target = { session: await startSession(client, "fake", projectId) };
    await client.client.call("sessions.send", { session, text: "slow" });
    try {
      expect(
        await refusal(
          client.client.call("git.switchBranch", { target, name: "zebra", remote: null }),
        ),
      ).toMatchObject({ code: errorCode.sessionBusy });
      expect(
        await refusal(client.client.call("git.createBranch", { target, name: "fresh" })),
      ).toMatchObject({ code: errorCode.sessionBusy });
    } finally {
      await client.client.call("sessions.stop", { session });
    }
  });
});

test("start Git in the session folder without a commit, then list its files and allow worktrees after a commit", async () => {
  const path = join(root, "start-here");
  write(path, "note.txt", "hello");
  write(path, "more/another.txt", "world");
  const id = await projectAt(path);
  const target = { session: await startSession(client, "fake", id) };
  await client.client.call("git.init", { target });
  const repo = (await status(target)).repository;
  const created = await client.client.call("projects.create", {
    parent: root,
    name: "new-sibling",
  });
  expect(repo?.branch).toBe((await status({ project: created.project.id })).repository?.branch);
  expect(repo?.head).toBeNull();
  expect(repo?.entries.map(({ kind, path }) => [kind, path])).toEqual([
    ["untracked", "more/another.txt"],
    ["untracked", "note.txt"],
  ]);
  const bases = () => client.client.call("worktrees.bases", { project: id });
  expect((await bases()).current.commit).toBeNull();
  commitAll(env, path, "First");
  expect((await bases()).current.commit).toBeTruthy();
  const nested = await projectAt(join(path, "more"));
  expect((await client.client.call("worktrees.bases", { project: nested })).insideRepository).toBe(
    true,
  );
  for (const existing of [id, nested]) {
    expect(
      (await refusal(client.client.call("git.init", { target: { project: existing } }))).code,
    ).toBe(errorCode.gitFailed);
  }
  expect(existsSync(join(path, "more", ".git"))).toBe(false);
});

describe("git.status and git.diff on the server", () => {
  test("read a project's folder and a session's, with the same result", async () => {
    const session = await startSession(client, "fake", project);

    const byProject = await status({ project });
    const bySession = await status({ session });
    expect(bySession).toEqual(byProject);
    expect(byProject.folder).toBe(folder);
    expect(byProject.repository).toMatchObject({
      root: folder,
      branch: "main",
      upstream: null,
      operation: null,
      counts: { conflicted: 0, staged: 1, unstaged: 1, untracked: 1 },
      complete: true,
      truncated: false,
      unlisted: 0,
    });
    expect(byProject.repository?.entries).toEqual([
      { kind: "changed", path: "staged.txt", staged: "modified", unstaged: null, submodule: false },
      {
        kind: "changed",
        path: "tracked.txt",
        staged: null,
        unstaged: "modified",
        submodule: false,
      },
      { kind: "untracked", path: "untracked.txt", submodule: false },
    ]);

    for (const target of [{ project }, { session }]) {
      expect(await diff(target, "tracked.txt", "unstaged")).toEqual({
        diff: {
          change: "modified",
          path: "tracked.txt",
          binary: false,
          hunks: [
            {
              oldStart: 1,
              newStart: 1,
              lines: [
                { kind: "context", text: "one" },
                { kind: "removed", text: "two" },
                { kind: "added", text: "2" },
                { kind: "context", text: "three" },
              ],
            },
          ],
          linesOmitted: 0,
        },
        shown: true,
        added: 1,
        removed: 1,
      });
      expect(await diff(target, "staged.txt", "staged")).toMatchObject({
        diff: { change: "modified", path: "staged.txt" },
        shown: true,
        added: 1,
        removed: 1,
      });
      expect(await diff(target, "untracked.txt", "unstaged")).toMatchObject({
        diff: { change: "added", path: "untracked.txt" },
        shown: true,
        added: 1,
        removed: 0,
      });
    }
  });

  test("an unknown target is not found, and params that break the rules are invalid_params with no path", async () => {
    for (const target of [{ project: "no-such-project" }, { session: "no-such-session" }]) {
      for (const refused of [
        await refusal(status(target)),
        await refusal(client.client.call("git.init", { target })),
        await refusal(diff(target, "a.txt", "staged")),
      ]) {
        expect(refused.code).toBe(errorCode.notFound);
        expect(refused.message).not.toContain("no-such");
      }
    }
    for (const path of ["../outside-secret", "/etc/passwd", "a//b", ".git/config", "a/"]) {
      const refused = await refusal(diff({ project }, path, "staged"));
      expect(refused.code, path).toBe(errorCode.invalidParams);
      expect(refused.message, path).not.toContain("outside-secret");
      expect(refused.message, path).not.toContain("passwd");
    }
    for (const params of [
      { target: {} },
      { target: { project, session: project } },
      { target: { project: 7 } },
      {},
    ]) {
      expect((await refusal(client.client.call("git.status", params as never))).code).toBe(
        errorCode.invalidParams,
      );
    }
    const unstagedOld = { target: { project }, path: "a", oldPath: "b", side: "unstaged" };
    expect((await refusal(client.client.call("git.diff", unstagedOld as never))).code).toBe(
      errorCode.invalidParams,
    );
    expect(await refusal(call("git.commit", { target: { project }, message: "  \n " }))).toEqual({
      code: errorCode.invalidParams,
      message: "Invalid params for git.commit at params.message: Write a commit message first.",
    });
  });

  test("status calls past 8 at once wait for a Git process, and leave another connection's ping quick", async () => {
    const bystander = await connect();
    const recordedCounts = () =>
      readFileSync(counts, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map(Number);
    writeFileSync(holding, "");
    const calls = Array.from({ length: 9 }, () => status({ project }));
    try {
      await vi.waitFor(
        () => {
          expect(readdirSync(running)).toHaveLength(8);
          expect(recordedCounts()).toHaveLength(8);
        },
        { timeout: 20_000 },
      );
      expect(await bystander.client.call("ping", {})).toEqual({});
      expect(readdirSync(running)).toHaveLength(8);
      expect(recordedCounts()).toHaveLength(8);
    } finally {
      writeFileSync(gate, "");
    }
    const results = await withTimeout(Promise.all(calls), 60_000, "the 9 status calls");
    for (const result of results) expect(result.repository?.counts.untracked).toBe(1);
    expect(Math.max(...recordedCounts())).toBe(8);
    rmSync(holding);
    rmSync(gate);
  });
});

describe("Git writes on the server", () => {
  test("a session stages, commits and pushes, then fetches and pulls a commit pushed from a clone", async () => {
    const work = join(root, "writes");
    const remote = join(root, "remote.git");
    git(env, root, "init", "-q", "--bare", remote);
    initRepository(env, work);
    git(env, work, "remote", "add", "origin", remote);
    write(work, "a.txt", "one\n");
    const target = { session: await startSession(client, "fake", await projectAt(work)) };

    const staged = await call("git.stage", { target, paths: ["a.txt"] });
    expect(staged.status?.repository?.counts).toEqual({
      conflicted: 0,
      staged: 1,
      unstaged: 0,
      untracked: 0,
    });
    const committed = await call("git.commit", { target, message: "First" });
    expect(committed.commit).toBe(git(env, work, "rev-parse", "HEAD").trim());
    expect(committed.status?.repository).toMatchObject({
      head: committed.commit,
      upstream: null,
      counts: { conflicted: 0, staged: 0, unstaged: 0, untracked: 0 },
    });
    const pushed = await call("git.push", { target });
    expect(pushed).toMatchObject({ remote: "origin", branch: "main" });
    expect(pushed.status?.repository?.upstream).toEqual({
      name: "origin/main",
      gone: false,
      ahead: 0,
      behind: 0,
    });

    const clone = join(root, "clone");
    git(env, root, "clone", "-q", remote, clone);
    write(clone, "b.txt", "two\n");
    commitAll(env, clone, "Second");
    git(env, clone, "push", "-q", "origin", "main");
    const second = git(env, clone, "rev-parse", "HEAD").trim();

    const fetched = await call("git.fetch", { target });
    expect(fetched.status?.repository).toMatchObject({
      head: committed.commit,
      upstream: { name: "origin/main", gone: false, ahead: 0, behind: 1 },
    });
    const pulled = await call("git.pull", { target });
    expect(pulled.updated).toBe(true);
    expect(pulled.status?.repository).toMatchObject({
      head: second,
      upstream: { name: "origin/main", gone: false, ahead: 0, behind: 0 },
    });
  });

  test("the connection that started a fetch can stop it while Git is still running", async () => {
    const run = crypto.randomUUID();
    writeFileSync(holding, "");
    const result = refusal(call("git.fetch", { target: { project }, run }));
    try {
      await vi.waitFor(() => expect(readdirSync(running)).toHaveLength(1), { timeout: 20000 });
      expect(await client.client.call("git.stop", { run })).toEqual({});
      expect(await withTimeout(result, 10000, "Stop")).toMatchObject({
        code: errorCode.gitInterrupted,
      });
    } finally {
      writeFileSync(gate, "");
      rmSync(holding);
    }
    expect(await client.client.call("git.stop", { run })).toEqual({});
    expect((await status({ project })).repository).not.toBeNull();
  });

  test("two connections commit at once: one commits, the other gets git_busy", async () => {
    const work = join(root, "commits");
    initRepository(env, work);
    write(work, "a.txt", "one\n");
    git(env, work, "add", "a.txt");
    const started = join(root, "hook-started");
    const hookGate = join(root, "hook-gate");
    const hook = join(work, ".git", "hooks", "pre-commit");
    writeFileSync(
      hook,
      `#!/bin/sh\n: > '${started}'\nwhile [ ! -e '${hookGate}' ] && kill -0 $PPID 2>/dev/null; do sleep 0.01; done\n`,
    );
    chmodSync(hook, 0o755);
    const second = await connect();
    const target = { project: await projectAt(work) };
    const outcomes: { code?: string; message?: string; commit?: string }[] = [];
    const calls = [client, second].map((by) =>
      call("git.commit", { target, message: "Both at once" }, by).then(
        (result) => outcomes.push({ commit: result.commit }),
        (error: unknown) => {
          const { code, message } = callFailure(error);
          outcomes.push({ code, message });
        },
      ),
    );
    try {
      await vi.waitFor(
        () => {
          expect(outcomes).toHaveLength(1);
          expect(existsSync(started)).toBe(true);
        },
        { timeout: 30_000 },
      );
      expect(
        await refusal(client.client.call("git.createBranch", { target, name: "fresh" })),
      ).toMatchObject({ code: errorCode.gitBusy });
    } finally {
      writeFileSync(hookGate, "");
    }
    await withTimeout(Promise.all(calls), 60_000, "the two commits");
    expect(outcomes).toEqual([
      { code: errorCode.gitBusy, message: writeBusyMessage },
      { commit: git(env, work, "rev-parse", "HEAD").trim() },
    ]);
    expect(git(env, work, "rev-list", "--count", "HEAD").trim()).toBe("1");
  });
});

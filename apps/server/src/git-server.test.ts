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

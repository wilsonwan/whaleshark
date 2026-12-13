import { callFailure } from "./test-support.ts";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { errorCode } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { missingGitMessage } from "./git-run.ts";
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

useSessionServers();

const serverEnvironment = { GIT_CONFIG_NOSYSTEM: "1" };

function repositoryWithChanges(): GitEnvironment {
  const env = testGitEnvironment(root);
  initRepository(env, folder);
  write(folder, "tracked.txt", "one\ntwo\nthree\n");
  write(folder, "staged.txt", "old\n");
  commitAll(env, folder, "first");
  write(folder, "tracked.txt", "one\n2\nthree\n");
  write(folder, "staged.txt", "new\n");
  git(env, folder, "add", "staged.txt");
  write(folder, "untracked.txt", "fresh\n");
  return env;
}

const status = (client: ProtocolClient, target: { project: string } | { session: string }) =>
  client.client.call("git.status", { target } as never);

const diff = (
  client: ProtocolClient,
  target: { project: string } | { session: string },
  path: string,
  side: "staged" | "unstaged",
) => client.client.call("git.diff", { target, path, side } as never);

describe("git.status and git.diff on the server", () => {
  test("read a project's folder and a session's, with the same result", async () => {
    repositoryWithChanges();
    await start("sessions", serverEnvironment);
    const client = await connect();
    const project = await addProject(client);
    const session = await startSession(client, "fake", project);

    const byProject = await status(client, { project });
    const bySession = await status(client, { session });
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
      expect(await diff(client, target, "tracked.txt", "unstaged")).toEqual({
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
      expect(await diff(client, target, "staged.txt", "staged")).toMatchObject({
        diff: { change: "modified", path: "staged.txt" },
        shown: true,
        added: 1,
        removed: 1,
      });
      expect(await diff(client, target, "untracked.txt", "unstaged")).toMatchObject({
        diff: { change: "added", path: "untracked.txt" },
        shown: true,
        added: 1,
        removed: 0,
      });
    }
  });

  test("a folder that is not a repository has no repository, and a diff of it is refused", async () => {
    write(folder, "a.txt", "x\n");
    await start("sessions", serverEnvironment);
    const client = await connect();
    const project = await addProject(client);
    expect(await status(client, { project })).toEqual({ folder, repository: null });
    expect(await refusal(diff(client, { project }, "a.txt", "unstaged"))).toMatchObject({
      code: errorCode.notARepository,
    });
  });

  test("a project or a session that does not exist is not found", async () => {
    repositoryWithChanges();
    await start("sessions", serverEnvironment);
    const client = await connect();
    for (const target of [{ project: "no-such-project" }, { session: "no-such-session" }]) {
      for (const refused of [
        await refusal(status(client, target)),
        await refusal(diff(client, target, "a.txt", "staged")),
      ]) {
        expect(refused.code).toBe(errorCode.notFound);
        expect(refused.message).not.toContain("no-such");
      }
    }
  });

  test("a session whose project folder was removed is not found", async () => {
    repositoryWithChanges();
    await start("sessions", serverEnvironment);
    const client = await connect();
    const session = await startSession(client);
    rmSync(folder, { recursive: true });
    const refused = await refusal(status(client, { session }));
    expect(refused.code).toBe(errorCode.notFound);
    expect(refused.message).not.toContain(folder);
  });

  test("params that break the rules are invalid_params, and the message holds no path", async () => {
    repositoryWithChanges();
    await start("sessions", serverEnvironment);
    const client = await connect();
    const project = await addProject(client);
    for (const path of ["../outside-secret", "/etc/passwd", "a//b", ".git/config", "a/"]) {
      const refused = await refusal(diff(client, { project }, path, "staged"));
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
  });

  test("a server whose PATH has no git answers git_unavailable and logs no path", async () => {
    repositoryWithChanges();
    const empty = join(root, "empty");
    mkdirSync(empty);
    const server = await start("sessions", { ...serverEnvironment, PATH: empty });
    const client = await connect();
    const project = await addProject(client);
    for (const refused of [
      await refusal(status(client, { project })),
      await refusal(diff(client, { project }, "tracked.txt", "unstaged")),
    ]) {
      expect(refused).toEqual({ code: errorCode.gitUnavailable, message: missingGitMessage });
    }
    const logged = server.stderr();
    expect(logged).toMatch(
      new RegExp(
        `^git\\.status on project "${project}" failed with git_unavailable after \\d+ ms$`,
        "m",
      ),
    );
    expect(logged).toMatch(
      new RegExp(
        `^git\\.diff on project "${project}" failed with git_unavailable after \\d+ ms$`,
        "m",
      ),
    );
    expect(logged).not.toContain("tracked.txt");
    expect(logged).not.toMatch(new RegExp(`(failed|git\\.).*${folder}`));
  });

  test("a status of 1,000 paths of control characters and a diff of the most control characters fit one frame", async () => {
    repositoryWithChanges();
    const deep = Array.from({ length: 15 }, () => "\u0001".repeat(250)).join("/");
    mkdirSync(join(folder, deep), { recursive: true });
    for (let index = 0; index < 1000; index++) {
      writeFileSync(
        join(folder, deep, `${"\u0001".repeat(200)}${String(index).padStart(4, "0")}`),
        "x\n",
      );
    }
    write(folder, "controls.txt", `${"\u0001".repeat(9_999)}\n`.repeat(104));
    await start("sessions", serverEnvironment);
    const client = await connect();
    const project = await addProject(client);
    const { repository } = await status(client, { project });
    expect(repository?.truncated).toBe(true);
    expect(repository?.counts.untracked).toBe(1000 + 2);
    expect(Buffer.byteLength(JSON.stringify(repository?.entries))).toBeLessThan(8 * 1024 * 1024);
    const result = await diff(client, { project }, "controls.txt", "unstaged");
    expect(result.shown).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(8 * 1024 * 1024);
  });

  test("100 status calls at once run 8 Git processes, queue 64 calls, answer the rest git_busy, and leave another connection's ping quick", async () => {
    const env = repositoryWithChanges();
    for (let index = 0; index < 200; index++) write(folder, `many/u${index}.txt`, "x\n");
    const running = join(root, "running");
    const counts = join(root, "counts");
    const recordedCounts = () =>
      readFileSync(counts, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map(Number);
    const gate = join(root, "gate");
    const bin = join(root, "bin");
    writeGitWrapper(
      bin,
      env,
      `case "$*" in *--version*) exec "$real" "$@";; esac
mkdir -p '${running}'
: > '${running}'/$$
ls '${running}' | wc -l >> '${counts}'
while [ ! -e '${gate}' ] && kill -0 $PPID 2>/dev/null; do sleep 0.01; done`,
      `"$real" "$@"
code=$?
rm -f '${running}'/$$
exit $code`,
    );
    await start("sessions", { ...serverEnvironment, PATH: pathWith(env, bin) });
    const caller = await connect();
    const bystander = await connect();
    const project = await addProject(caller);

    const busy: unknown[] = [];
    const calls = Array.from({ length: 100 }, () =>
      status(caller, { project }).then(
        (result) => ({ result }),
        (error: unknown) => {
          busy.push(error);
          return { code: callFailure(error).code };
        },
      ),
    );
    try {
      await vi.waitFor(() => expect(busy).toHaveLength(100 - 8 - 64), { timeout: 20_000 });
      await vi.waitFor(
        () => {
          expect(readdirSync(running)).toHaveLength(8);
          expect(recordedCounts()).toHaveLength(8);
        },
        { timeout: 20_000 },
      );
      const startedAt = Date.now();
      await withTimeout(bystander.client.call("ping", {}), 2000, "the bystander's ping");
      expect(Date.now() - startedAt).toBeLessThan(2000);
      expect(readdirSync(running)).toHaveLength(8);
    } finally {
      writeFileSync(gate, "");
    }
    const outcomes = await withTimeout(Promise.all(calls), 60_000, "the 100 status calls");

    expect(outcomes.filter((outcome) => "code" in outcome)).toEqual(
      Array.from({ length: 28 }, () => ({ code: errorCode.gitBusy })),
    );
    for (const outcome of outcomes) {
      if ("result" in outcome) expect(outcome.result.repository?.counts.untracked).toBe(201);
    }
    expect(outcomes.filter((outcome) => "result" in outcome)).toHaveLength(72);
    expect(Math.max(...recordedCounts())).toBe(8);
  });
});

const call = <M extends "git.stage" | "git.commit" | "git.fetch" | "git.pull" | "git.push">(
  client: ProtocolClient,
  method: M,
  params: Record<string, unknown>,
) => client.client.call(method, params as never);

describe("Git writes on the server", () => {
  test("a session stages, commits and pushes, then fetches and pulls a commit pushed from a clone", async () => {
    const env = testGitEnvironment(root);
    const remote = join(root, "remote.git");
    git(env, root, "init", "-q", "--bare", remote);
    initRepository(env, folder);
    git(env, folder, "remote", "add", "origin", remote);
    write(folder, "a.txt", "one\n");
    await start("sessions", serverEnvironment);
    const client = await connect();
    const target = { session: await startSession(client) };

    const staged = await call(client, "git.stage", { target, paths: ["a.txt"] });
    expect(staged.status?.repository?.counts).toEqual({
      conflicted: 0,
      staged: 1,
      unstaged: 0,
      untracked: 0,
    });
    const committed = await call(client, "git.commit", { target, message: "First" });
    expect(committed.commit).toBe(git(env, folder, "rev-parse", "HEAD").trim());
    expect(committed.status?.repository).toMatchObject({
      head: committed.commit,
      upstream: null,
      counts: { conflicted: 0, staged: 0, unstaged: 0, untracked: 0 },
    });
    const pushed = await call(client, "git.push", { target });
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

    const fetched = await call(client, "git.fetch", { target });
    expect(fetched.status?.repository).toMatchObject({
      head: committed.commit,
      upstream: { name: "origin/main", gone: false, ahead: 0, behind: 1 },
    });
    const pulled = await call(client, "git.pull", { target });
    expect(pulled.updated).toBe(true);
    expect(pulled.status?.repository).toMatchObject({
      head: second,
      upstream: { name: "origin/main", gone: false, ahead: 0, behind: 0 },
    });
  });

  test("two connections commit at once: one commits, the other gets git_busy", async () => {
    const env = testGitEnvironment(root);
    initRepository(env, folder);
    write(folder, "a.txt", "one\n");
    git(env, folder, "add", "a.txt");
    const started = join(root, "hook-started");
    const gate = join(root, "gate");
    const hook = join(folder, ".git", "hooks", "pre-commit");
    writeFileSync(
      hook,
      `#!/bin/sh\n: > '${started}'\nwhile [ ! -e '${gate}' ] && kill -0 $PPID 2>/dev/null; do sleep 0.01; done\n`,
    );
    chmodSync(hook, 0o755);
    await start("sessions", serverEnvironment);
    const first = await connect();
    const second = await connect();
    const project = await addProject(first);
    const outcomes: { code?: string; message?: string; commit?: string }[] = [];
    const calls = [first, second].map((client) =>
      call(client, "git.commit", { target: { project }, message: "Both at once" }).then(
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
      writeFileSync(gate, "");
    }
    await withTimeout(Promise.all(calls), 60_000, "the two commits");
    expect(outcomes).toEqual([
      { code: errorCode.gitBusy, message: writeBusyMessage },
      { commit: git(env, folder, "rev-parse", "HEAD").trim() },
    ]);
    expect(git(env, folder, "rev-list", "--count", "HEAD").trim()).toBe("1");
  });

  test("a commit message of only white space is invalid_params", async () => {
    const env = testGitEnvironment(root);
    initRepository(env, folder);
    await start("sessions", serverEnvironment);
    const client = await connect();
    const project = await addProject(client);
    expect(
      await refusal(call(client, "git.commit", { target: { project }, message: "  \n " })),
    ).toEqual({
      code: errorCode.invalidParams,
      message: "Invalid params for git.commit at params.message: Write a commit message first.",
    });
  });
});

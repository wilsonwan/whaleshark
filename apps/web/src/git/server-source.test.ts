import { errorCode, type MethodName, type Result } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import type { RequestOutcome } from "../desktop/server";
import { appFailures } from "../sessions/project-actions";
import { connectedState, fakeServer, onLocal } from "../test/server";
import { createGitServerSource, gitWriteTimeoutsMs, noGitSupport } from "./server-source";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const target = { session: "s1" };

const status: Result<"git.status"> = {
  folder: "/work/whale",
  repository: {
    root: "/work/whale",
    branch: "main",
    head: "a".repeat(40),
    upstream: { name: "origin/main", gone: false, ahead: 1, behind: 0 },
    operation: null,
    entries: [{ kind: "untracked", path: "notes.txt", submodule: false }],
    counts: { conflicted: 0, staged: 0, unstaged: 0, untracked: 1 },
    complete: true,
    truncated: false,
    unlisted: 0,
  },
};

async function connected(connection = 1) {
  const fake = fakeServer(connectedState(connection));
  const source = createGitServerSource(fake.server);
  await flush();
  return { fake, source };
}

function result<M extends MethodName>(value: Result<M>, connection = 1): RequestOutcome<M> {
  return { outcome: "result", connection, result: value };
}

describe("the actions", () => {
  test("reads wait the default time, and each write longer than the server's own limit for it", async () => {
    const { fake, source } = await connected();
    void source.status("s1");
    void source.diff("s1", { path: "a.ts", side: "unstaged" });
    void source.stage("s1", { all: true });
    void source.unstage("s1", { paths: ["a.ts"] });
    void source.commit("s1", "Fix it");
    void source.fetch("s1");
    void source.pull("s1");
    void source.push("s1");
    expect(fake.requests.map(({ method, options }) => [method, options?.timeoutMs])).toEqual([
      ["git.status", undefined],
      ["git.diff", undefined],
      ["git.stage", gitWriteTimeoutsMs.stage],
      ["git.unstage", gitWriteTimeoutsMs.stage],
      ["git.commit", gitWriteTimeoutsMs.commit],
      ["git.fetch", gitWriteTimeoutsMs.remote],
      ["git.pull", gitWriteTimeoutsMs.remote],
      ["git.push", gitWriteTimeoutsMs.remote],
    ]);
    expect(gitWriteTimeoutsMs.stage).toBeGreaterThan(60_000);
    expect(gitWriteTimeoutsMs.commit).toBeGreaterThan(300_000);
    expect(gitWriteTimeoutsMs.remote).toBeGreaterThan(120_000);
  });

  test("status asks git.status for the session and gives the status", async () => {
    const { fake, source } = await connected();
    const pending = source.status("s1");
    expect(fake.requests).toMatchObject([{ method: "git.status", params: { target } }]);
    fake.replyTo("git.status", result<"git.status">(status));
    expect(await pending).toEqual({ ok: true, value: status });
  });

  test("a folder that is not a repository gives a status with no repository", async () => {
    const { fake, source } = await connected();
    const pending = source.status("s1");
    const outside = { folder: "/work/notes", repository: null };
    fake.replyTo("git.status", result<"git.status">(outside));
    expect(await pending).toEqual({ ok: true, value: outside });
  });

  test("diff sends the path and the side, and the old path only when given", async () => {
    const { fake, source } = await connected();
    const diff: Result<"git.diff"> = {
      diff: { change: "modified", path: "a.ts", binary: false, hunks: [], linesOmitted: 0 },
      shown: true,
      added: 0,
      removed: 0,
    };
    const plain = source.diff("s1", { path: "a.ts", side: "unstaged" });
    expect(fake.requests[0]!.params).toStrictEqual({ target, path: "a.ts", side: "unstaged" });
    fake.replyTo("git.diff", result<"git.diff">(diff));
    expect(await plain).toEqual({ ok: true, value: diff });
    const renamed = source.diff("s1", { path: "b.ts", oldPath: "a.ts", side: "staged" });
    expect(fake.requests[0]!.params).toStrictEqual({
      target,
      path: "b.ts",
      oldPath: "a.ts",
      side: "staged",
    });
    fake.replyTo("git.diff", result<"git.diff">(diff));
    await renamed;
  });

  test.each(["stage", "unstage"] as const)("%s sends the paths, or all", async (action) => {
    const { fake, source } = await connected();
    const method = `git.${action}` as const;
    const some = source[action]("s1", { paths: ["a.ts", "b.ts"] });
    expect(fake.requests[0]).toMatchObject({ method });
    expect(fake.requests[0]!.params).toStrictEqual({ target, paths: ["a.ts", "b.ts"] });
    fake.replyTo(method, result<typeof method>({ status }));
    expect(await some).toEqual({ ok: true, value: { status } });
    const all = source[action]("s1", { all: true });
    expect(fake.requests[0]!.params).toStrictEqual({ target, all: true });
    fake.replyTo(method, result<typeof method>({ status: null }));
    expect(await all).toEqual({ ok: true, value: { status: null } });
  });

  test("commit sends the message and gives the commit and the status", async () => {
    const { fake, source } = await connected();
    const pending = source.commit("s1", "Add notes");
    expect(fake.requests[0]).toMatchObject({
      method: "git.commit",
      params: { target, message: "Add notes" },
    });
    fake.replyTo("git.commit", result<"git.commit">({ commit: "b".repeat(40), status }));
    expect(await pending).toEqual({ ok: true, value: { commit: "b".repeat(40), status } });
  });

  test("fetch, pull and push send the target and give what each reports", async () => {
    const { fake, source } = await connected();
    const fetched = source.fetch("s1");
    expect(fake.requests[0]).toMatchObject({ method: "git.fetch", params: { target } });
    fake.replyTo("git.fetch", result<"git.fetch">({ status: null }));
    expect(await fetched).toEqual({ ok: true, value: { status: null } });
    const pulled = source.pull("s1");
    expect(fake.requests[0]).toMatchObject({ method: "git.pull", params: { target } });
    fake.replyTo("git.pull", result<"git.pull">({ updated: true, status }));
    expect(await pulled).toEqual({ ok: true, value: { updated: true, status } });
    const pushed = source.push("s1");
    expect(fake.requests[0]).toMatchObject({ method: "git.push", params: { target } });
    fake.replyTo("git.push", result<"git.push">({ remote: "origin", branch: "main", status }));
    expect(await pushed).toEqual({
      ok: true,
      value: { remote: "origin", branch: "main", status },
    });
  });
});

describe("failures", () => {
  const codes = [
    errorCode.gitUnavailable,
    errorCode.notARepository,
    errorCode.gitBusy,
    errorCode.gitFailed,
    errorCode.operationInProgress,
    errorCode.noBranch,
    errorCode.nothingToCommit,
    errorCode.noUpstream,
    errorCode.noRemote,
    errorCode.hookFailed,
    errorCode.signingFailed,
    errorCode.diverged,
    errorCode.rejected,
    errorCode.authenticationFailed,
    errorCode.invalidParams,
    errorCode.notFound,
    errorCode.permissionDenied,
    errorCode.timedOut,
    errorCode.tooLarge,
    errorCode.internal,
  ];

  test.each(codes)("the server's %s keeps its code and its message as given", async (code) => {
    const { fake, source } = await connected();
    const pending = source.commit("s1", "Add notes");
    fake.replyTo("git.commit", { outcome: "error", code, message: `Text for ${code}` });
    expect(await pending).toEqual({ ok: false, failure: { code, message: `Text for ${code}` } });
  });

  test("a server without Git methods gives the app's text and keeps the code", async () => {
    const { fake, source } = await connected();
    const pending = source.status("s1");
    fake.replyTo("git.status", {
      outcome: "error",
      code: errorCode.unknownMethod,
      message: "Unknown method git.status",
    });
    expect(await pending).toEqual({
      ok: false,
      failure: { code: errorCode.unknownMethod, message: noGitSupport },
    });
    expect(noGitSupport).toBe("This server has no Git support yet. Update the server.");
  });

  test.each(["not_connected", "connection_lost", "timeout", "invalid"] as const)(
    "a %s failure gives the app's text and no code",
    async (reason) => {
      const { fake, source } = await connected();
      const pending = source.push("s1");
      fake.replyTo("git.push", { outcome: "failure", reason });
      expect(await pending).toEqual({ ok: false, failure: { message: appFailures[reason] } });
    },
  );

  test("a request is sent whatever the connection says, and the bridge answers", async () => {
    const fake = fakeServer({ state: "not-running", connectedBefore: false, ...onLocal });
    const source = createGitServerSource(fake.server);
    await flush();
    expect(source.connection()).toBeNull();
    const pending = source.status("s1");
    expect(fake.waiting()).toEqual(["git.status"]);
    fake.replyTo("git.status", { outcome: "failure", reason: "not_connected" });
    expect(await pending).toEqual({
      ok: false,
      failure: { message: appFailures.not_connected },
    });
  });
});

describe("the connection", () => {
  test("is the connection number while connected, whatever the features, and null otherwise", async () => {
    const fake = fakeServer({ state: "connecting", ...onLocal });
    const source = createGitServerSource(fake.server);
    expect(source.sample).toBe(false);
    await flush();
    expect(source.connection()).toBeNull();
    fake.setState(connectedState(3, "0.0.0", ["dictation"]));
    expect(source.connection()).toBe(3);
    fake.setState({ state: "not-running", connectedBefore: true, ...onLocal });
    expect(source.connection()).toBeNull();
    fake.setState(connectedState(4));
    expect(source.connection()).toBe(4);
  });

  test("starts from the state the server holds already", async () => {
    const { source } = await connected(7);
    expect(source.connection()).toBe(7);
  });

  test("tells its listeners when the number changes, and only then", async () => {
    const { fake, source } = await connected(1);
    const listener = vi.fn();
    const stop = source.subscribeConnection(listener);
    fake.setState(connectedState(1, "0.0.1"));
    expect(listener).not.toHaveBeenCalled();
    fake.setState({ state: "connecting", ...onLocal });
    expect(listener).toHaveBeenCalledTimes(1);
    fake.setState(connectedState(2));
    expect(listener).toHaveBeenCalledTimes(2);
    stop();
    fake.setState(connectedState(3));
    expect(listener).toHaveBeenCalledTimes(2);
  });

  test("stops following the server once closed", async () => {
    const { fake, source } = await connected(1);
    source.close();
    fake.setState(connectedState(2));
    expect(source.connection()).toBe(1);
  });
});

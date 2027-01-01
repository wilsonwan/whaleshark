import { sampleLink } from "./mock-pull-requests";
import { errorCode, type MethodName, type Result } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { readOutcome, type RequestOutcome } from "../desktop/server";
import { appFailures } from "../sessions";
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

test("only a server with git-stop offers Stop and receives the same run", async () => {
  expect((await connected()).source.canStop?.()).toBe(false);
  const fake = fakeServer(connectedState(1, "1", ["git-stop"], "other"));
  const source = createGitServerSource(fake.server);
  await flush();
  expect(source.canStop?.()).toBe(true);
  const run = crypto.randomUUID();
  void source.push("s1", run);
  void source.stop?.(run);
  expect(fake.requests).toMatchObject([
    { method: "git.push", params: { target, run } },
    { method: "git.stop", params: { run } },
  ]);
});

test("automatic staging travels with the commit on a server that offers it", async () => {
  expect((await connected()).source.canAutoStage?.()).toBe(false);
  const fake = fakeServer(connectedState(1, "1", ["git-auto-stage"], "other"));
  const source = createGitServerSource(fake.server);
  await flush();
  void source.commit("s1", "Save", source.canAutoStage?.());
  expect(fake.requests).toMatchObject([
    { method: "git.commit", params: { target, message: "Save", all: true } },
  ]);
});

test("staging requests keep the reviewed index", async () => {
  const { source, fake } = await connected();
  const expected = { root: "/work", head: null, branch: "topic", index: "c".repeat(64) };
  void source.stage("s1", { paths: ["a"], expected });
  void source.unstage("s1", { all: true, expected });
  expect(fake.requests).toMatchObject([{ params: { expected } }, { params: { expected } }]);
});

describe("the actions", () => {
  test("only sends a commit's push to a server that checks the expected branch", async () => {
    const { fake, source } = await connected();
    const expected = { root: "/work", branch: "topic", head: "b".repeat(40) };
    fake.setState(connectedState(1, "1", []));
    expect(await source.push("s1", undefined, expected)).toMatchObject({ ok: false });
    expect(fake.requests).toHaveLength(0);
    fake.setState(connectedState(2, "1", ["git-push-expected", "git-stop"]));
    const run = crypto.randomUUID();
    const push = source.push("s1", run, expected);
    expect(fake.requests[0]).toMatchObject({ method: "git.push", params: { run, expected } });
    fake.replyTo(
      "git.push",
      result<"git.push">({ remote: "origin", branch: "topic", status: null }),
    );
    expect(await push).toMatchObject({ ok: true });
  });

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

  test("only offers switching on connections that announce it", async () => {
    const { fake, source } = await connected();
    expect(source.canSwitch()).toBe(false);
    fake.setState(connectedState(2, "1", ["git-switch"]));
    expect(source.canSwitch()).toBe(true);
    void source.switchBranch("s1", { name: "topic", remote: "origin", inUse: false });
    expect(fake.requests[0]?.params).toEqual({ target, name: "topic", remote: "origin" });
    expect(source.canCreateBranch()).toBe(false);
    fake.setState(connectedState(3, "1", ["git-switch", "git-create-branch"]));
    expect(source.canCreateBranch()).toBe(true);
    void source.switchBranch("s1", { create: "topic/one" });
    expect(fake.requests[1]).toMatchObject({
      method: "git.createBranch",
      params: { target, name: "topic/one" },
    });
    fake.setState(connectedState(4));
    expect(source.canSwitch()).toBe(false);
    expect(source.canCreateBranch()).toBe(false);
  });

  test("status asks git.status for the session and gives the status", async () => {
    const { fake, source } = await connected();
    const pending = source.status("s1");
    expect(fake.requests).toMatchObject([{ method: "git.status", params: { target } }]);
    fake.replyTo("git.status", result<"git.status">(status));
    expect(await pending).toEqual({ ok: true, value: status });
  });

  test("status sends the cursor for the next page", async () => {
    const { fake, source } = await connected();
    const after = { group: 3, path: "file" };
    const pending = source.status("s1", after);
    expect(fake.requests[0]?.params).toEqual({ target, after });
    fake.replyTo("git.status", result<"git.status">(status));
    await pending;
  });
  test("a folder that is not a repository gives a status with no repository", async () => {
    const { fake, source } = await connected();
    const pending = source.status("s1");
    const outside = { folder: "/work/notes", repository: null };
    fake.replyTo("git.status", result<"git.status">(outside));
    expect(await pending).toEqual({ ok: true, value: outside });
  });

  test("turn reads require negotiation and send only session, sequence and path", async () => {
    const { fake, source } = await connected();
    fake.setState(connectedState(1, "1", []));
    expect((await source.turnChanges!("s1")).ok).toBe(false);
    expect((await source.turnDiff!("s1", 2, "a")).ok).toBe(false);
    expect(fake.requests).toHaveLength(0);
    fake.setState(connectedState(2, "1", ["git-turn-changes"]));
    const list = source.turnChanges!("s1");
    expect(fake.requests[0]!.params).toStrictEqual({ session: "s1" });
    fake.replyTo(
      "git.turnChanges",
      result<"git.turnChanges">({
        turns: [{ turn: 2, number: 1, at: 1 }],
        selected: 2,
        files: [{ path: "a", change: "modified", uncertain: true }],
        state: "ready",
        more: false,
      }),
    );
    expect(await list).toMatchObject({ ok: true, value: { selected: 2 } });
    const read = source.turnDiff!("s1", 2, "a");
    expect(fake.requests[0]!.params).toStrictEqual({ session: "s1", turn: 2, path: "a" });
    fake.replyTo(
      "git.turnDiff",
      result<"git.turnDiff">({
        diff: { change: "modified", path: "a", binary: false, hunks: [], linesOmitted: 0 },
        added: 0,
        removed: 0,
        shown: true,
      }),
    );
    expect(await read).toMatchObject({ ok: true });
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
    expect(noGitSupport).toBe("The server is too old to work with Git.");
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

describe("pull requests", () => {
  const fields = {
    title: " Title ",
    body: "\nbody\n",
    base: "dev",
    draft: true,
    commit: { message: " Save ", all: false },
  };
  const reading = {
    branch: "main",
    repository: null,
    pullRequest: null,
    suggestedBase: null,
    upstream: false,
  };
  test("account has no session, defaults omit flags and Publish waits ten minutes", async () => {
    const { fake, source } = await connected();
    const account = { state: "signed-in", login: "a".repeat(39) } as const;
    for (const explicit of [false, true]) {
      const pending = source.account(explicit);
      const get = source.getPullRequest("s1");
      const refresh = source.refreshPullRequest("s1", explicit);
      const publish = source.publish("s1", fields);
      expect(
        fake.requests.map(({ method, params, options }) => [method, params, options]),
      ).toStrictEqual([
        [
          "forge.account",
          explicit ? { forge: "github", refresh: true } : { forge: "github" },
          undefined,
        ],
        ["pullRequests.get", { session: "s1" }, undefined],
        [
          "pullRequests.refresh",
          explicit ? { session: "s1", force: true } : { session: "s1" },
          undefined,
        ],
        ["pullRequests.publish", { session: "s1", ...fields }, { timeoutMs: 600_000 }],
      ]);
      fake.replyTo("forge.account", result<"forge.account">(account));
      fake.replyTo("pullRequests.get", result<"pullRequests.get">(reading));
      fake.replyTo("pullRequests.refresh", result<"pullRequests.refresh">(reading));
      const published = {
        created: true,
        commit: "a".repeat(40),
        pushed: { remote: "origin", branch: "main" },
        pullRequest: sampleLink(12, "a".repeat(40)),
      };
      fake.replyTo("pullRequests.publish", result<"pullRequests.publish">(published));
      expect(await pending).toEqual({ ok: true, value: account });
      expect(await get).toEqual({ ok: true, value: reading });
      expect(await refresh).toEqual({ ok: true, value: reading });
      expect(await publish).toEqual({ ok: true, value: published });
    }
  });

  test.each([
    ["same_branch", "Choose a different base."],
    ["git_busy", "Another operation is running."],
    ["git_failed", "The checkout or push destination changed."],
    ["git_failed", "Committed 1a2b3c4. Push failed."],
    ["forge_failed", "Committed 1a2b3c4 and pushed it. Create failed."],
    ["forge_failed", "Pushed. Create failed."],
  ])("keeps %s and %s", async (code, message) => {
    const { fake, source } = await connected();
    const pending = source.publish("s1", fields);
    fake.replyTo("pullRequests.publish", { outcome: "error", code, message });
    expect(await pending).toEqual({ ok: false, failure: { code, message } });
  });

  test("all four actions recognise older servers and distinguish a timeout", async () => {
    const { fake, source } = await connected();
    const actions = [
      source.account(),
      source.getPullRequest("s1"),
      source.refreshPullRequest("s1"),
      source.publish("s1", fields),
    ];
    for (const method of fake.waiting())
      fake.replyTo(method, { outcome: "error", code: "unknown_method", message: "unknown" });
    for (const action of actions)
      expect(await action).toEqual({
        ok: false,
        failure: {
          code: "unknown_method",
          message: "The server is too old to publish pull requests.",
        },
      });
    const publish = source.publish("s1", fields);
    fake.replyTo("pullRequests.publish", { outcome: "failure", reason: "timeout" });
    expect(await publish).toEqual({ ok: false, failure: { message: appFailures.timeout } });
    fake.setState(connectedState(1, "1", [], "remote"));
    expect(source.machine()).toBe("remote");
  });
});

describe("the desktop boundary for pull requests", () => {
  const reply = (method: MethodName, result: unknown) =>
    readOutcome(method, { outcome: "result", connection: 1, result }).outcome;
  test("keeps the first 4,000 code points of the new methods' errors", () => {
    for (const method of [
      "forge.account",
      "pullRequests.get",
      "pullRequests.refresh",
      "pullRequests.publish",
    ] as const) {
      const message = "😀".repeat(4000);
      for (const suffix of ["", "x"])
        expect(
          readOutcome(method, { outcome: "error", code: "x", message: message + suffix }),
        ).toEqual({ outcome: "error", code: "x", message });
    }
  });
  test("accepts the largest account fields and rejects a longer login or message", () => {
    for (const [size, expected] of [
      [0, "result"],
      [1, "failure"],
    ] as const) {
      expect(reply("forge.account", { state: "signed-in", login: "a".repeat(39 + size) })).toBe(
        expected,
      );
      expect(
        reply("forge.account", { state: "signed-out", message: "😀".repeat(500 + size) }),
      ).toBe(expected);
    }
  });
  test("the desktop accepts the largest link and rejects any oversized field", () => {
    const url = "https://a/" + "x".repeat(1990);
    const check = { state: "passed", name: "😀".repeat(200), url };
    const link = sampleLink(12, "a".repeat(40));
    const branch = "é".repeat(127) + "a";
    const items = Array(100).fill(check);
    const large = {
      ...link,
      url,
      head: branch,
      base: branch,
      title: "😀".repeat(300),
      checks: { ...link.checks, items },
    };
    const read = (change: object) =>
      reply("pullRequests.get", {
        branch: "topic",
        upstream: true,
        repository: null,
        suggestedBase: null,
        pullRequest: { ...large, ...change },
      });
    expect(read({})).toBe("result");
    for (const change of [
      { url: url + "a" },
      { title: large.title + "x" },
      { head: branch + "a" },
      { base: branch + "a" },
      { checks: { ...large.checks, items: [...items, check] } },
      { checks: { ...large.checks, items: [{ ...check, name: check.name + "a" }] } },
      { checks: { ...large.checks, items: [{ ...check, url: url + "x" }] } },
    ])
      expect(read(change)).toBe("failure");
  });
});

describe("writing pull request text", () => {
  const method = "pullRequests.generate";
  const suggestion = { title: "Save", body: "Details", base: "dev", generated: true, cut: false };

  test.each([{ includeChanges: false }, { includeChanges: true, base: "dev" }])(
    "sends only the comparison %j",
    async (params) => {
      const fake = fakeServer(connectedState(1));
      const source = createGitServerSource(fake.server);
      const pending = source.generate("s1", params);
      expect(
        fake.requests.map(({ method, params, options }) => [method, params, options]),
      ).toStrictEqual([[method, { session: "s1", ...params }, { timeoutMs: 135_000 }]]);
      fake.replyTo(method, result<typeof method>(suggestion));
      expect(await pending).toStrictEqual({ ok: true, value: suggestion });
    },
  );

  test.each(["generation_busy", "timed_out", "unsupported", "unknown_method", "git_failed"])(
    "reports %s separately from a transport timeout",
    async (code) => {
      const fake = fakeServer(connectedState(1));
      const source = createGitServerSource(fake.server);
      const ask = () => source.generate("s1", { includeChanges: true });
      const pending = ask();
      fake.replyTo(method, { outcome: "error", code, message: "Details" });
      expect(await pending).toStrictEqual({
        ok: false,
        failure: {
          code,
          message:
            code === "unknown_method"
              ? "This server cannot suggest pull request text yet."
              : "Details",
        },
      });
      const lost = ask();
      fake.replyTo(method, { outcome: "failure", reason: "timeout" });
      expect(await lost).toEqual({ ok: false, failure: { message: appFailures.timeout } });
    },
  );

  test("the bridge checks each suggestion field and bounds the server error", () => {
    const read = (value: unknown) =>
      readOutcome(method, { outcome: "result", connection: 1, result: value });
    const largest = {
      title: "😀".repeat(100),
      body: "😀".repeat(8000),
      base: "é".repeat(127) + "x",
      generated: false,
      cut: true,
    };
    for (const value of [largest, { ...suggestion, title: "a", body: "", base: "x" }])
      expect(read(value)).toEqual(result<typeof method>(value));
    for (const change of [
      { title: "" },
      { title: "a\nb" },
      { title: largest.title + "x" },
      { body: largest.body + "x" },
      { base: "" },
      { base: "a..b" },
      { base: largest.base + "x" },
      { cut: 1 },
      { generated: null },
    ])
      expect(read({ ...largest, ...change })).toEqual({ outcome: "failure", reason: "invalid" });
    const code = "😀".repeat(2000);
    const message = "😀".repeat(4000);
    for (const end of ["", "x"])
      expect(
        readOutcome(method, { outcome: "error", code: code + end, message: message + end }),
      ).toEqual({ outcome: "error", code, message });
  });
});

test("only a connected computer advertising repository creation offers it for its session", async () => {
  const { fake, source } = await connected();
  expect(source.supportsGitHubCreation()).toBe(false);
  fake.setState(connectedState(2, "1", ["put-on-github"], "laptop"));
  expect(source.supportsGitHubCreation()).toBe(true);
  fake.setState(connectedState(3));
  expect(source.supportsGitHubCreation()).toBe(false);
  source.close();
});

test("publish checks follow the connected server", async () => {
  const { source, fake } = await connected();
  fake.setState(connectedState(2, "1", ["pull-publish-expected"]));
  expect(source.checksPublish?.()).toBe(true);
  fake.setState(connectedState(3, "1", []));
  expect(source.checksPublish?.()).toBe(false);
});

test("commit checks status before writing on older servers", async () => {
  const { fake, source } = await connected();
  const checkout = { root: "/work/whale", branch: "topic", head: "a".repeat(40) };
  const pending = source.commit("s1", "Save", false, checkout);
  fake.replyTo("git.status", result<"git.status">(status));
  expect(await pending).toMatchObject({ ok: false });
  expect(fake.requests).toHaveLength(0);
});

test("ordinary push checks status on older servers and sends checkout to newer ones", async () => {
  const { fake, source } = await connected();
  const checkout = { root: "/work/whale", branch: "topic", head: "a".repeat(40) };
  fake.setState(connectedState(1, "1", ["git-push-expected"]));
  const old = source.push("s1", undefined, undefined, checkout);
  fake.replyTo("git.status", result<"git.status">(status));
  expect(await old).toMatchObject({ ok: false });
  expect(fake.requests).toHaveLength(0);
  fake.setState(connectedState(2, "1", ["git-push-checkout"]));
  void source.push("s1", undefined, undefined, checkout);
  expect(fake.requests.at(-1)).toMatchObject({ method: "git.push", params: { target, checkout } });
});

test("GitHub creation checks the checkout before sending to an older server", async () => {
  const { fake, source } = await connected();
  fake.setState(connectedState(1, "1", ["put-on-github"]));
  const fields = {
    owner: "team",
    name: "garden",
    private: true,
    checkout: { root: "/work/whale", branch: "topic", head: "a".repeat(40) },
  };
  const old = source.putOnGitHub("s1", fields);
  fake.replyTo("git.status", result<"git.status">(status));
  expect(await old).toMatchObject({ ok: false });
  expect(fake.requests).toHaveLength(0);
  fake.setState(connectedState(2, "1", ["put-on-github", "git-push-checkout"]));
  void source.putOnGitHub("s1", fields);
  expect(fake.requests[0]).toMatchObject({
    method: "git.putOnGitHub",
    params: { target, ...fields },
  });
});

test("a queued review cannot send new fields to an earlier server", async () => {
  const fake = fakeServer(connectedState(1, "1", ["git-commits"]));
  const source = createGitServerSource(fake.server);
  await flush();
  expect((await source.commits("s1", 0, "auto")).ok).toBe(false);
  expect(
    (
      await source.diff("s1", {
        side: "commit",
        commit: "a".repeat(40),
        path: "b",
        more: [{ path: "c", oldPath: "d" }],
      })
    ).ok,
  ).toBe(false);
  expect(fake.requests).toHaveLength(0);
  source.close();
});

test("review reads carry the same exact comparison and commit details are opt-in", async () => {
  const fake = fakeServer(connectedState(1, "1", ["git-branch-review", "git-commits"]));
  const source = createGitServerSource(fake.server);
  await flush();
  const comparison = { name: "stable", remote: "team" };
  const commit = "b".repeat(40);
  void source.branches("s1", true);
  void source.commits("s1", 50, comparison);
  void source.baseFiles("s1", undefined, comparison);
  void source.diff("s1", { side: "base", comparison, path: "b", oldPath: "a" });
  void source.whitespaceOnly("s1", { side: "base", comparison });
  void source.baseFiles("s1", commit, undefined, true);
  expect(fake.requests.map(({ method, params }) => ({ method, params }))).toEqual([
    { method: "git.branches", params: { target, forComparison: true } },
    { method: "git.commits", params: { target, offset: 50, comparison } },
    { method: "git.baseFiles", params: { target, comparison } },
    { method: "git.diff", params: { target, side: "base", comparison, path: "b", oldPath: "a" } },
    { method: "git.whitespaceOnly", params: { target, side: "base", comparison } },
    { method: "git.baseFiles", params: { target, commit, details: true } },
  ]);
});

test("only servers with both commit features receive lookup", async () => {
  for (const features of [
    [],
    ["git-commits"],
    ["git-commit-lookup"],
    ["git-commits", "git-commit-lookup"],
  ]) {
    const fake = fakeServer(connectedState(1, "1", features));
    const source = createGitServerSource(fake.server);
    await flush();
    const lookup = "abc0000";
    const read = source.commits("s1", 0, undefined, lookup);
    if (features.length === 2) {
      expect(fake.requests).toMatchObject([
        { method: "git.commits", params: { target, offset: 0, lookup } },
      ]);
      fake.replyTo(
        "git.commits",
        result<"git.commits">({
          base: null,
          commits: [{ id: lookup.padEnd(40, "0"), subject: "Change", at: 1 }],
          more: false,
        }),
      );
      expect((await read).ok).toBe(true);
    } else {
      expect((await read).ok).toBe(false);
      expect(fake.requests).toHaveLength(0);
    }
    source.close();
  }
});

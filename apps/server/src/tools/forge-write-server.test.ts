import {
  writeFileSync,
  existsSync,
  renameSync,
  cpSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { forgeCommentFooter, type PermissionMode } from "@whaleshark/protocol";
import { afterAll, beforeAll, describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { sinkVariable } from "../fake-tool-scripts.ts";
import { answers as pullAnswers, mergePath, target } from "../forge-pull-write-test-support.ts";
import {
  answers as issueAnswers,
  changes,
  other,
  issue as restIssue,
  repository,
  login,
} from "../forge-write-test-support.ts";
import {
  answer as graphAnswer,
  comment,
  detail,
  pull,
  repo,
  threads,
  account,
} from "../forge-read-test-support.ts";
import { run, runPath, path, detail as runDetail } from "../forge-runs-test-support.ts";
import { token } from "../forge-test-support.ts";
import { gitExitCode } from "../git-test-support.ts";
import { prepare, none, sha, pulls, pull as linked, open } from "../pull-request-test-support.ts";
import {
  addProject,
  start,
  connect,
  startSession,
  waitForState,
  waitForOpenRequests,
  dataDir,
  folder,
  root,
  useSessionServers,
  stop,
  timeline,
} from "../test-session-server.ts";
import { state as watchState } from "../watch-test-support.ts";
import { FakeSink } from "./test-sink.ts";

vi.setConfig({ testTimeout: 60000 });

async function host() {
  const h = prepare();
  const replies = {
    ...h.answers,
    ...issueAnswers,
    ...pullAnswers,
    Pull: detail(pull),
    Threads: threads(),
    Bodies: graphAnswer({ nodes: [comment] }),
    ["POST " + pulls]: { status: 201, json: linked },
  };
  h.gh.answer(none, replies);
  const sink = await FakeSink.open(join(root, "writes.sock"));
  const server = await start("sessions", {
    ...h.env,
    [sinkVariable]: sink.path,
    WHALESHARK_TERMINAL_HOST: "detached",
  });
  const project = await addProject(await connect());
  return { ...h, replies, sink, server, project };
}

type Host = Awaited<ReturnType<typeof host>>;

async function sceneOn(h: Host, mode: PermissionMode = "full-access") {
  const peer = await connect();
  const session = await startSession(peer, "fake", h.project, mode);
  let from = 0;
  const send = (action: string) => {
    from = peer.events.length;
    return peer.client.call("sessions.send", { session, text: "tools-forge-" + action });
  };
  const finish = () => waitForState(peer, session, "done", from);
  const result = (name: string) => h.sink.ended(name).at(-1)?.outcome;
  const get = async () => (await peer.client.call("pullRequests.get", { session })).pullRequest;
  return { ...h, peer, session, send, finish, result, get };
}

function forgetEarlierScenes({ gh, replies, sink, run }: Host) {
  gh.answer(none, replies);
  for (const file of ["calls", "release"])
    rmSync(join(gh.env.GH_CONFIG_DIR, file), { force: true });
  sink.messages.length = 0;
  run("switch", "topic");
  for (const branch of run("branch", "--format=%(refname:short)").split("\n"))
    if (branch !== "main" && branch !== "topic") run("branch", "-D", branch);
}

async function linkedWithSecret() {
  const h = await sceneOn(await host());
  const { server, peer, session, gh, send, finish, replies } = h;
  const given = "private-test-value-373";
  gh.answer(none, {
    ...replies,
    Pull: detail({ ...pull, title: given }),
    [pulls + "/42"]: { json: { ...linked, title: given } },
    "repos/acme/widget/issues/7": {
      json: { number: 7, title: "Rotate " + given, html_url: null, state: "open" },
    },
    Watch: watchState([], { title: given }),
  });
  await send("private");
  const [request] = await waitForOpenRequests(peer, session);
  await peer.client.call("sessions.answer", {
    session,
    request: request!.request,
    answer: { kind: "secret", value: given },
  });
  await finish();
  await vi.waitFor(
    () =>
      expect(server.stdout() + server.stderr()).toMatch(
        /pullRequests\.refresh on session \S+ \(turn\) ended with ok/,
      ),
    { timeout: 15000 },
  );
  const links = () => peer.client.call("links.list", { session });
  const expectNoFileWithGiven = () => {
    for (const file of readdirSync(dataDir, { recursive: true, withFileTypes: true })) {
      expect(file.name.includes(given)).toBe(false);
      if (file.isFile())
        expect(readFileSync(join(file.parentPath, file.name)).includes(given)).toBe(false);
    }
  };
  return { ...h, given, links, expectNoFileWithGiven };
}

describe("on one server", () => {
  useSessionServers("all");

  let shared: Host;
  beforeAll(async () => {
    shared = await host();
  });
  afterAll(() => shared.sink.close());

  async function scene() {
    forgetEarlierScenes(shared);
    const h = await sceneOn(shared);
    onTestFinished(async () => {
      const { client } = h.peer;
      await client.call("pullRequests.refresh", { session: h.session }).catch(() => {});
      await client.call("sessions.archive", { session: h.session, archived: true });
    });
    return h;
  }

  test("a full access agent cannot approve the held run a person can start", async () => {
    const { gh, peer, replies, session, send, finish, result } = await scene();
    const fork = { full_name: "bay/widget" };
    const approve = runPath + "/approve";
    gh.answer(none, {
      ...replies,
      ...runDetail,
      [open()]: { json: [linked] },
      [path + "/commits/" + sha + "/check-runs?per_page=100&page=1"]: {
        json: {
          total_count: 1,
          check_runs: [{ name: "Build", status: "completed", conclusion: "action_required" }],
        },
      },
      [runPath]: { json: { ...run, conclusion: "action_required", head_repository: fork } },
      [pulls + "/42"]: {
        json: {
          ...linked,
          user: { login: "bay" },
          head: { ...linked.head, repo: fork },
          changed_files: 0,
        },
      },
      ["POST " + approve]: { status: 201, json: {} },
    });
    const { client } = peer;
    await client.call("pullRequests.refresh", { session });
    await send("approval");
    await finish();
    expect(result("ci_logs")).toContain("needs-action");
    expect(result("ci_approve")).toMatch(/^(failed|tool error):/);
    expect(changes(gh)).toEqual([]);
    const params = { target: { session }, run: "97" };
    const shown = await client.call("forge.run", params);
    expect(shown.run.approval?.fork).toBe("bay/widget");
    await client.call("forge.approveRun", {
      ...params,
      repository,
      login,
      headCommit: shown.run.headCommit,
    });
    expect(changes(gh)).toEqual([{ method: "POST", endpoint: approve, body: null }]);
    expect((await client.call("links.list", { session })).pulls[0]).toMatchObject({
      checks: { held: 1 },
      urgency: "attention",
    });
  });

  test("the full access watch tool requires a person", async () => {
    const { gh, peer, replies, session, send, finish } = await scene();
    gh.answer(none, { ...replies, [open()]: { json: [linked] }, Watch: watchState() });
    await peer.client.call("pullRequests.refresh", { session });
    await send("watch");
    const [request] = await waitForOpenRequests(peer, session);
    await waitForState(peer, session, "needs-you");
    expect(request!.details).toMatchObject({
      kind: "approval",
      title: "Watch PR #42?",
      reason: null,
      subject: { kind: "tool", name: "pull_request_watch" },
      choices: [{ allows: true }, { allows: false }],
    });
    expect(JSON.stringify(request)).not.toContain("personOnly");
    await peer.client.call("sessions.answer", {
      session,
      request: request!.request,
      answer: { kind: "approval", choice: "watch" },
    });
    await finish();
    const { watch } = await peer.client.call("pullRequests.get", { session });
    expect(watch).toMatchObject({ state: "on", by: "agent" });
  });
  test.each(["merge", "deny", "head", "lost"])(
    "a full access merge waits for one decision on this head (%s)",
    async (action) => {
      const { peer, server, session, gh, replies, send, finish, result } = await scene();
      await send("merge");
      const [request] = await waitForOpenRequests(peer, session);
      await waitForState(peer, session, "needs-you");
      expect(changes(gh)).toEqual([]);
      expect(request!.details).toMatchObject({
        kind: "approval",
        title: "Merge PR #42?",
        reason: null,
        choices: [
          { id: "merge", label: "Merge", allows: true },
          { id: "do-not-merge", label: "Do not merge", allows: false },
        ],
        subject: { kind: "tool", name: "pull_request_merge" },
      });
      const details = request!.details;
      if (details.kind !== "approval" || details.subject.kind !== "tool")
        throw Error("missing preview");
      expect(details.subject.input).toContain("\\u202e");
      expect(JSON.parse(details.subject.input!)).toEqual({
        repository,
        login,
        number: 42,
        title: "Fix\u202e***",
        base: "main",
        method: "squash",
        headCommit: sha,
      });
      expect(JSON.stringify(request)).not.toContain("personOnly");
      const answer = () =>
        peer.client.call("sessions.answer", {
          session,
          request: request!.request,
          answer: { kind: "approval", choice: action === "deny" ? "do-not-merge" : "merge" },
        });
      if (action === "head")
        gh.answer(none, {
          ...replies,
          PullTarget: repo({
            nameWithOwner: "acme/widget",
            issueOrPullRequest: { ...target, headRefOid: "b".repeat(40) },
          }),
        });
      if (action === "lost")
        gh.answer(none, { ...replies, [mergePath]: { status: 502, code: 1, stderr: token } });
      const results = await Promise.allSettled([answer(), answer()]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      await finish();
      const output = result("pull_request_merge");
      if (action === "merge" || action === "lost") {
        expect(changes(gh)).toEqual([
          { method: "PUT", endpoint: mergePath.slice(4), body: { sha, merge_method: "squash" } },
        ]);
        expect(output).toContain(action === "merge" ? '"merged":true' : "may have happened");
      } else {
        expect(changes(gh)).toEqual([]);
        expect(output).toContain(
          action === "deny" ? "denied: The person did not allow this merge." : "forge_conflict:",
        );
      }
      expect(
        JSON.stringify([
          output,
          await timeline(peer, session),
          server.stdout(),
          server.stderr(),
        ]).includes(token),
      ).toBe(false);
    },
  );

  test("one review, exact replacements, duplicate, both creation warnings, footers and failed jobs", async () => {
    const { gh, send, finish, result, replies, peer, session } = await scene();
    gh.answer(none, { ...replies, ["POST " + other + "/sub_issues"]: { status: 403, code: 1 } });
    await send("write");
    await finish();
    const posted = changes(gh);
    expect(result("issue_create")).toContain("metadataFailed");
    expect(result("issue_create")).toContain("parentFailed");
    expect(result("issue_comment")).toContain('"id"');
    expect(result("issue_update")).toContain(
      '"applied":["title","body","labels","assignees","milestone","state"]',
    );
    expect(result("pull_request_review")).toContain('"state":"approved"');
    expect(result("ci_rerun")).toContain('"run":"97"');
    expect(posted.map((c) => c.body)).toMatchObject([
      { title: "Report", body: "", labels: [], assignees: [], milestone: null },
      { sub_issue_id: restIssue.id },
      { variables: { input: { body: "Report\n\n" + forgeCommentFooter } } },
      { title: "Edited", body: "" },
      { labels: ["bug"] },
      { assignees: ["wave"] },
      { milestone: 4 },
      { state: "closed", state_reason: "duplicate", duplicate_issue_id: 512 },
      {
        commit_id: sha,
        event: "APPROVE",
        body: forgeCommentFooter,
        comments: [
          { body: "Review\n\n" + forgeCommentFooter, path: "src/a", line: 2, start_line: 1 },
        ],
      },
      null,
    ]);
    expect(posted.at(-1)?.endpoint).toMatch(/rerun-failed-jobs$/);
    expect((await peer.client.call("links.list", { session })).issues).toMatchObject([
      { title: restIssue.title, linkedBy: "created" },
    ]);
  });

  test("an agent links an issue by address and unlinks a watched pull request, which says so", async () => {
    const { gh, peer, session, send, finish, result, replies, get } = await scene();
    gh.answer(none, {
      ...replies,
      [open()]: { json: [linked] },
      [pulls + "/42"]: { json: linked },
      "repos/acme/widget/issues/7": {
        json: { number: 7, title: "Login expires", html_url: null, state: "open" },
      },
      Watch: watchState(),
    });
    await peer.client.call("pullRequests.refresh", { session });
    await peer.client.call("pullRequests.watch", {
      session,
      repository: { ...repository, forge: "github" },
      number: 42,
      on: true,
    });
    await send("unlink");
    await finish();
    expect(result("issue_link")).toContain('"title":"Login expires"');
    expect(result("pull_request_unlink")).toContain("not_found:");
    expect(await get()).toBeNull();
    expect(await peer.client.call("links.list", { session })).toMatchObject({
      pulls: [],
      issues: [{ number: 7, linkedBy: "tool" }],
    });
    expect(await timeline(peer, session)).toContainEqual(
      expect.objectContaining({ text: "Stopped watching #42: the agent unlinked it." }),
    );
    expect(changes(gh)).toEqual([]);
  });

  test.each(["create", "changed"])("branch links without publishing (%s)", async (action) => {
    const { gh, replies, send, finish, result, get, run, remote } = await scene();
    if (action === "changed")
      gh.answer(none, {
        ...replies,
        ["POST " + pulls]: { status: 201, json: linked, wait: "file" },
      });
    await send("create");
    if (action === "changed") {
      await vi.waitFor(() => expect(changes(gh)).toHaveLength(1), { timeout: 15000 });
      run("switch", "-c", "changed");
      gh.release();
    }
    await finish();
    expect(remote("branch", "--list")).toBe("");
    const output = result("pull_request_create");
    if (action === "create") {
      expect(output).toContain('"created":true');
      expect(await get()).toMatchObject({ number: 42, linkedBy: "branch" });
      await vi.waitFor(() => expect(gh.items().length > 0).toBe(true), { timeout: 10000 });
    } else {
      expect(output).toContain("accepted");
      expect(await get()).toBeNull();
    }
    expect(changes(gh)).toHaveLength(1);
  });

  test("an explicit link adds to a pending lookup, and both are read again by number", async () => {
    const { gh, peer, session, send, finish, result, replies, run, get } = await scene();
    const refresh = () => peer.client.call("pullRequests.refresh", { session, force: true });
    const linkedNumbers = async () =>
      (await peer.client.call("links.list", { session })).pulls
        .map(({ number }) => number)
        .toSorted((a, b) => a - b);
    const branchPull = { ...linked, number: 71 };
    const other = { ...linked, head: { ...linked.head, ref: "other" } };
    gh.answer(none, {
      ...replies,
      [open()]: { json: [branchPull], wait: "file" },
      [pulls + "/42"]: { json: other },
      [pulls + "/71"]: { json: branchPull },
    });
    const pending = refresh();
    await gh.waitFor(1);
    await send("link");
    await finish();
    expect(result("pull_request_link")).toContain('"linkedBy":"tool"');
    expect(await get()).toMatchObject({ number: 42, linkedBy: "tool" });
    gh.release();
    expect((await pending).pullRequest).toMatchObject({ number: 71, linkedBy: "branch" });
    expect(await linkedNumbers()).toEqual([42, 71]);
    run("switch", "-c", "elsewhere");
    const found = { ...linked, number: 72, head: { ...linked.head, ref: "elsewhere" } };
    const later = {
      ...replies,
      [open("elsewhere")]: { json: [found] },
      [pulls + "/42"]: { json: { ...other, state: "closed" } },
      [pulls + "/71"]: { json: branchPull },
      [pulls + "/72"]: { json: found },
    };
    gh.answer(none, later);
    expect((await refresh()).pullRequest).toMatchObject({ number: 72, linkedBy: "branch" });
    expect(await linkedNumbers()).toEqual([42, 71, 72]);
    const from = peer.events.length;
    await refresh();
    expect(peer.events.slice(from).filter((event) => event.name === "directory.changed")).toEqual(
      [],
    );
  });
});

describe("with a given secret in every title", () => {
  useSessionServers("all");

  let linkedScene: Awaited<ReturnType<typeof linkedWithSecret>>;
  beforeAll(async () => {
    linkedScene = await linkedWithSecret();
  });
  afterAll(() => linkedScene.sink.close());

  test("given secrets stay out of writes, the link, the timeline, storage and logs", async () => {
    const { server, peer, session, gh, given, result, get, expectNoFileWithGiven } = linkedScene;
    expect(changes(gh)).toEqual([]);
    expect(result("pull_request_link")).toContain("[secret]");
    expect((await get())?.title).toBe("[secret]");
    const items = await timeline(peer, session);
    expect(
      JSON.stringify([gh.calls(), items, server.stdout(), server.stderr()]).includes(given),
    ).toBe(false);
    expectNoFileWithGiven();
  });

  test("a forced refresh keeps a linked title clean and reports no change", async () => {
    const { peer, session, get } = linkedScene;
    const from = peer.events.length;
    const before = (await get())!;
    await peer.client.call("pullRequests.refresh", { session, force: true });
    const after = (await get())!;
    expect(after.checkedAt).toBeGreaterThan(before.checkedAt);
    expect(after.title).toBe("[secret]");
    expect(peer.events.slice(from).filter((event) => event.name === "directory.changed")).toEqual(
      [],
    );
  });

  test("a linked issue has a clean title when it is linked and when it is read again", async () => {
    const { peer, session, links, result } = linkedScene;
    expect(result("issue_link")).toContain('"title":"Rotate [secret]"');
    const [before] = (await links()).issues;
    expect(before).toMatchObject({ number: 7, title: "Rotate [secret]" });
    await peer.client.call("links.refresh", { session, force: true });
    const [after] = (await links()).issues;
    expect(after!.checkedAt).toBeGreaterThan(before!.checkedAt);
    expect(after!.title).toBe("Rotate [secret]");
  });

  test("a watch keeps the title of its pull request clean", async () => {
    const { peer, session, get } = linkedScene;
    const { checkedAt } = (await get())!;
    await peer.client.call("pullRequests.watch", {
      session,
      repository: { ...repository, forge: "github" },
      number: 42,
      on: true,
    });
    await vi.waitFor(async () => expect((await get())!.checkedAt).toBeGreaterThan(checkedAt), {
      timeout: 15000,
    });
    expect((await get())!.title).toBe("[secret]");
  });

  test("a stopped server left the given secret in no file, log or call to the forge", async () => {
    const { server, gh, given, expectNoFileWithGiven } = linkedScene;
    await stop(server);
    expect(JSON.stringify([gh.calls(), server.stdout(), server.stderr()]).includes(given)).toBe(
      false,
    );
    expectNoFileWithGiven();
  });
});

describe("on a server of its own", () => {
  useSessionServers();

  async function scene(mode: PermissionMode = "full-access") {
    const h = await sceneOn(await host(), mode);
    onTestFinished(() => h.sink.close());
    return h;
  }

  async function pushing(mode: PermissionMode = "ask", script = "exit 0") {
    const h = await scene(mode);
    const hook = join(folder, ".git/hooks/pre-push");
    const record = join(root, "ran");
    const install = (body: string) =>
      writeFileSync(hook, "#!/bin/sh\necho push >> '" + record + "'\n" + body + "\n", {
        mode: 0o755,
      });
    if (script) install(script);
    const runs = () => (existsSync(record) ? readFileSync(record, "utf8") : "");
    const answer = (request: string, choice = "allow") =>
      h.peer.client.call("sessions.answer", {
        session: h.session,
        request,
        answer: { kind: "approval", choice },
      });
    const ask = async () => {
      await h.send("push");
      const [item] = await waitForOpenRequests(h.peer, h.session);
      return item!;
    };
    return { ...h, hook, runs, install, answer, ask };
  }

  test("push waits for a fresh answer each time and sends only the committed head", async () => {
    const { hook, runs, ask, answer, finish, run, remote, gh, result, peer, session } =
      await pushing();
    writeFileSync(join(folder, "a"), "staged");
    run("add", "a");
    writeFileSync(join(folder, "b"), "unstaged");
    const commit = run("rev-parse", "HEAD");
    const first = await ask();
    expect(first.details).toMatchObject({
      kind: "approval",
      title: "Run repository scripts before pushing?",
      reason: expect.stringContaining("this push only"),
      subject: { kind: "tool", name: "pull_request_create" },
    });
    if (first.details.kind !== "approval" || first.details.subject.kind !== "tool")
      throw Error("missing preview");
    expect(JSON.parse(first.details.subject.input!)).toEqual({
      branch: "topic",
      remote: "origin",
      hooks: [hook],
    });
    expect(runs()).toBe("");
    expect(remote("branch", "--list")).toBe("");
    expect(changes(gh)).toEqual([]);
    await peer.client.call("git.unstage", { target: { session }, paths: ["a"] });
    await peer.client.call("git.stage", { target: { session }, paths: ["a"] });
    await answer(first.request);
    await finish();
    expect(runs()).toBe("push\n");
    expect(remote("rev-parse", "refs/heads/topic")).toBe(commit);
    expect(run("diff", "--cached", "--name-only")).toBe("a");
    expect(run("diff", "--name-only")).toBe("b");
    expect(result("pull_request_create")).toContain('"created":true');
    const second = await ask();
    expect(second.request).not.toBe(first.request);
    await answer(second.request, "deny");
    await finish();
    expect(result("pull_request_create")).toContain("not_allowed:");
    expect(runs()).toBe("push\n");
    expect(changes(gh)).toHaveLength(1);
  });

  test.each(["deny", "stop", "checkout", "branch", "commit", "hook", "path", "destination"])(
    "a pending push stops on %s",
    async (action) => {
      const { runs, ask, answer, finish, run, remote, gh, result, install, peer, session } =
        await pushing("accept-edits");
      const { request } = await ask();
      if (action === "stop") {
        await peer.client.call("sessions.stop", { session });
        await waitForState(peer, session, "stopped");
        expect(await timeline(peer, session)).toContainEqual(
          expect.objectContaining({ request, outcome: "cancelled" }),
        );
      } else {
        if (action === "checkout") {
          const previous = join(root, "previous");
          renameSync(folder, previous);
          cpSync(previous, folder, { recursive: true });
        }
        if (action === "branch") run("switch", "-c", "different");
        if (action === "commit") run("commit", "--allow-empty", "-m", "Another commit");
        if (action === "hook") install("exit 1");
        if (action === "path") run("config", "core.hooksPath", "elsewhere");
        if (action === "destination")
          run("remote", "set-url", "--push", "origin", "ssh://git@github.com/acme/widget.git");
        await answer(request, action === "deny" ? "deny" : "allow");
        await finish();
        expect(result("pull_request_create")).toContain(
          action === "deny" ? "not_allowed:" : "forge_conflict:",
        );
      }
      expect(runs()).toBe("");
      expect(remote("branch", "--list")).toBe("");
      expect(changes(gh)).toEqual([]);
    },
  );

  test("a file approval cannot cover a configured command enabled while waiting", async ({
    skip,
  }) => {
    const { env, run, ask, answer, finish, result, runs, remote, gh } = await pushing();
    run("config", "hook.check.command", "exit 1");
    run("config", "hook.check.event", "pre-push");
    if (gitExitCode(env, folder, "hook", "list", "pre-push") !== 0) skip();
    run("config", "hook.check.enabled", "false");
    const { request } = await ask();
    run("config", "hook.check.enabled", "true");
    await answer(request);
    await finish();
    expect(result("pull_request_create")).toContain("forge_conflict:");
    expect(runs()).toBe("");
    expect(remote("branch", "--list")).toBe("");
    expect(changes(gh)).toEqual([]);
  });

  test("one approval cannot cover multiple push destinations", async () => {
    const { runs, run, remote, gh, result, send, finish } = await pushing();
    run("config", "--add", "remote.origin.pushurl", "git@github.com:acme/widget.git");
    run("config", "--add", "remote.origin.pushurl", "git@github.com:acme/other.git");
    await send("push");
    await finish();
    expect(result("pull_request_create")).toContain("single push destination");
    expect(runs()).toBe("");
    expect(remote("branch", "--list")).toBe("");
    expect(changes(gh)).toEqual([]);
  });

  test.each(["full-access", "inactive", "busy", "failure", "forge", "inspection"])(
    "push and pull request outcome for %s",
    async (action) => {
      const { runs, remote, gh, replies, result, send, finish, run, peer, session } = await pushing(
        action === "full-access" || action === "failure" ? "full-access" : "ask",
        action === "failure"
          ? "exit 1"
          : action === "inactive" || action === "forge"
            ? ""
            : "exit 0",
      );
      if (action === "forge")
        gh.answer(none, { ...replies, ["POST " + pulls]: { status: 502, code: 1 } });
      if (action === "inspection") run("config", "core.hooksPath", "bad\npath");
      await send(action === "busy" ? "push-busy" : "push");
      await finish();
      const output = result("pull_request_create");
      expect(runs()).toBe(["failure", "full-access"].includes(action) ? "push\n" : "");
      if (action === "failure" || action === "busy" || action === "inspection") {
        expect(output).toContain(
          action === "failure"
            ? "hook_failed:"
            : action === "busy"
              ? "Could not get approval"
              : "Cannot inspect",
        );
        expect(remote("branch", "--list")).toBe("");
        expect(changes(gh)).toEqual([]);
      } else {
        expect(remote("rev-parse", "refs/heads/topic")).toBe(run("rev-parse", "HEAD"));
        expect(output).toContain(action === "forge" ? "branch was pushed" : '"created":true');
        expect((await timeline(peer, session)).some((item) => item.kind === "request")).toBe(false);
      }
    },
  );

  test("merge checks the branch after the last account lookup", async () => {
    const { peer, session, gh, replies, send, finish, result, get, run } = await scene();
    gh.answer(none, {
      ...replies,
      user: [account, account, account, { ...account, wait: "file" }],
    });
    await send("merge");
    const [request] = await waitForOpenRequests(peer, session);
    await peer.client.call("sessions.answer", {
      session,
      request: request!.request,
      answer: { kind: "approval", choice: "merge" },
    });
    await vi.waitFor(() => expect(gh.api().filter((c) => c.args[1] === "user")).toHaveLength(4), {
      timeout: 15000,
    });
    run("switch", "-c", "after-account");
    gh.release();
    await finish();
    expect(changes(gh)).toEqual([]);
    expect(await get()).toBeNull();
    expect(result("pull_request_merge")).toContain("forge_conflict:");
  });

  test("approval stays with its original checkout after the folder is replaced", async () => {
    const { peer, session, gh, send, finish, result } = await scene();
    await send("merge");
    const [request] = await waitForOpenRequests(peer, session);
    const moved = join(root, "before");
    renameSync(folder, moved);
    cpSync(moved, folder, { recursive: true });
    await peer.client.call("sessions.answer", {
      session,
      request: request!.request,
      answer: { kind: "approval", choice: "merge" },
    });
    await finish();
    expect(changes(gh)).toEqual([]);
    expect(result("pull_request_merge")).toContain("forge_conflict:");
  });
});

import { renameSync, cpSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { forgeCommentFooter } from "@whaleshark/protocol";
import { expect, test, vi, onTestFinished } from "vite-plus/test";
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
import { token } from "../forge-test-support.ts";
import {
  prepare,
  none,
  sha,
  pulls,
  pull as linked,
  open,
  closed as closedLookup,
} from "../pull-request-test-support.ts";
import {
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

useSessionServers();
vi.setConfig({ testTimeout: 60000 });

async function scene() {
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
  onTestFinished(() => sink.close());
  const server = await start("sessions", {
    ...h.env,
    [sinkVariable]: sink.path,
    WHALESHARK_TERMINAL_HOST: "detached",
  });
  const peer = await connect();
  const session = await startSession(peer, "fake", undefined, "full-access");
  let from = 0;
  const send = (action: string) => {
    from = peer.events.length;
    return peer.client.call("sessions.send", { session, text: "tools-forge-" + action });
  };
  const finish = () => waitForState(peer, session, "done", from);
  const result = (name: string) => sink.ended(name).at(-1)?.outcome;
  const get = async () => (await peer.client.call("pullRequests.get", { session })).pullRequest;
  return { ...h, server, replies, peer, session, send, finish, result, get };
}

test.each(["watch", "keep"])("the full access watch tool requires a person: %s", async (choice) => {
  const { gh, peer, replies, session, send, finish, result } = await scene();
  gh.answer(none, { ...replies, [open()]: { json: [linked] }, Watch: watchState() });
  await peer.client.call("pullRequests.refresh", { session });
  const on = choice === "watch";
  if (!on)
    await peer.client.call("pullRequests.watch", { session, repository, number: 42, on: true });
  await send(on ? "watch" : "unwatch");
  const [request] = await waitForOpenRequests(peer, session);
  await waitForState(peer, session, "needs-you");
  expect(request!.details).toMatchObject({
    kind: "approval",
    title: (on ? "Watch" : "Stop watching") + " pull request #42?",
    reason: null,
    subject: { kind: "tool", name: "pull_request_watch" },
    choices: [{ allows: true }, { allows: false }],
  });
  expect(JSON.stringify(request)).not.toContain("personOnly");
  await peer.client.call("sessions.answer", {
    session,
    request: request!.request,
    answer: { kind: "approval", choice },
  });
  await finish();
  if (choice === "keep") expect(result("pull_request_watch")).toContain("denied:");
  const { watch } = await peer.client.call("pullRequests.get", { session });
  expect(watch).toMatchObject({ state: "on", by: on ? "agent" : "person" });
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
      title: "Merge pull request #42?",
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
  const { gh, send, finish, result, replies } = await scene();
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
    await vi.waitFor(
      () => expect(gh.api().some((call) => call.args[1] === pulls + "/42")).toBe(true),
      { timeout: 10000 },
    );
  } else {
    expect(output).toContain("accepted");
    expect(await get()).toBeNull();
  }
  expect(changes(gh)).toHaveLength(1);
});

test("an explicit link replaces a pending lookup, refreshes by number and survives later misses", async () => {
  const { gh, peer, session, send, finish, result, replies, run, get } = await scene();
  const refresh = () => peer.client.call("pullRequests.refresh", { session, force: true });
  gh.answer(none, {
    ...replies,
    [open()]: { json: [{ ...linked, number: 71 }], wait: "file" },
    [pulls + "/42"]: { code: 1, status: 404 },
  });
  const pending = refresh();
  await gh.waitFor(1);
  await send("link");
  await finish();
  expect(result("pull_request_link")).toContain('"linkedBy":"tool"');
  gh.release();
  expect((await pending).pullRequest?.number).toBe(42);
  await vi.waitFor(
    () => expect(gh.api().some((call) => call.args[1] === pulls + "/42")).toBe(true),
    { timeout: 10000 },
  );
  expect(await get()).toMatchObject({ number: 42, linkedBy: "tool" });
  run("switch", "-c", "elsewhere");
  const closed = { ...linked, state: "closed" };
  gh.answer(none, { ...replies, [pulls + "/42"]: { json: closed } });
  expect((await refresh()).pullRequest).toMatchObject({ state: "closed", number: 42 });
  gh.answer(none, {
    ...replies,
    [open("elsewhere")]: { json: [] },
    [closedLookup("elsewhere")]: {
      json: [],
    },
  });
  expect((await refresh()).pullRequest).toMatchObject({ number: 42 });
  gh.answer(none, {
    ...replies,
    [open("elsewhere")]: {
      json: [{ ...linked, number: 72, head: { ...linked.head, ref: "elsewhere" } }],
    },
  });
  expect((await refresh()).pullRequest).toMatchObject({ number: 72, linkedBy: "branch" });
  const from = peer.events.length;
  gh.answer(none, {
    ...replies,
    [pulls + "/72"]: {
      json: { ...linked, number: 72, head: { ...linked.head, ref: "elsewhere" } },
    },
  });
  await refresh();
  expect(peer.events.slice(from).filter((event) => event.name === "directory.changed")).toEqual([]);
});

test("given secrets stay out of writes, the link, its forced refresh, the timeline, storage and logs", async () => {
  const { server, peer, session, gh, send, finish, replies, result, get } = await scene();
  const given = "private-test-value-373";
  gh.answer(none, {
    ...replies,
    Pull: detail({ ...pull, title: given }),
    [pulls + "/42"]: { json: { ...linked, title: given } },
  });
  await send("private");
  const [request] = await waitForOpenRequests(peer, session);
  await peer.client.call("sessions.answer", {
    session,
    request: request!.request,
    answer: { kind: "secret", value: given },
  });
  await finish();
  await server.waitForLog(/pullRequests.refresh .*\(force\) ended with ok/);
  expect(changes(gh)).toEqual([]);
  expect(result("pull_request_link")).toContain("[secret]");
  expect((await get())?.title).toBe("[secret]");
  const items = await timeline(peer, session);
  await stop(server);
  expect(
    JSON.stringify([gh.calls(), items, server.stdout(), server.stderr()]).includes(given),
  ).toBe(false);
  for (const file of readdirSync(dataDir, { recursive: true, withFileTypes: true })) {
    expect(file.name.includes(given)).toBe(false);
    if (file.isFile())
      expect(readFileSync(join(file.parentPath, file.name)).includes(given)).toBe(false);
  }
});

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

test("the number refresh and link scrub before cutting a title", async () => {
  const { server, peer, session, gh, send, finish, replies, result, get } = await scene();
  const given = "private-test-value-373";
  const prefix = "x".repeat(282);
  const title = prefix + given;
  gh.answer(none, {
    ...replies,
    Pull: detail({ ...pull, title }),
    [pulls + "/42"]: { json: { ...linked, title } },
    [open()]: { json: [{ ...linked, number: 71, title }] },
  });
  await send("private");
  const [request] = await waitForOpenRequests(peer, session);
  await peer.client.call("sessions.answer", {
    session,
    request: request!.request,
    answer: { kind: "secret", value: given },
  });
  await finish();
  await server.waitForLog(/pullRequests.refresh .*\(force\) ended with ok/);
  expect(result("pull_request_link")?.includes(prefix + "[secret]")).toBe(true);
  const stored = await get();
  expect(stored?.number).toBe(42);
  expect(stored?.title === prefix + "[secret]").toBe(true);
});

test("creation only links the requested head", async () => {
  const { gh, send, finish, replies, result, get } = await scene();
  gh.answer(none, {
    ...replies,
    ["POST " + pulls]: {
      status: 201,
      json: { ...linked, head: { ...linked.head, ref: "elsewhere" } },
    },
  });
  await send("create");
  await finish();
  expect(result("pull_request_create")).toContain("forge_conflict:");
  expect(await get()).toBeNull();
});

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
import { prepare, none, sha, pulls, pull as linked, open } from "../pull-request-test-support.ts";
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

test("the full access watch tool requires a person", async () => {
  const { gh, peer, replies, session, send, finish } = await scene();
  gh.answer(none, { ...replies, [open()]: { json: [linked] }, Watch: watchState() });
  await peer.client.call("pullRequests.refresh", { session });
  await send("watch");
  const [request] = await waitForOpenRequests(peer, session);
  await waitForState(peer, session, "needs-you");
  expect(request!.details).toMatchObject({
    kind: "approval",
    title: "Watch pull request #42?",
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
  expect(peer.events.slice(from).filter((event) => event.name === "directory.changed")).toEqual([]);
});

async function linkedWithSecret() {
  const h = await scene();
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
  return { ...h, given, links };
}

test("given secrets stay out of writes, the link, the timeline, storage and logs", async () => {
  const { server, peer, session, gh, given, result, get } = await linkedWithSecret();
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

test("a forced refresh keeps a linked title clean and reports no change", async () => {
  const { peer, session, get } = await linkedWithSecret();
  const from = peer.events.length;
  const before = (await get())!;
  await peer.client.call("pullRequests.refresh", { session, force: true });
  const after = (await get())!;
  expect(after.checkedAt).toBeGreaterThan(before.checkedAt);
  expect(after.title).toBe("[secret]");
  expect(peer.events.slice(from).filter((event) => event.name === "directory.changed")).toEqual([]);
});

test("a linked issue has a clean title when it is linked and when it is read again", async () => {
  const { peer, session, links, result } = await linkedWithSecret();
  expect(result("issue_link")).toContain('"title":"Rotate [secret]"');
  const [before] = (await links()).issues;
  expect(before).toMatchObject({ number: 7, title: "Rotate [secret]" });
  await peer.client.call("links.refresh", { session, force: true });
  const [after] = (await links()).issues;
  expect(after!.checkedAt).toBeGreaterThan(before!.checkedAt);
  expect(after!.title).toBe("Rotate [secret]");
});

test("a watch keeps the title of its pull request clean", async () => {
  const { peer, session, get } = await linkedWithSecret();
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

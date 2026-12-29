import { forgeCommentFooter } from "@whaleshark/protocol";
import { beforeAll, expect, test, vi } from "vite-plus/test";
import { answer, repo, date, thread } from "./forge-read-test-support.ts";
import {
  answers,
  changed,
  head,
  line,
  merged,
  path,
  posted,
  reviewed,
  reviewPath,
  target,
} from "./forge-pull-write-test-support.ts";
import { changes, hostile, login, marked, repository } from "./forge-write-test-support.ts";
import { none, open, prepare, pull, sha } from "./pull-request-test-support.ts";
import {
  addProject,
  connect,
  refusal,
  start,
  startSession,
  stop,
  useSessionServers,
} from "./test-session-server.ts";

useSessionServers("all");
vi.setConfig({ testTimeout: 60_000 });

let scene: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => {
  scene = await setup();
});

async function setup() {
  const { gh, env, run, answers: base } = prepare();
  const script = { ...base, ...answers, [open()]: { json: [pull] } };
  const server = await start("sessions", env);
  const peer = await connect();
  const project = await addProject(peer);
  const params = { target: { project }, repository, login, number: 42 };
  return { gh, server, peer, client: peer.client, params, run, script };
}

function fresh() {
  const { gh, script } = scene;
  gh.answer(none, script);
  const calls = gh.api().length;
  const writes = changes(gh).length;
  return {
    ...scene,
    api: () => gh.api().slice(calls),
    changes: () => changes(gh).slice(writes),
  };
}

const graph = (field: string, input: object) => ({
  method: "POST",
  endpoint: "graphql",
  body: { query: expect.stringContaining("mutation " + field), variables: { input } },
});
const pullRequestId = target.id;
const expectedUpdatedAt = Date.parse(date);

test("a revert creates only the new pull request on GitHub", async () => {
  const { gh, client, params, script, changes } = fresh();
  const input = { title: "Undo", body: hostile, draft: true };
  gh.answer(none, {
    ...script,
    PullTarget: repo({
      nameWithOwner: "acme/widget",
      issueOrPullRequest: { ...target, state: "MERGED" },
    }),
    RevertPullRequest: answer({
      revertPullRequest: {
        revertPullRequest: { number: 47, repository: { nameWithOwner: "acme/widget" } },
      },
    }),
  });
  expect(await client.call("forge.revertPullRequest", { ...params, ...input })).toEqual({
    number: 47,
  });
  expect(changes()).toEqual([graph("RevertPullRequest", { pullRequestId, ...input })]);
});

test("comment on the current name, reply, submit all review events and resolve in both directions", async () => {
  const { gh, client, params, script, api, changes } = fresh();
  gh.answer(none, {
    ...script,
    [reviewPath]: ["APPROVED", "COMMENTED", "CHANGES_REQUESTED"].map(reviewed),
  });
  const result = await client.call("forge.lineComment", { ...params, ...line, commit: sha });
  expect(result.comment).toMatchObject({
    id: posted.id,
    body: marked,
    fromApp: true,
    editable: false,
    createdAt: expectedUpdatedAt,
  });
  const inThread = { ...params, thread: thread.id };
  expect(await client.call("forge.reply", { ...inThread, body: marked })).toEqual(result);
  const newLine = { path: line.path, side: "new" as const, line: 12, body: marked };
  const comments = Array.from({ length: 50 }, (_, i) => (i % 2 ? line : newLine));
  for (const [event, state] of [
    ["approve", "approved"],
    ["comment", "commented"],
    ["request-changes", "changes-requested"],
  ] as const) {
    const review = await client.call("forge.review", {
      ...params,
      event,
      commit: sha,
      body: event === "approve" ? "" : marked,
      comments: event === "request-changes" ? comments : [],
    });
    expect(review).toEqual({ review: { state, submittedAt: expectedUpdatedAt } });
  }
  for (const resolved of [true, true, false])
    expect(await client.call("forge.resolveThread", { ...inThread, resolved })).toEqual({
      thread: { id: thread.id, resolved },
    });
  const range = {
    path: line.path,
    side: "LEFT",
    line: 7,
    start_line: 3,
    start_side: "LEFT",
    body: marked,
  };
  const single = { path: line.path, side: "RIGHT", line: 12, body: marked };
  const review = (event: string, body: string, comments: object[] = []) => ({
    method: "POST",
    endpoint: path + "/reviews",
    body: { event, body, comments, commit_id: sha },
  });
  expect(changes()).toEqual([
    { method: "POST", endpoint: path + "/comments", body: { ...range, commit_id: sha } },
    graph("AddPullRequestReviewThreadReply", {
      pullRequestReviewThreadId: thread.id,
      body: marked,
    }),
    review("APPROVE", forgeCommentFooter),
    review("COMMENT", marked),
    review(
      "REQUEST_CHANGES",
      marked,
      comments.map((_, i) => (i % 2 ? range : single)),
    ),
    ...["Resolve", "Resolve", "Unresolve"].map((prefix) =>
      graph(prefix + "ReviewThread", { threadId: thread.id }),
    ),
  ]);
  const calls = api();
  expect(calls).toHaveLength(29);
  expect(calls.filter((c) => c.args[1] === "user")).toHaveLength(8);
  expect(
    calls
      .filter((c) => c.input.includes("query ThreadTarget"))
      .map((c) => JSON.parse(c.input).variables),
  ).toEqual(Array(4).fill({ id: thread.id }));
  for (const { args, input } of calls) {
    expect(args.slice(2, 5)).toEqual(["--hostname", "github.com", "--include"]);
    if (input) expect(args.slice(-2)).toEqual(["--input", "-"]);
  }
  for (const text of [sha, line.path, hostile, login, marked])
    expect(calls.some((c) => c.args.join(" ").includes(text))).toBe(false);
});

test("a merge confirmation binds the base across the connection", async () => {
  const { client, params, changes } = fresh();
  const merge = client.call("forge.merge", {
    ...params,
    ...head,
    method: "merge",
    expectedBase: "develop",
  });
  expect((await refusal(merge)).code).toBe("forge_conflict");
  expect(changes()).toEqual([]);
});

test("send only selected edit, state and merge fields and confirm the returned settings", async () => {
  const { gh, client, params, script, api, changes } = fresh();
  gh.answer(none, {
    ...script,
    UpdatePullRequest: [
      answers.UpdatePullRequest,
      answers.UpdatePullRequest,
      changed("updatePullRequest", { state: "CLOSED" }),
      changed("updatePullRequest", { state: "OPEN" }),
    ],
  });
  const edit = { ...params, expectedUpdatedAt };
  expect(
    (await client.call("forge.editPullRequest", { ...edit, title: "  Title  " })).pullRequest,
  ).toMatchObject({
    title: "Updated",
    number: 42,
    sessions: [],
    checks: { summary: "failed" },
    mergeable: "unknown",
  });
  await client.call("forge.editPullRequest", { ...edit, body: "" });
  for (const draft of [true, false])
    expect((await client.call("forge.setDraft", { ...params, draft })).pullRequest.state).toBe(
      draft ? "draft" : "open",
    );
  for (const state of ["closed", "open"] as const)
    expect(
      (await client.call("forge.setPullRequestState", { ...params, state })).pullRequest.state,
    ).toBe(state);
  expect(await client.call("forge.updateBranch", { ...params, ...head })).toEqual({
    accepted: true,
  });
  const squash = { ...params, ...head, method: "squash" as const };
  expect(await client.call("forge.setAutoMerge", { ...squash, enabled: true })).toEqual({
    autoMerge: { enabled: true, method: "squash" },
  });
  expect(await client.call("forge.setAutoMerge", { ...params, enabled: false })).toEqual({
    autoMerge: { enabled: false, method: null },
  });
  expect(
    await client.call("forge.merge", { ...squash, title: "  Squashed  ", message: hostile }),
  ).toEqual({ merged: true, commit: merged.json.sha });
  expect(changes()).toEqual([
    graph("UpdatePullRequest", { pullRequestId, title: "Title" }),
    graph("UpdatePullRequest", { pullRequestId, body: "" }),
    graph("ConvertPullRequestToDraft", { pullRequestId }),
    graph("MarkPullRequestReadyForReview", { pullRequestId }),
    graph("UpdatePullRequest", { pullRequestId, state: "CLOSED" }),
    graph("UpdatePullRequest", { pullRequestId, state: "OPEN" }),
    { method: "PUT", endpoint: path + "/update-branch", body: { expected_head_sha: sha } },
    graph("EnablePullRequestAutoMerge", {
      pullRequestId,
      expectedHeadOid: sha,
      mergeMethod: "SQUASH",
    }),
    graph("DisablePullRequestAutoMerge", { pullRequestId }),
    {
      method: "PUT",
      endpoint: path + "/merge",
      body: { sha, merge_method: "squash", commit_title: "Squashed", commit_message: hostile },
    },
  ]);
  expect(api()).toHaveLength(30);
});

test("the setting for agent credit reaches the merges of every app at once", async () => {
  const { gh, client, params, script, changes } = fresh();
  const credit = "Co-authored-by: Codex <noreply@openai.com>";
  gh.answer(none, {
    ...script,
    MergeText: repo({
      nameWithOwner: "acme/widget",
      pullRequest: {
        id: target.id,
        title: "Title",
        viewerMergeBodyText: "Count again\n\n" + credit,
      },
    }),
  });
  const squash = { ...params, ...head, method: "squash" as const };
  for (const dropAgentCredit of [true, false]) {
    await client.call("settings.update", { dropAgentCredit });
    await client.call("forge.merge", squash);
  }
  const body = { sha, merge_method: "squash" };
  expect(changes().map((change) => change.body)).toEqual([
    { ...body, commit_message: "Count again" },
    body,
  ]);
});

test("ask people and teams together and take back just one request", async () => {
  const { client, gh, script, params, changes } = fresh();
  const endpoint = path + "/requested_reviewers";
  const json = { url: "https://api.github.com/" + path, number: 42 };
  gh.answer(none, {
    ...script,
    ["POST " + endpoint]: { status: 201, json },
    ["DELETE " + endpoint]: { status: 200, json },
  });
  for (const remove of [false, true]) {
    expect(
      await client.call("forge.requestReviews", {
        ...params,
        remove,
        reviewers: remove ? [] : ["sky", "lee"],
        teams: ["web"],
      }),
    ).toEqual({ accepted: true });
  }
  expect(changes()).toEqual([
    { method: "POST", endpoint, body: { reviewers: ["sky", "lee"], team_reviewers: ["web"] } },
    { method: "DELETE", endpoint, body: { reviewers: [], team_reviewers: ["web"] } },
  ]);
});

test("review, resolve and squash refresh both linked directory rows inside the ordinary interval", async () => {
  const { gh, client, peer, params, script } = fresh();
  const sessions: string[] = [];
  for (let i = 0; i < 2; i++) {
    const session = await startSession(peer, "fake", params.target.project);
    sessions.push(session);
    expect((await client.call("pullRequests.refresh", { session })).pullRequest?.number).toBe(42);
  }
  const edit = await client.call("forge.editPullRequest", {
    ...params,
    expectedUpdatedAt,
    body: "",
  });
  expect(edit.pullRequest.sessions.sort()).toEqual(sessions.sort());
  const input = { ...params, target: { session: sessions[0]! } };
  await client.call("forge.review", {
    ...input,
    commit: sha,
    body: "",
    event: "approve",
    comments: [line],
  });
  await client.call("forge.resolveThread", { ...input, thread: thread.id, resolved: true });
  gh.answer(none, { ...script, [path]: { json: { ...pull, state: "closed", merged_at: date } } });
  const reads = gh.items().length;
  await client.call("forge.merge", { ...input, ...head, method: "squash" });
  await vi.waitFor(
    () => {
      const updates = peer.events
        .flatMap((e) => (e.name === "directory.changed" ? e.data.entities : []))
        .filter((e) => e.kind === "session" && e.data.pullRequest?.state === "merged");
      expect(updates.map((e) => e.id).sort()).toEqual(sessions);
    },
    { timeout: 10000 },
  );
  expect(gh.items()).toHaveLength(reads + 2);
});

test("invalid or redacted requests cannot start gh, sign-in or destination changes cannot write and no write logs its values", async () => {
  const { gh, client, params, run, server, api } = fresh();
  const redacted = "thread_GHP_ExampleOnly";
  const calls = gh.calls().length;
  for (const reply of [
    client.call("forge.lineComment", { ...params, ...line, line: 1, commit: sha }),
    client.call("forge.reply", { ...params, thread: "?", body: "hey" }),
    client.call("forge.review", {
      ...params,
      event: "approve",
      body: "",
      comments: [line, { ...line, path: "../bad" }],
      commit: sha,
    }),
    client.call("forge.resolveThread", { ...params, thread: "\0", resolved: true }),
    client.call("forge.editPullRequest", { ...params, expectedUpdatedAt }),
    client.call("forge.setDraft", { ...params, number: 0, draft: true }),
    client.call("forge.updateBranch", { ...params, expectedHead: "zz" }),
    client.call("forge.merge", { ...params, ...head, method: "rebase", message: "" }),
    client.call("forge.setAutoMerge", {
      ...params,
      enabled: true,
      expectedHead: "bad",
      method: "merge",
    }),
    client.call("forge.setPullRequestState", { ...params, login: "", state: "open" }),
    client.call("forge.reply", { ...params, thread: redacted, body: "Thanks" }),
    client.call("forge.resolveThread", { ...params, thread: redacted, resolved: true }),
  ].map(refusal))
    expect((await reply).code).toBe("invalid_params");
  expect(gh.calls()).toHaveLength(calls);
  const close = () => client.call("forge.setPullRequestState", { ...params, state: "closed" });
  run("remote", "set-url", "--push", "origin", "git@github.com:elsewhere/widget.git");
  expect((await refusal(close())).code).toBe("forge_conflict");
  expect(gh.calls()).toHaveLength(calls);
  run("remote", "set-url", "--push", "origin", "git@github.com:acme/widget.git");
  gh.answer({ json: { login: "other" } });
  expect((await refusal(close())).code).toBe("forge_conflict");
  gh.answer({ status: 401 });
  expect((await refusal(close())).code).toBe("forge_signed_out");
  expect(api().map((c) => c.args[1])).toEqual(["user", "user"]);
  await stop(server);
  for (const text of [sha, line.path, hostile, login, marked])
    expect((server.stderr() + server.stdout()).includes(text)).toBe(false);
});

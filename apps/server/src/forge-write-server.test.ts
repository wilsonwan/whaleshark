import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { account, author, date, label } from "./forge-read-test-support.ts";
import { detail, path, run as workflow, runPath } from "./forge-runs-test-support.ts";
import { token } from "./forge-test-support.ts";
import {
  answers,
  changes,
  creation,
  hostile,
  issue,
  issues,
  item,
  login,
  marked,
  repository,
  success,
} from "./forge-write-test-support.ts";
import { prepare } from "./pull-request-test-support.ts";
import {
  addProject,
  connect,
  dataDir,
  refusal,
  start,
  startSession,
  stop,
  useSessionServers,
} from "./test-session-server.ts";

useSessionServers();
vi.setConfig({ testTimeout: 60000 });

async function setup() {
  const { gh, env, run } = prepare();
  gh.answer({}, answers);
  const server = await start("sessions", env);
  const peer = await connect();
  const project = await addProject(peer);
  const destination = { target: { project }, repository, login };
  return {
    gh,
    server,
    peer,
    client: peer.client,
    run,
    destination,
    params: { ...destination, number: 42 },
  };
}

test("stale issue replacements stop before writing", async () => {
  const { gh, params, client } = await setup();
  const stale = { ...params, expectedUpdatedAt: 0 };
  for (const result of [
    await refusal(client.call("forge.setLabels", { ...stale, labels: [] })),
    await refusal(client.call("forge.setAssignees", { ...stale, assignees: [] })),
    await refusal(client.call("forge.setMilestone", { ...stale, milestone: null })),
  ])
    expect(result.code).toBe("forge_conflict");
  expect(changes(gh)).toEqual([]);
});

function fork(run: ReturnType<typeof prepare>["run"]) {
  run("remote", "add", "upstream", "git@github.com:acme/widget.git");
  run("config", "branch.topic.remote", "upstream");
  run("remote", "set-url", "origin", "git@github.com:bay/widget.git");
  run("config", "remote.pushDefault", "origin");
}

test.each(["fork", "alias", "missing", "removed", "upstream alias"])(
  "only pull requests can receive comments on the tracked parent (push remote: %s)",
  async (push) => {
    const { gh, run, client, params, server } = await setup();
    fork(run);
    if (push === "alias")
      run("remote", "set-url", "--push", "origin", "git@github-work:bay/widget.git");
    if (push === "missing") run("config", "remote.pushDefault", "missing");
    if (push === "removed" || push === "upstream alias") {
      run("remote", "remove", "origin");
      run("config", "remote.pushDefault", push === "removed" ? "origin" : "upstream");
      if (push === "upstream alias")
        run("remote", "set-url", "--push", "upstream", "git@github-work:bay/widget.git");
    }
    const send = () => client.call("forge.addComment", { ...params, body: hostile });
    gh.answer({}, { ...answers, [item]: { json: { ...issue, pull_request: {} } } });
    await send();
    expect(changes(gh)).toHaveLength(1);
    gh.answer({}, answers);
    expect((await refusal(send())).code).toBe("forge_conflict");
    expect(changes(gh)).toHaveLength(1);
    await stop(server);
  },
);

test("rerunning a pull request check follows the parent while ordinary runs use the fork", async () => {
  const { gh, run, client, destination, server } = await setup();
  fork(run);
  const rerun = { ...destination, run: "97", failedOnly: true };
  expect((await refusal(client.call("forge.rerunRun", rerun))).code).toBe("forge_conflict");
  const check = { ...rerun, pullRequest: 42 };
  await client.call("forge.rerunRun", check);
  expect(changes(gh).map((change) => change.endpoint)).toEqual([runPath + "/rerun-failed-jobs"]);
  gh.answer({}, { ...answers, ...detail });
  const lookup = { target: destination.target, run: "97", pullRequest: 42 };
  expect((await client.call("forge.run", lookup)).repository).toEqual(repository);
  await stop(server);
});

test("a second client can approve the shown fork run of a session only while its head is current", async () => {
  const { gh, peer, destination, server } = await setup();
  const session = await startSession(peer, "fake", destination.target.project);
  const { client } = await connect();
  const fork = { full_name: "bay/widget" };
  const held = { ...workflow, conclusion: "action_required", head_repository: fork };
  const approve = runPath + "/approve";
  function serve(sha: string) {
    gh.answer(
      {},
      {
        ...answers,
        ...detail,
        [runPath]: { json: held },
        [path + "/pulls/42"]: {
          json: {
            number: 42,
            state: "open",
            user: { login: "bay" },
            head: { repo: fork, sha },
            changed_files: 0,
          },
        },
        ["POST " + approve]: { status: 201, json: {} },
      },
    );
  }
  serve(workflow.head_sha);
  const params = { target: { session }, run: "97" };
  const { run } = await client.call("forge.run", params);
  expect(run.approval).toEqual({ login: "bay", fork: "bay/widget", number: 42, files: [] });
  const input = { ...destination, ...params, headCommit: run.headCommit };
  serve("0".repeat(40));
  expect(await refusal(client.call("forge.approveRun", input))).toMatchObject({
    code: "forge_conflict",
  });
  expect(gh.api().some((call) => call.args[1] === approve)).toBe(false);
  serve(workflow.head_sha);
  await client.call("forge.approveRun", input);
  expect(gh.api().filter((call) => call.args[1] === approve)).toHaveLength(1);
  await stop(server);
});

test("issue actions use the detached session's push repository, send only selected fields and keep credentials out of a refusal", async () => {
  const { gh, server, peer, client, run, destination, params } = await setup();
  const session = await startSession(peer, "fake", destination.target.project);
  run("remote", "set-url", "--push", "origin", "git@github.com:acme/widget.git");
  run("remote", "set-url", "origin", "git@github.com:acme/elsewhere.git");
  run("switch", "--detach");
  const created = await client.call("forge.createIssue", {
    ...destination,
    target: { session },
    ...creation,
    title: "  New report  ",
  });
  expect(created.issue).toMatchObject({
    number: 42,
    title: creation.title,
    updatedAt: Date.parse(date),
    labels: [label],
    assignees: [author],
    milestone: { number: 4, dueOn: Date.parse(date) },
  });
  expect(Object.keys(created)).toEqual(["issue"]);
  const edit = { ...params, expectedUpdatedAt: created.issue.updatedAt };
  await client.call("forge.editIssue", { ...edit, title: "  fixed  " });
  await client.call("forge.editIssue", { ...edit, body: "" });
  await client.call("forge.setIssueState", {
    ...params,
    state: "closed",
    reason: "duplicate",
    duplicateOf: 7,
    comment: hostile,
  });
  await client.call("forge.setIssueState", { ...params, state: "open" });
  await client.call("forge.setIssueState", { ...params, state: "closed", reason: "not-planned" });
  gh.answer({}, { ...answers, [item]: { json: { ...issue, state: "closed" } } });
  await client.call("forge.setIssueState", { ...params, state: "closed" });
  gh.answer({}, { ...answers, [item]: { json: { ...issue, pull_request: {} } } });
  const result = await client.call("forge.addComment", { ...params, body: marked + " \n" });
  expect(result.comment).toMatchObject({ body: marked, fromApp: true, cut: false });
  const patch = (body: object) => ({ method: "PATCH", endpoint: item, body });
  const post = {
    method: "POST",
    endpoint: "graphql",
    body: {
      query: expect.stringContaining("mutation AddComment"),
      variables: { input: { subjectId: issue.node_id, body: marked } },
    },
  };
  const { parent, ...fields } = creation;
  expect(changes(gh)).toEqual([
    { method: "POST", endpoint: issues, body: fields },
    {
      method: "POST",
      endpoint: issues + "/" + parent + "/sub_issues",
      body: { sub_issue_id: issue.id },
    },
    patch({ title: "fixed" }),
    patch({ body: "" }),
    post,
    patch({ state: "closed", state_reason: "duplicate", duplicate_issue_id: 512 }),
    patch({ state: "open" }),
    patch({ state: "closed", state_reason: "not_planned" }),
    patch({ state: "closed", state_reason: "completed" }),
    post,
  ]);
  const calls = gh.api();
  expect(calls.filter((c) => c.args[1] === "user")).toHaveLength(10);
  for (const call of calls) {
    expect(call.args.slice(2, 5)).toEqual(["--hostname", "github.com", "--include"]);
    if (call.input) expect(call.args.slice(-2)).toEqual(["--input", "-"]);
    if (call.args[1] === "graphql") expect(JSON.parse(call.input).query).not.toContain(hostile);
  }
  gh.answer(
    {},
    {
      ...answers,
      [item]: success,
      ["PATCH " + item]: {
        status: 422,
        json: { message: "bad\u001b" + token + " " + "🌊".repeat(600) },
      },
    },
  );
  const failure = await refusal(client.call("forge.setAssignees", { ...params, assignees: [] }));
  expect(failure.code).toBe("forge_failed");
  expect(Array.from(failure.message)).toHaveLength(500);
  expect(failure.message.startsWith("bad*** ")).toBe(true);
  await stop(server);
  expect(
    JSON.stringify([failure, server.stdout(), server.stderr(), gh.api()]).includes(token),
  ).toBe(false);
  for (const file of readdirSync(dataDir, { recursive: true, withFileTypes: true })) {
    expect(file.name.includes(token)).toBe(false);
    if (file.isFile())
      expect(readFileSync(join(file.parentPath, file.name)).includes(token)).toBe(false);
  }
  const logs = server.stderr() + server.stdout();
  for (const text of [hostile, creation.title, author.login, login, marked]) {
    expect(logs.includes(text)).toBe(false);
    expect(calls.some((c) => c.args.some((arg) => arg.includes(text)))).toBe(false);
  }
});

test("cancellation only reaches the confirmed attempt", async () => {
  const { gh, client, destination } = await setup();
  const cancel = (expectedAttempt: number) =>
    client.call("forge.cancelRun", { ...destination, run: "97", expectedAttempt });
  expect((await refusal(cancel(1))).code).toBe("forge_conflict");
  expect(changes(gh)).toEqual([]);
  expect((await cancel(2)).run.attempt).toBe(2);
  expect(changes(gh)).toHaveLength(1);
});

test("reject invalid fields, changed destinations and stale edits before mutation, and recheck the sign-in before a second step", async () => {
  const { gh, params, client, destination, run } = await setup();
  for (const call of [
    client.call("forge.addComment", { ...params, body: "a".repeat(65536) }),
    client.call("forge.editIssue", { ...params, expectedUpdatedAt: 0 }),
    client.call("forge.setIssueState", {
      ...params,
      state: "closed",
      reason: "duplicate",
      duplicateOf: 42,
      comment: "bad",
    }),
    client.call("forge.addSubIssue", { ...params, child: 42 }),
    client.call("forge.removeSubIssue", { ...params, child: 0 }),
    client.call("forge.setLabels", { ...params, labels: ["bug", "bug"] }),
    client.call("forge.setAssignees", { ...params, assignees: ["\0"] }),
    client.call("forge.setMilestone", { ...params, milestone: -1 }),
    client.call("forge.rerunRun", { ...destination, run: "01", failedOnly: true }),
    client.call("forge.cancelRun", { ...destination, run: "1/2" }),
    client.call("forge.createIssue", {
      ...destination,
      ...creation,
      repository: { ...repository, name: "a\0b" },
    }),
  ].map(refusal))
    expect((await call).code).toBe("invalid_params");
  run("remote", "set-url", "origin", "git@github.com:new/repository.git");
  const edit = () => client.call("forge.editIssue", { ...params, body: "", expectedUpdatedAt: 0 });
  expect((await refusal(edit())).code).toBe("forge_conflict");
  expect(gh.calls()).toEqual([]);
  run("remote", "set-url", "origin", "git@github.com:acme/widget.git");
  expect(await refusal(edit())).toEqual({
    code: "forge_conflict",
    message:
      "This issue changed on GitHub since you opened it. Load it again, then make your change.",
  });

  gh.answer({ status: 401 });
  expect((await refusal(edit())).code).toBe("forge_signed_out");
  expect(changes(gh)).toEqual([]);
  const changed = { json: { login: "changed" } };
  gh.answer({}, { ...answers, user: [account, changed, account, changed] });
  const closed = () =>
    client.call("forge.setIssueState", { ...params, state: "closed", comment: hostile });
  expect(await refusal(closed())).toMatchObject({
    code: "forge_conflict",
    message: expect.stringMatching(/^Commented\. /),
  });
  const created = await client.call("forge.createIssue", { ...destination, ...creation });
  expect(created.parentFailed).toContain("sign-in");
  expect(changes(gh).map((c) => c.endpoint)).toEqual(["graphql", issues]);
  gh.answer({}, { ...answers, AddComment: { status: 403 } });
  expect((await refusal(closed())).code).toBe("forge_no_permission");
  expect(changes(gh)).toHaveLength(3);
  gh.answer(
    {},
    { ...answers, ["PATCH " + item]: { status: 422, json: { message: "Already closed" } } },
  );
  expect(await refusal(closed())).toEqual({
    code: "forge_failed",
    message: "Commented. Already closed",
  });
  expect(changes(gh)).toHaveLength(5);
});

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { account, author, date, label } from "./forge-read-test-support.ts";
import { runPath } from "./forge-runs-test-support.ts";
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
  other,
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

test("issue actions use the detached session's push repository and send only selected fields", async () => {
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
  await stop(server);
  const logs = server.stderr() + server.stdout();
  for (const text of [hostile, creation.title, author.login, login, marked]) {
    expect(logs.includes(text)).toBe(false);
    expect(calls.some((c) => c.args.some((arg) => arg.includes(text)))).toBe(false);
  }
});

test("replace and clear each set and link and unlink the exact child id", async () => {
  const { client, gh, params } = await setup();
  expect(await client.call("forge.setLabels", { ...params, labels: ["bug"] })).toEqual({
    labels: [label],
  });
  expect(await client.call("forge.setAssignees", { ...params, assignees: ["wave"] })).toEqual({
    assignees: [author],
  });
  expect(await client.call("forge.setMilestone", { ...params, milestone: 4 })).toMatchObject({
    milestone: { number: 4 },
  });
  gh.answer(
    {},
    {
      ...answers,
      ["PATCH " + item]: {
        status: 200,
        json: { ...issue, labels: [], assignees: [], milestone: null },
      },
    },
  );
  expect(await client.call("forge.setLabels", { ...params, labels: [] })).toEqual({ labels: [] });
  expect(await client.call("forge.setAssignees", { ...params, assignees: [] })).toEqual({
    assignees: [],
  });
  expect(await client.call("forge.setMilestone", { ...params, milestone: null })).toEqual({
    milestone: null,
  });
  for (const method of ["forge.addSubIssue", "forge.removeSubIssue"] as const)
    expect(await client.call(method, { ...params, child: 7 })).toEqual({
      subIssues: issue.sub_issues_summary,
    });
  expect(changes(gh)).toEqual([
    ...[
      { labels: ["bug"] },
      { assignees: ["wave"] },
      { milestone: 4 },
      { labels: [] },
      { assignees: [] },
      { milestone: null },
    ].map((body) => ({ method: "PATCH", endpoint: item, body })),
    { method: "POST", endpoint: item + "/sub_issues", body: { sub_issue_id: 512 } },
    { method: "DELETE", endpoint: item + "/sub_issue", body: { sub_issue_id: 512 } },
  ]);
});

test("each accepted run action reads the same id exactly once even if the attempt is unchanged", async () => {
  const { client, gh, destination } = await setup();
  const input = { ...destination, run: "97" };
  for (const failedOnly of [false, true]) {
    const result = await client.call("forge.rerunRun", { ...input, failedOnly });
    expect(result.run).toMatchObject({ id: "97", attempt: 2, number: 45 });
    expect(result.run).not.toHaveProperty("jobs");
  }
  expect((await client.call("forge.cancelRun", input)).run.id).toBe("97");
  expect(gh.api().map(({ args, input }) => [args, input])).toEqual(
    ["rerun", "rerun-failed-jobs", "cancel"].flatMap((action) =>
      ["user", runPath + "/" + action, runPath].map((endpoint, i) => [
        [
          "api",
          endpoint,
          "--hostname",
          "github.com",
          "--include",
          ...(i === 1 ? ["--method", "POST"] : []),
        ],
        "",
      ]),
    ),
  );
});

test("reject invalid fields, changed destinations and stale edits before mutation", async () => {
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
});

test("a changed login stops before reading the issue", async () => {
  const { client, gh, params } = await setup();
  expect(
    (await refusal(client.call("forge.setLabels", { ...params, login: "someone", labels: [] })))
      .code,
  ).toBe("forge_conflict");
  expect(gh.api().map((call) => call.args[1])).toEqual(["user"]);
});

test("a second step rechecks the sign-in and never hides the first outcome", async () => {
  const { gh, params, client, destination } = await setup();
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

test("wrong kinds, repositories and unsafe duplicates cannot even post the optional comment", async () => {
  const { client, gh, params } = await setup();
  for (const data of [
    { ...issue, pull_request: {} },
    { ...issue, number: 7 },
    { ...issue, repository_url: "https://api.github.com/repos/acme/elsewhere" },
  ]) {
    gh.answer({}, { ...answers, [item]: { json: data } });
    expect((await refusal(client.call("forge.setLabels", { ...params, labels: [] }))).code).toBe(
      "not_found",
    );
  }
  for (const id of ["0", "-1", "1.5", "9007199254740992", "4500000000000000.1"]) {
    const stdout = JSON.stringify({ ...issue, number: 7, id: "replace" }).replace('"replace"', id);
    gh.answer({}, { ...answers, [other]: { stdout } });
    expect(
      (
        await refusal(
          client.call("forge.setIssueState", {
            ...params,
            state: "closed",
            reason: "duplicate",
            duplicateOf: 7,
            comment: "text",
          }),
        )
      ).code,
    ).toBe("forge_failed");
    expect((await refusal(client.call("forge.addSubIssue", { ...params, child: 7 }))).code).toBe(
      "forge_failed",
    );
  }
  expect(changes(gh)).toEqual([]);
});

test("a refusal carries only a bounded cleaned reason and no credentials reach data or logs", async () => {
  const { client, gh, server, params } = await setup();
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
});

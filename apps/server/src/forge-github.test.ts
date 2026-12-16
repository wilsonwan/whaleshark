import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { repository, standIn, token } from "./forge-test-support.ts";
import { root, useSessionServers } from "./test-session-server.ts";

useSessionServers();
let gh: ReturnType<typeof standIn>;
beforeEach(() => {
  gh = standIn(root);
});
afterEach(() => {
  gh.controller.abort();
  expect(gh.logs).toHaveLength(gh.calls().length);
  for (const line of gh.logs)
    expect(line).toMatch(
      /^gh (version|account|defaultBranch|readPullRequest|findPullRequest|createPullRequest|checks|statuses) ended with (ok|forge_failed) after 0 ms$/,
    );
  for (const { args, input } of gh.api()) {
    expect(args.slice(2)).toEqual([
      "--hostname",
      "github.com",
      "--include",
      ...(input ? ["--input", "-"] : []),
    ]);
    expect(args[1]).toMatch(/^(user|repos\/acme\/widget(?:\/|$))/);
  }
});

const sha = "a".repeat(40);
const head = { ref: "topic", repo: { full_name: "ACME/widget" }, sha };
const pull = {
  number: 1,
  html_url: "https://github.com/acme/widget/pull/1",
  title: "Change",
  state: "open",
  draft: false,
  merged_at: null,
  head,
  base: { ref: "main" },
};
const input = { head: "topic", base: "main", title: "Change", body: "Details", draft: false };
const pulls = "repos/acme/widget/pulls";
const open = `${pulls}?head=acme%3Atopic&state=open&sort=created&direction=desc&per_page=20`;
const closed = `${pulls}?head=acme%3Atopic&state=closed&sort=updated&direction=desc&per_page=20`;
const commits = `repos/acme/widget/commits/${sha}`;
const runs = `${commits}/check-runs?per_page=100&page=`;
const statuses = `${commits}/status?per_page=100&page=1`;
const none = { json: { total_count: 0, check_runs: [], statuses: [] } };
const read = () => gh.forge.readPullRequest(repository, 1, gh.request());
const find = () => gh.forge.findPullRequest(repository, "topic", gh.request());
const create = (change: Partial<typeof input> = {}) =>
  gh.forge.createPullRequest(repository, { ...input, ...change }, gh.request());
const run = {
  name: "build",
  status: "completed",
  conclusion: "success",
  html_url: "https://example.org",
};
const fork = { ...pull, head: { ...head, repo: { full_name: "fork/widget" } } };

test("find takes the newest same-repository open or draft pull request, skipping forks and other heads", async () => {
  gh.answer(none, {
    [open]: {
      json: [
        fork,
        { ...pull, head: { ...head, ref: "wrong" } },
        { ...pull, draft: true, number: 2 },
        pull,
      ],
    },
  });
  expect(await find()).toEqual({
    number: 2,
    state: "draft",
    head: "topic",
    base: "main",
    headCommit: sha,
    url: pull.html_url,
    title: "Change",
    checks: {
      summary: "none",
      counts: { passed: 0, failed: 0, pending: 0, skipped: 0 },
      items: [],
      truncated: false,
    },
  });
  expect(gh.api().map((call) => call.args[1])).toEqual([open, runs + "1", statuses]);
  gh.answer(none, { [open]: { json: [pull] } });
  expect(await find()).toMatchObject({ number: 1, state: "open" });
});

test("find falls back to the most recently updated closed or merged pull request", async () => {
  const previous = { ...pull, state: "closed" };
  const merged = { ...previous, merged_at: "2025-07-21T00:00:00Z", number: 2 };
  gh.answer(none, { [open]: { json: [] }, [closed]: { json: [merged, previous] } });
  expect(await find()).toMatchObject({ number: 2, state: "merged" });
  gh.answer(none, { [open]: { json: [] }, [closed]: { json: [previous, merged] } });
  expect(await find()).toMatchObject({ number: 1, state: "closed" });
});

test("the twenty results span both searches and never include forks", async () => {
  gh.answer(none, { [open]: { json: [fork] }, [closed.replace("=20", "=19")]: { json: [] } });
  expect(await find()).toBeNull();
  gh.answer(none, { [open]: { json: Array(20).fill(fork) } });
  expect(await find()).toBeNull();
  expect(gh.api()).toHaveLength(3);
  gh.answer({ json: Array(21).fill(pull) });
  await expect(find()).rejects.toMatchObject({ code: "forge_failed" });
});

test("a branch cannot add a query parameter or a gh option", async () => {
  gh.answer({ json: [] });
  const branch = "feature/pr&base=other#--help";
  expect(await gh.forge.findPullRequest(repository, branch, gh.request())).toBeNull();
  for (const { args } of gh.api()) {
    const url = new URL(args[1]!, "https://example.org");
    expect(url.searchParams.get("head")).toBe(`acme:${branch}`);
    expect(url.searchParams.has("base")).toBe(false);
    expect(url.hash).toBe("");
  }
});

test("the last page and legacy commit statuses count even when the list is full", async () => {
  const page = (items: unknown[]) => ({ json: { check_runs: items, total_count: 249 } });
  const passed = Array(100).fill(run);
  const long = "https://example.org/".padEnd(2000, "s");
  const last = [
    ...passed.slice(0, 46),
    { ...run, conclusion: "skipped" },
    { ...run, status: "queued", conclusion: null, html_url: long + "x" },
    { ...run, name: "test\n\u202e" + "🌊".repeat(201), conclusion: "timed_out", html_url: long },
  ];
  gh.answer(none, {
    [pulls + "/1"]: { json: pull },
    [runs + "1"]: page(passed),
    [runs + "2"]: page(passed),
    [runs + "3"]: page(last),
    [statuses]: {
      json: {
        total_count: 1,
        statuses: [{ context: "external", state: "error", target_url: "http://example.org" }],
      },
    },
  });
  const { checks } = await read();
  expect(checks.summary).toBe("failed");
  expect(checks.truncated).toBe(true);
  expect(checks.counts).toEqual({ passed: 246, skipped: 1, pending: 1, failed: 2 });
  expect(checks.items).toHaveLength(100);
  expect(checks.items.slice(0, 4)).toEqual([
    {
      name: "test\u202e" + "🌊".repeat(195),
      state: "failed",
      url: long,
      result: "timed-out",
      startedAt: null,
      completedAt: null,
    },
    {
      name: "external",
      state: "failed",
      url: null,
      result: "failed",
      startedAt: null,
      completedAt: null,
    },
    {
      name: "build",
      state: "pending",
      url: null,
      result: null,
      startedAt: null,
      completedAt: null,
    },
    {
      name: "build",
      state: "passed",
      url: "https://example.org",
      result: "passed",
      startedAt: null,
      completedAt: null,
    },
  ]);
});

test("each check says when it started and finished and whether it failed, was skipped or was cancelled", async () => {
  const started = "2026-03-01T10:00:00Z";
  const finished = "2026-03-01T10:03:00Z";
  const timed = { started_at: started, completed_at: finished };
  gh.answer(none, {
    [pulls + "/1"]: { json: pull },
    [runs + "1"]: {
      json: {
        total_count: 4,
        check_runs: [
          { ...run, ...timed, name: "test", conclusion: "failure" },
          { ...run, ...timed, name: "lint", conclusion: "cancelled" },
          { ...run, ...timed, name: "docs", conclusion: "skipped" },
          { ...run, name: "build", status: "in_progress", conclusion: null, started_at: started },
        ],
      },
    },
    [statuses]: {
      json: {
        total_count: 1,
        statuses: [{ context: "external", state: "success", updated_at: finished }],
      },
    },
  });
  const byName = Object.fromEntries((await read()).checks.items.map((item) => [item.name, item]));
  const start = Date.parse(started);
  const end = Date.parse(finished);
  expect(byName.test).toMatchObject({
    state: "failed",
    result: "failed",
    startedAt: start,
    completedAt: end,
  });
  expect(byName.lint).toMatchObject({
    state: "failed",
    result: "cancelled",
    startedAt: start,
    completedAt: end,
  });
  expect(byName.docs).toMatchObject({ state: "skipped", result: "skipped", completedAt: end });
  expect(byName.build).toMatchObject({
    state: "pending",
    result: null,
    startedAt: start,
    completedAt: null,
  });
  expect(byName.external).toMatchObject({
    state: "passed",
    result: "passed",
    startedAt: null,
    completedAt: end,
  });
});

test("a pending status outranks a pass and 100 completed checks fit", async () => {
  gh.answer(none, {
    [pulls + "/1"]: { json: pull },
    [runs + "1"]: { json: { total_count: 100, check_runs: Array(100).fill(run) } },
  });
  expect((await read()).checks).toMatchObject({
    summary: "passed",
    truncated: false,
    counts: { passed: 100 },
  });
  gh.answer(none, {
    [pulls + "/1"]: { json: pull },
    [statuses]: {
      json: {
        total_count: 2,
        statuses: [
          { context: "lint", state: "success" },
          { context: "CI", state: "pending" },
        ],
      },
    },
  });
  expect((await read()).checks).toMatchObject({
    summary: "pending",
    truncated: false,
    counts: { passed: 1, pending: 1 },
  });
});

test("titles count code points, branches count UTF-8 bytes and addresses must be short HTTPS URLs", async () => {
  const long = "https://example.org/".padEnd(2000, "s");
  const branch = "a".repeat(251) + "🌊";
  for (const html_url of [
    long,
    long + "x",
    "http://example.org",
    "https://",
    "https://user:pass@example.org",
    42,
  ]) {
    gh.answer(none, {
      [pulls + "/1"]: {
        json: {
          ...pull,
          html_url,
          title: "\r\n" + "🌊".repeat(301),
          head: { ref: branch + "x", sha: "b".repeat(64) },
          base: { ref: "\0" + "a".repeat(254) + "🌊" },
        },
      },
    });
    expect(await read()).toMatchObject({
      title: "🌊".repeat(300),
      url: html_url === long ? long : null,
      head: branch,
      base: "a".repeat(254),
      headCommit: "b".repeat(64),
    });
  }
});

test("invalid pull requests and check data fail with bounded messages", async () => {
  for (const change of [
    { number: 0 },
    { number: 1.2 },
    { number: "3" },
    { state: "merged" },
    { draft: 1 },
    { head: null },
    { head: { ...head, sha: "1".repeat(41) } },
    { head: { ...head, sha: "x".repeat(40) } },
    { title: {} },
  ]) {
    gh.answer({ json: { ...pull, ...change } });
    await expect(read()).rejects.toMatchObject({
      code: "forge_failed",
      message: "GitHub gave an answer the server cannot read.",
    });
  }
  for (const json of [
    { total_count: 0, check_runs: "" },
    { total_count: "1", check_runs: [] },
    { total_count: 1, check_runs: [{ ...run, name: 42 }] },
  ]) {
    gh.answer({ json }, { [pulls + "/1"]: { json: pull } });
    await expect(read()).rejects.toMatchObject({ code: "forge_failed" });
  }
});

test("a login cannot carry a token, controls or extra characters and errors are never kept", async () => {
  for (const login of ["a\nb", "a".repeat(40), token, null, {}, 42]) {
    gh.answer({ json: { login } });
    await expect(gh.forge.account(gh.request())).rejects.toMatchObject({
      code: "forge_failed",
      message: "GitHub gave a login the server cannot read.",
    });
  }
  gh.answer({ json: { default_branch: token } });
  await expect(gh.forge.defaultBranch(repository, gh.request())).rejects.toMatchObject({
    code: "forge_failed",
  });
  gh.answer(none, {
    [pulls + "/1"]: { json: { ...pull, title: token, html_url: "https://example.org/" + token } },
    [runs + "1"]: { json: { total_count: 1, check_runs: [{ ...run, name: token }] } },
  });
  expect(JSON.stringify(await read()).includes(token)).toBe(false);
});

test("only standard input carries a trimmed 256-character title, the full body, head, base and draft flag", async () => {
  const title = "🌊".repeat(256);
  const body = "--hostname evil.invalid".padEnd(65_536, "x");
  gh.answer(none, { [pulls]: { json: { ...pull, draft: true } } });
  expect(await create({ title: " " + title + " ", body, draft: true })).toMatchObject({
    number: 1,
    state: "draft",
    existing: false,
  });
  const [call] = gh.api();
  expect(call!.args).toEqual([
    "api",
    pulls,
    "--hostname",
    "github.com",
    "--include",
    "--input",
    "-",
  ]);
  expect(JSON.parse(call!.input)).toEqual({ ...input, title, body, draft: true });
});

test("bad input cannot start even the version probe or create a pull request from a fork", async () => {
  for (const change of [
    { title: " " },
    { title: "x".repeat(257) },
    { body: "x".repeat(65_537) },
    { head: "someone:branch" },
    { base: "repo:main" },
    { head: "a".repeat(256) },
  ]) {
    await expect(create(change)).rejects.toMatchObject({ code: "invalid_params" });
  }
  await expect(gh.forge.readPullRequest(repository, -1, gh.request())).rejects.toMatchObject({
    code: "invalid_params",
  });
  await expect(
    gh.forge.readPullRequest({ ...repository, name: "../other" }, 1, gh.request()),
  ).rejects.toMatchObject({ code: "invalid_params" });
  expect(gh.calls()).toEqual([]);
});

test("a duplicate is read for that base only, and another 422 returns GitHub's redacted reason", async () => {
  const refusal = { code: 1, stderr: "gh: Validation Failed (HTTP 422)" };
  const duplicate = {
    ...refusal,
    json: {
      message: "Validation Failed",
      errors: [{ message: "A pull request already exists for acme:topic." }],
    },
  };
  gh.answer(none, {
    [pulls]: { ...duplicate, status: 422, stderr: "gh: Validation failed" },
    [open + "&base=main"]: {
      json: [{ ...pull, number: 2, base: { ref: "other" } }, { ...fork, number: 3 }, pull],
    },
  });
  expect(await create()).toMatchObject({ number: 1, existing: true });
  gh.answer(none, { [pulls]: duplicate, [open + "&base=main"]: { json: [pull] } });
  expect(await create()).toMatchObject({ number: 1, existing: true });
  gh.answer(none, { [pulls]: duplicate, [open + "&base=main"]: { json: [] } });
  await expect(create()).rejects.toMatchObject({ code: "forge_failed" });
  gh.answer({ ...refusal, json: { message: `No commits between branches \u0000${token}` } });
  await expect(create()).rejects.toMatchObject({
    code: "forge_failed",
    message: "No commits between branches ***",
  });
});

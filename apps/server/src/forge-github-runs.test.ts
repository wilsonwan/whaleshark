import { expect, test, vi } from "vite-plus/test";
import { methods } from "@whaleshark/protocol";
import { repository, standIn, token } from "./forge-test-support.ts";
import {
  check,
  detail,
  job,
  jobs,
  list,
  page,
  path,
  run,
  runPath,
  runs,
  step,
} from "./forge-runs-test-support.ts";
import { none, pull, pulls } from "./pull-request-test-support.ts";
import { root, useSessionServers } from "./test-session-server.ts";

useSessionServers();
vi.setConfig({ testTimeout: 30000 });
const max = Number.MAX_SAFE_INTEGER;
const long = "9".repeat(40);
const points = (n: number) => "🌊".repeat(n);
const failed = { code: "forge_failed" };

test("summaries translate every state, clean text and count invalid source records", async () => {
  const gh = standIn(root);
  const active = ["requested", "pending", "queued", "waiting", "in_progress"];
  const done = [
    "success",
    "failure",
    "stale",
    "timed_out",
    "action_required",
    "neutral",
    "skipped",
    "cancelled",
  ];
  const bad = [
    ...[0, -1, 1.5, max + 1, "01", "", "-1", long + "x", long + "9"].map((id) => ({ id })),
    { status: "unknown" },
    { conclusion: "unknown" },
    { run_attempt: 0 },
    { run_number: max + 1 },
    { head_sha: "bad" },
    { repository: { full_name: "acme/other" } },
    { created_at: "bad" },
    { updated_at: 0 },
    { pull_requests: [{ number: 2 ** 31 }] },
  ];
  gh.answer(
    list([
      ...active.map((status) => ({ ...run, status })),
      ...done.map((conclusion) => ({ ...run, conclusion })),
      {
        ...run,
        id: long,
        run_number: max,
        run_attempt: max,
        name: points(201),
        event: "x".repeat(51),
        display_title: "a\n" + token + " " + points(300),
        head_branch: points(63) + "abc🌊",
        actor: { login: token },
        run_started_at: 0,
        html_url: "https://x/" + token,
        pull_requests: Array.from({ length: 11 }, (_, i) => ({ number: i + 1 })),
      },
      {
        ...run,
        id: max,
        actor: 123,
        head_branch: 123,
        html_url: 1,
        conclusion: 2,
        pull_requests: Array(10).fill({ number: 1 }),
      },
      { ...run, name: "flow\n" + token, event: "push\t" + token, head_branch: "topic\r" + token },
      null,
      ...bad.map((value) => ({ ...run, ...value })),
    ]),
  );
  const result = await gh.forge.listRuns(repository, {}, null, 50, gh.request());
  expect(result.unreadable).toBe(bad.length + 1);
  expect(result.next).toBeNull();
  expect(result.items.slice(0, 5).map((x) => [x.status, x.result])).toEqual([
    ["queued", null],
    ["queued", null],
    ["queued", null],
    ["waiting", null],
    ["running", null],
  ]);
  expect(result.items.slice(5, 13).map((x) => x.result)).toEqual([
    "passed",
    "failed",
    "failed",
    "timed-out",
    "needs-action",
    "neutral",
    "skipped",
    "cancelled",
  ]);
  expect(result.items[13]).toMatchObject({
    id: long,
    number: max,
    attempt: max,
    title: "a*** " + points(295),
    workflow: points(200),
    event: "x".repeat(50),
    branch: points(63) + "abc",
    actor: null,
    url: null,
    startedAt: null,
    pullRequests: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    pullRequestsMore: true,
  });
  expect(result.items[14]).toMatchObject({
    id: String(max),
    branch: null,
    actor: null,
    url: null,
    result: null,
    pullRequestsMore: false,
  });
  expect(result.items[15]).toMatchObject({
    workflow: "flow***",
    event: "push***",
    branch: "topic***",
  });
  expect(gh.api().map(({ args, input }) => [args, input])).toEqual([
    [["api", runs + "?per_page=50&page=1", "--hostname", "github.com", "--include"], ""],
  ]);
  expect(gh.logs).toEqual([
    "gh version ended with ok after 0 ms",
    "gh listRuns ended with ok after 0 ms",
  ]);
});

test("numeric ids cannot change when JSON decoding would round to a safe integer", async () => {
  const gh = standIn(root);
  const raw = JSON.stringify(
    list([{ ...run, id: "fraction" }, { ...run, id: "exponent" }, run]).json,
  )
    .replace('"fraction"', "97.0000000000000001")
    .replace('"exponent"', "97e0");
  gh.answer({ stdout: raw });
  const result = await gh.forge.listRuns(repository, {}, null, 30, gh.request());
  expect(result.items.map((item) => item.id)).toEqual(["97"]);
  expect(result.unreadable).toBe(2);
});

test("REST pages keep their offset at the cap and encode every filter as a value", async () => {
  const gh = standIn(root);
  for (const [status, expected] of [
    ["running", "in_progress"],
    ["failed", "failure"],
  ] as const) {
    gh.answer(list([null, ...Array(48).fill(run)], 1001));
    const filter = { branch: "-x/{branch}&#", actor: "{owner}&#", event: "pull_request", status };
    const result = await gh.forge.listRuns(repository, filter, "21", 49, gh.request());
    expect(result.items).toHaveLength(19);
    expect(result).toMatchObject({ unreadable: 1, next: null, total: 1001 });
    expect(gh.api().at(-1)!.args[1]).toBe(
      runs +
        "?per_page=49&page=21&branch=-x%2F%7Bbranch%7D%26%23&event=pull_request&status=" +
        expected +
        "&actor=%7Bowner%7D%26%23",
    );
  }
  gh.answer(list([run], 1000));
  expect(await gh.forge.listRuns(repository, {}, "999", 1, gh.request())).toMatchObject({
    next: "1000",
  });
  expect(await gh.forge.listRuns(repository, {}, "1000", 1, gh.request())).toMatchObject({
    next: null,
  });
  for (const json of [list([run, run]).json, list([], max + 1).json]) {
    gh.answer({ json });
    await expect(gh.forge.listRuns(repository, {}, null, 1, gh.request())).rejects.toMatchObject(
      failed,
    );
  }
});

test("unusable or mismatched pull request heads cannot widen a list", async () => {
  const gh = standIn(root);
  const read = () => gh.forge.runBranch(repository, 42, gh.request());
  for (const ref of [null, token, "x".repeat(256)]) {
    gh.answer({ json: { number: 42, head: { ref } } });
    await expect(read()).rejects.toMatchObject(failed);
  }
  gh.answer({ json: { ...pull, number: 43 } });
  await expect(read()).rejects.toMatchObject(failed);
  gh.answer({ json: { ...pull, head: { ref: "x".repeat(255) } } });
  expect(await read()).toEqual({ branch: "x".repeat(255) });
  expect(gh.api().every(({ args }) => args[1] === pulls + "/42")).toBe(true);
});

test("one attempt maps jobs and steps in order, preserving long ids and nullable fields", async () => {
  const gh = standIn(root);
  const first = {
    ...job,
    id: long,
    name: points(201),
    started_at: 1,
    completed_at: "bad",
    html_url: "https://bad@host",
    steps: [
      { ...step, name: points(201), number: max, conclusion: "timed_out" },
      {
        ...step,
        number: 2,
        status: "pending",
        started_at: null,
        completed_at: undefined,
        name: "run\n" + token,
      },
    ],
  };
  gh.answer({}, { ...detail, [jobs + 1]: page([first, { ...job, steps: undefined }]) });
  const value = await gh.forge.readRun(repository, "97", gh.request());
  expect(value).toMatchObject({
    id: "97",
    number: 45,
    attempt: 2,
    headCommit: run.head_sha,
    actor: run.actor,
    branch: "topic",
    createdAt: Date.parse(run.created_at),
    startedAt: Date.parse(run.run_started_at),
    updatedAt: Date.parse(run.updated_at),
    title: run.display_title,
    workflow: run.name,
    event: run.event,
    pullRequests: [42],
    url: run.html_url,
    status: "completed",
    result: "failed",
    canRerun: true,
    canCancel: false,
    jobsMore: 0,
    jobs: [
      {
        id: long,
        name: points(200),
        url: null,
        startedAt: null,
        completedAt: null,
        status: "completed",
        result: "failed",
        stepsMore: 0,
        steps: [
          {
            number: max,
            name: points(200),
            result: "timed-out",
            completedAt: Date.parse(step.completed_at),
          },
          {
            number: 2,
            name: "run***",
            status: "queued",
            result: null,
            startedAt: null,
            completedAt: null,
          },
        ],
      },
      { id: "23", name: "build", url: job.html_url, steps: [], stepsMore: 0 },
    ],
  });
  expect(
    methods["forge.run"].result.parse({
      repository: { ...repository, forge: "github" },
      run: value,
    }).run,
  ).toEqual(value);
  expect(gh.api().map(({ args, input }) => [args, input])).toEqual(
    [runPath, path, jobs + 1].map((endpoint) => [
      ["api", endpoint, "--hostname", "github.com", "--include"],
      "",
    ]),
  );
  expect(gh.logs).toEqual([
    "gh version ended with ok after 0 ms",
    ...Array(3).fill("gh readRun ended with ok after 0 ms"),
  ]);
});

test("only explicit write permission permits rerunning or cancelling in the corresponding state", async () => {
  const gh = standIn(root);
  for (const [status, permissions, canCancel] of [
    ["in_progress", { push: true }, true],
    ["queued", { push: false }, false],
    ["completed", undefined, false],
    ["in_progress", { push: "yes" }, false],
  ] as const) {
    gh.answer(
      {},
      { ...detail, [runPath]: { json: { ...run, status } }, [path]: { json: { permissions } } },
    );
    expect(await gh.forge.readRun(repository, "97", gh.request())).toMatchObject({
      canCancel,
      canRerun: false,
    });
  }
});

test("bad ids, mismatched details and unreadable pages fail without retries", async () => {
  const gh = standIn(root);
  const read = (id = "97") => gh.forge.readRun(repository, id, gh.request());
  for (const id of ["0", "01", "9?", "", long + "0"])
    await expect(read(id)).rejects.toMatchObject({ code: "invalid_params" });
  expect(gh.calls()).toEqual([]);
  gh.answer({ status: 404, code: 1 });
  await expect(read()).rejects.toMatchObject({
    code: "not_found",
    message: "GitHub has no such run, or this sign-in cannot see it.",
  });
  gh.answer({ status: 403, code: 1 });
  await expect(read()).rejects.toMatchObject({ code: "forge_no_permission" });
  gh.answer({ json: { ...run, id: 96 } });
  await expect(read()).rejects.toMatchObject(failed);
  expect(gh.api()).toHaveLength(3);
  for (const answer of [
    page(Array(26).fill(job)),
    page([], -1),
    ...[{ run_id: 1 }, { id: long + "1" }].map((fields) => page([{ ...job, ...fields }])),
  ]) {
    gh.answer({}, { ...detail, [jobs + 1]: answer });
    await expect(read()).rejects.toMatchObject(failed);
  }
});

test("only unambiguous same-repository job links on workflow checks supply ids", async () => {
  const gh = standIn(root);
  const url = run.html_url + "/job/";
  const items = [
    check,
    {
      ...check,
      id: 445,
      html_url: "https://example.org",
      details_url: url.replace("acme", "Acme") + long + "?pr=42#step:1",
    },
    { ...check, html_url: job.html_url.replace("/97/", "/" + long + "/") },
    { ...check, conclusion: "action_required", html_url: run.html_url },
    { ...check, app: null },
    { ...check, details_url: job.html_url.replace("/97/", "/98/") },
    { ...check, app: { slug: "other" } },
    { ...check, details_url: url + "24" },
    { ...check, details_url: job.html_url.replace("acme", "other") },
    ...[
      null,
      run.html_url,
      url + "0",
      url + "01",
      url + long + "9",
      url + "23/logs",
      url + "23/../24",
      ...[
        "http://github.com",
        "https://github.com.evil",
        "https://x@github.com",
        "https://elsewhere",
      ].map((host) => job.html_url.replace("https://github.com", host)),
      job.html_url.replace("widget", "other"),
      ...["097", "0", "9x", "x7", long + "1"].map((id) =>
        job.html_url.replace("/97/", "/" + id + "/"),
      ),
      job.html_url.replace("github.com", "githubXcom"),
      job.html_url.replace("github.com", "github.c0m"),
      "https://elsewhere.example/?next=" + job.html_url,
    ].map((html_url) => ({ ...check, html_url })),
  ];
  gh.answer(none, {
    [pulls + "/42"]: { json: pull },
    ["repos/acme/widget/commits/" + pull.head.sha + "/check-runs?per_page=100&page=1"]: {
      json: { total_count: items.length, check_runs: items },
    },
  });
  const { checks } = await gh.forge.readPullRequest(repository, 42, gh.request());
  expect(checks.counts.failed).toBe(items.length);
  expect(checks.held).toBe(1);
  expect(checks.items[0]).toEqual({
    name: "build",
    state: "failed",
    url: job.html_url,
    run: "97",
    job: "23",
    result: "failed",
    startedAt: null,
    completedAt: null,
  });
  expect(checks.items[1]).toMatchObject({ url: "https://example.org", run: "97", job: long });
  expect(checks.items[2]).toMatchObject({ run: long, job: "23" });
  expect(checks.items[3]).toMatchObject({ result: "needs-action", approvalRun: "97" });
  for (const value of checks.items.slice(3)) {
    expect(value).not.toHaveProperty("run");
    expect(value).not.toHaveProperty("job");
  }
  expect(gh.api()).toHaveLength(3);
});

test("a fork run shows every changed .github path and checks the head and permission again before approval", async () => {
  const gh = standIn(root);
  gh.forge.cache.signedInAs("me");
  const fork = { full_name: "bay/widget" };
  const held = { ...run, conclusion: "action_required", head_repository: fork, pull_requests: [] };
  const pull = {
    number: 42,
    state: "open",
    head: { sha: run.head_sha, repo: fork },
    user: { login: "bay" },
    changed_files: 101,
  };
  const pr = path + "/pulls/42";
  const files = pr + "/files?per_page=100&page=";
  const endpoint = runPath + "/approve";
  const answers = {
    ...detail,
    [runPath]: { json: held },
    [path + "/pulls?state=open&head=bay%3Atopic"]: { json: [pull] },
    [pr]: { json: pull },
    [files + 1]: {
      json: Array.from({ length: 100 }, (_, i) => ({
        status: "modified",
        additions: 1,
        deletions: 0,
        filename: "docs/" + i,
      })),
    },
    [files + 2]: {
      json: [
        {
          additions: 1,
          deletions: 0,
          filename: ".github/new",
          previous_filename: ".github/old",
          status: "renamed",
        },
      ],
    },
    ["POST " + endpoint]: { status: 201, json: {} },
  };
  const read = () => gh.forge.readRun(repository, "97", gh.request());
  const approve = (commit = run.head_sha) =>
    gh.forge.approveRun(repository, "97", commit, { ...gh.request(), login: "me" });
  gh.answer({}, answers);
  expect(await read()).toMatchObject({
    canRerun: false,
    approval: {
      login: "bay",
      fork: "bay/widget",
      number: 42,
      files: [".github/new", ".github/old"],
    },
  });
  await expect(approve("0".repeat(40))).rejects.toMatchObject({ code: "forge_conflict" });
  gh.answer(
    {},
    { ...answers, [pr]: { json: { ...pull, head: { ...pull.head, sha: "0".repeat(40) } } } },
  );
  await expect(approve()).rejects.toMatchObject({ code: "forge_conflict" });
  gh.answer({}, { ...answers, [path]: { json: { permissions: { push: false } } } });
  expect((await read()).approval).toBeUndefined();
  await expect(approve()).rejects.toMatchObject({ code: "forge_no_permission" });
  for (const change of [
    { event: "push" },
    { head_repository: run.repository },
    { conclusion: "success" },
  ]) {
    gh.answer({}, { ...answers, [runPath]: { json: { ...held, ...change } } });
    expect((await read()).approval).toBeUndefined();
    await expect(approve()).rejects.toMatchObject({ code: "forge_conflict" });
  }
  gh.answer(
    {},
    {
      ...answers,
      [pr]: [{ json: pull }, { json: { ...pull, head: { ...pull.head, sha: "0".repeat(40) } } }],
    },
  );
  expect((await read()).approval).toBeUndefined();
  gh.answer({}, { ...answers, [files + 2]: { json: [] } });
  expect((await read()).approval).toBeUndefined();
  expect(gh.api().some((call) => call.args[1] === endpoint)).toBe(false);
  gh.answer({}, answers);
  expect((await approve()).id).toBe("97");
  expect(gh.api().filter((call) => call.args[1] === endpoint)).toHaveLength(1);
});

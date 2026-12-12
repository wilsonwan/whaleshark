import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { account, repo } from "./forge-read-test-support.ts";
import { run, runPath, runs } from "./forge-runs-test-support.ts";
import { repository, standIn, token } from "./forge-test-support.ts";
import {
  answers,
  changes,
  creation,
  hostile,
  issue,
  issues,
  item,
  login,
  other,
  posted,
  success,
} from "./forge-write-test-support.ts";
import { root, useSessionServers } from "./test-session-server.ts";

useSessionServers();
vi.setConfig({ testTimeout: 30000 });
let gh: ReturnType<typeof standIn>;
const request = () => ({ ...gh.request(), login });
const rerun = () => gh.forge.rerunRun(repository, "97", { failedOnly: true }, request());
const cancel = () => gh.forge.cancelRun(repository, "97", request());
const create = () => gh.forge.createIssue(repository, creation, request());
const add = () => gh.forge.addComment(repository, 42, hostile, request());
const branch = () => gh.forge.defaultBranch(repository, request());
const failure = { code: "forge_failed" };
const uncertain = { message: expect.stringContaining("may have happened") };
const link = "POST " + other + "/sub_issues";

beforeEach(() => {
  gh = standIn(root);
  gh.forge.cache.signedInAs(login);
  gh.answer({}, answers);
});
afterEach(() => {
  gh.controller.abort();
  expect(gh.logs.every((line) => /^gh [a-zA-Z]+ ended with [a-z_]+ after \d+ ms$/.test(line))).toBe(
    true,
  );
});

test("resolve even the fiftieth label directly, verify the entire set and return it without truncation", async () => {
  const labels = Array.from({ length: 50 }, (_, i) => "a -{owner} " + i);
  const nodes = labels.map((name) => ({ name, color: "abcdef", description: token }));
  const lookup = repo({
    nameWithOwner: "acme/widget",
    ...Object.fromEntries(nodes.map((node, i) => ["l" + i, node])),
  });
  const applied = { status: 200, json: { ...issue, labels: nodes.toReversed() } };
  const ignored = { status: 200, json: { ...issue, labels: nodes.slice(0, 49) } };
  gh.answer(
    {},
    {
      ...answers,
      IssueLabels: lookup,
      ["PATCH " + item]: [applied, ignored],
      ["POST " + issues]: { ...applied, status: 201 },
    },
  );
  const set = () => gh.forge.setLabels(repository, 42, labels, request());
  const result = await set();
  expect(result.map((l) => l.name)).toEqual(labels.toReversed());
  expect(result.every((l) => l.description === "***")).toBe(true);
  await expect(set()).rejects.toMatchObject({
    ...failure,
    message: expect.stringContaining("labels"),
  });
  const created = await gh.forge.createIssue(
    repository,
    { ...creation, labels, parent: null },
    request(),
  );
  expect(created.issue.labels).toHaveLength(20);
  expect(created.issue.labelsMore).toBe(true);
  expect(created.metadataFailed).toBeUndefined();
  const query = JSON.parse(gh.api()[1]!.input);
  expect(query.variables.l49).toBe(labels[49]);
  expect(query.query).not.toContain(labels[0]);
  expect(gh.calls().some((c) => c.args.join(" ").includes(labels[0]!))).toBe(false);
  expect(changes(gh)[0]!.body).toEqual({ labels });
});

test("unknown labels abort creates and replacements without asking GitHub to create labels", async () => {
  for (const IssueLabels of [
    { status: 200, json: { errors: [{ type: "NOT_FOUND", message: "No such label" }] } },
    repo({ nameWithOwner: "acme/widget", l0: null }),
    repo({ nameWithOwner: "acme/widget", l0: { name: "other" } }),
    repo({ nameWithOwner: "elsewhere/widget", l0: { name: "bug" } }),
  ]) {
    gh.answer({}, { ...answers, IssueLabels });
    await expect(create()).rejects.toMatchObject(failure);
    await expect(gh.forge.setLabels(repository, 42, ["bug"], request())).rejects.toMatchObject(
      failure,
    );
  }
  expect(changes(gh)).toEqual([]);
});

test("an omitted set, a refused parent and an uncertain parent each leave a single created issue", async () => {
  const invalidate = vi.spyOn(gh.forge.cache, "invalidate");
  const missing = { ...issue, labels: [], assignees: [], milestone: null };
  gh.answer(
    {},
    {
      ...answers,
      ["POST " + issues]: { status: 201, json: missing },
      [link]: [{ status: 403 }, { status: 200, stdout: "?" }, { status: 429 }],
    },
  );
  for (const message of ["may not", "may have happened", "rate limit"]) {
    const created = await create();
    expect(created.issue.number).toBe(42);
    expect(created.metadataFailed).toContain("labels, assignees, milestone");
    expect(created.parentFailed).toContain(message);
  }
  expect(changes(gh).map((c) => c.endpoint)).toEqual(
    Array(3)
      .fill([issues, other + "/sub_issues"])
      .flat(),
  );
  expect(invalidate.mock.calls).toEqual(Array(4).fill([repository]));
});

test("a broken issue result retains the created number, an unsafe id stops just the link", async () => {
  gh.answer(
    {},
    {
      ...answers,
      ["POST " + issues]: [
        { status: 201, json: { ...issue, title: null } },
        { status: 201, json: { ...issue, id: 0 } },
      ],
    },
  );
  await expect(create()).rejects.toMatchObject({
    ...failure,
    message: expect.stringContaining("Created issue #42"),
  });
  expect((await create()).parentFailed).toBeTruthy();
  expect(changes(gh).map((c) => c.endpoint)).toEqual([issues, issues]);
});

test("refusals, ignored metadata and missing items preserve distinct codes", async () => {
  const patch = "PATCH " + item;
  gh.answer(
    {},
    { ...answers, [patch]: [success, success, { status: 403 }, { status: 404 }, { status: 401 }] },
  );
  const clear = () => gh.forge.setMilestone(repository, 42, null, request());
  await expect(clear()).rejects.toMatchObject({
    ...failure,
    message: expect.stringContaining("milestone"),
  });
  await expect(gh.forge.setAssignees(repository, 42, [], request())).rejects.toMatchObject({
    ...failure,
    message: expect.stringContaining("assignees"),
  });
  await expect(clear()).rejects.toMatchObject({ code: "forge_no_permission" });
  await expect(clear()).rejects.toMatchObject({
    code: "not_found",
    message: expect.stringContaining("issue"),
  });
  await expect(clear()).rejects.toMatchObject({ code: "forge_signed_out" });
  expect(gh.forge.cache.login).toBeUndefined();
});

test("reject wrong empty statuses and unreadable replies and never replay an accepted action after a failed read", async () => {
  const endpoint = "POST " + runPath + "/cancel";
  gh.answer(
    {},
    {
      ...answers,
      [endpoint]: [
        { status: 409, json: { message: "Already finished" } },
        { status: 404 },
        { status: 201 },
        { status: 202, stdout: "bad" },
        { status: 202 },
        { status: 202 },
      ],
      ["POST " + runPath + "/rerun-failed-jobs"]: {
        status: 422,
        json: { message: "No failed jobs" },
      },
      [runPath]: [{ status: 404 }, { json: { ...run, id: 98 } }],
    },
  );
  await expect(rerun()).rejects.toMatchObject({ ...failure, message: "No failed jobs" });
  await expect(cancel()).rejects.toMatchObject({ ...failure, message: "Already finished" });
  await expect(cancel()).rejects.toMatchObject({
    code: "not_found",
    message: expect.stringContaining("run"),
  });
  for (let i = 0; i < 2; i++)
    await expect(cancel()).rejects.toMatchObject({ ...failure, ...uncertain });
  for (const code of ["not_found", "forge_failed"])
    await expect(cancel()).rejects.toMatchObject({
      code,
      message: expect.stringContaining("accepted the cancellation"),
    });
  expect(changes(gh)).toHaveLength(7);
  expect(gh.api().filter((c) => c.args[1] === runPath)).toHaveLength(2);
});

test("forty digits stay exact, including on the sole result read", async () => {
  const id = "8".repeat(40);
  const path = runs + "/" + id;
  gh.answer({}, { ["POST " + path + "/rerun"]: { status: 201 }, [path]: { json: { ...run, id } } });
  expect((await gh.forge.rerunRun(repository, id, { failedOnly: false }, request())).id).toBe(id);
  await expect(gh.forge.cancelRun(repository, "01", request())).rejects.toMatchObject({
    code: "invalid_params",
  });
  expect(gh.api().map((c) => c.args[1])).toEqual([path + "/rerun", path]);
});

const bodyFailure = {
  data: null,
  errors: [
    {
      type: "INTERNAL",
      message: "Resolution failed",
      path: ["addComment", "commentEdge", "node", "body"],
    },
  ],
};

test.each([
  { status: 200, json: bodyFailure },
  { status: 500, json: bodyFailure },
  { status: 502, json: { errors: [{ message: "Upstream failed" }] } },
])(
  "a comment with an uncertain HTTP $status GraphQL reply drops the old page and is never resent",
  async (reply) => {
    const cache = gh.forge.cache;
    const page = (body: string) =>
      cache.read(repository, login, ["forge.comments", 42, null], false, async () => ({ body }));
    await page("old");
    const invalidate = vi.spyOn(cache, "invalidate");
    gh.answer({}, { ...answers, AddComment: reply });
    const error = await add().catch((error: unknown) => error);
    expect(changes(gh)).toHaveLength(1);
    expect.soft(error).toMatchObject({ ...failure, ...uncertain });
    expect.soft(invalidate).toHaveBeenCalledExactlyOnceWith(repository);
    expect(await page("new")).toEqual({ body: "new" });
  },
);

const roundedIssue = JSON.stringify(issue).replace('"number":42', '"number":42.000000000000001');
const roundedMilestone = JSON.stringify(issue).replace(
  '"number":4,',
  '"number":4.0000000000000001,',
);

test("a rounded issue number cannot identify a comment target", async () => {
  gh.answer({}, { ...answers, [item]: { stdout: roundedIssue } });
  await expect(add()).rejects.toMatchObject({ code: "not_found" });
  expect(changes(gh)).toHaveLength(0);
});

test("a rounded issue number cannot identify a parent or a newly created child", async () => {
  gh.answer(
    {},
    {
      ...answers,
      [item]: { stdout: roundedIssue },
      ["POST " + issues]: { status: 201, stdout: roundedIssue },
    },
  );
  await expect(gh.forge.addSubIssue(repository, 42, 7, request())).rejects.toMatchObject({
    code: "not_found",
  });
  await expect(create()).rejects.toMatchObject({ ...failure, ...uncertain });
  expect(changes(gh).map((change) => change.endpoint)).toEqual([issues]);
});

test("a rounded issue number cannot confirm a patch or a link", async () => {
  const response = { status: 200, stdout: roundedIssue };
  gh.answer(
    {},
    { ...answers, ["PATCH " + item]: response, ["POST " + item + "/sub_issues"]: response },
  );
  await expect(gh.forge.setAssignees(repository, 42, ["wave"], request())).rejects.toMatchObject({
    code: "not_found",
    ...uncertain,
  });
  await expect(gh.forge.addSubIssue(repository, 42, 7, request())).rejects.toMatchObject({
    code: "not_found",
    ...uncertain,
  });
  expect(changes(gh)).toHaveLength(2);
});

test("a rounded milestone number cannot verify a replacement", async () => {
  gh.answer({}, { ...answers, ["PATCH " + item]: { status: 200, stdout: roundedMilestone } });
  await expect(gh.forge.setMilestone(repository, 42, 4, request())).rejects.toMatchObject({
    ...failure,
    message: expect.stringContaining("milestone"),
  });
  expect(changes(gh)).toHaveLength(1);
});

test("a rounded milestone on a created issue is reported as missing", async () => {
  gh.answer({}, { ...answers, ["POST " + issues]: { status: 201, stdout: roundedMilestone } });
  const result = await create();
  expect(result.metadataFailed).toContain("milestone");
  expect(result.issue.milestone).toBeNull();
});

test.each([
  {
    status: 200,
    errors: [{ type: "FORBIDDEN", path: ["addComment", "commentEdge", "node", "body"] }],
  },
  { status: 200, errors: [{ type: "FORBIDDEN" }, { type: "INTERNAL" }] },
  { status: 200, errors: [{ type: "FORBIDDEN", path: ["other"] }] },
  { status: 500, errors: [{ type: "FORBIDDEN" }] },
  { status: 200, errors: "unreadable" },
])(
  "an uncertain comment is never treated as a definite refusal ($status, $errors)",
  async ({ status, errors }) => {
    const invalidate = vi.spyOn(gh.forge.cache, "invalidate");
    gh.answer({}, { ...answers, AddComment: { status, json: { data: null, errors } } });
    await expect(add()).rejects.toMatchObject(uncertain);
    expect(invalidate).toHaveBeenCalledExactlyOnceWith(repository);
    expect(changes(gh)).toHaveLength(1);
  },
);

test("a missing mutation target is a definite refusal", async () => {
  const invalidate = vi.spyOn(gh.forge.cache, "invalidate");
  gh.answer(
    {},
    {
      ...answers,
      AddComment: {
        status: 200,
        json: { data: null, errors: [{ type: "NOT_FOUND", path: ["addComment"] }] },
      },
    },
  );
  await expect(add()).rejects.toMatchObject({
    code: "not_found",
    message: expect.not.stringContaining("may have happened"),
  });
  expect(invalidate).not.toHaveBeenCalled();
});

test("GraphQL checks every error for rate limits ahead of permission, and invalidates a partial result", async () => {
  const invalidate = vi.spyOn(gh.forge.cache, "invalidate");
  const forbidden = { extensions: { code: "FORBIDDEN" } };
  const refused = { status: 200, json: { errors: [forbidden] } };
  const partial = { status: 200, json: { ...posted.json, errors: [forbidden] } };
  const limited = { status: 200, json: { errors: [forbidden, { type: "RATE_LIMITED" }] } };
  gh.answer({}, { ...answers, AddComment: [refused, partial, limited] });
  await expect(add()).rejects.toMatchObject({ code: "forge_no_permission" });
  expect(invalidate).not.toHaveBeenCalled();
  await expect(add()).rejects.toMatchObject({ code: "forge_no_permission", ...uncertain });
  expect(invalidate).toHaveBeenCalledExactlyOnceWith(repository);
  await expect(add()).rejects.toMatchObject({ code: "forge_rate_limited" });
  expect(invalidate).toHaveBeenCalledTimes(1);
  await expect(branch()).rejects.toMatchObject({ code: "forge_rate_limited" });
  expect(gh.api()).toHaveLength(6);
});

test("the four running calls, 32 queued calls and cooldown are shared between reads and writes", async () => {
  gh.answer({ status: 429, wait: "file" });
  const limited = { code: "forge_rate_limited" };
  const calls = Array.from({ length: 36 }, (_, i) =>
    expect(i % 2 ? cancel() : branch()).rejects.toMatchObject(limited),
  );
  await gh.waitFor(4);
  await expect(cancel()).rejects.toMatchObject({ code: "forge_busy" });
  gh.release();
  await Promise.all(calls);
  gh.clock.advance(59_999);
  await expect(rerun()).rejects.toMatchObject(limited);
  expect(gh.api()).toHaveLength(4);
  gh.clock.advance(1);
  gh.answer({}, answers);
  await rerun();
  expect(gh.api()).toHaveLength(6);
});

test("a changed account stops even an already queued mutation before dispatch", async () => {
  gh.answer({ json: { default_branch: "main" }, wait: "file" });
  const reads = Array.from({ length: 4 }, () => branch());
  await gh.waitFor(4);
  const refusal = expect(cancel()).rejects.toMatchObject({ code: "forge_conflict" });
  gh.forge.cache.signedInAs("other");
  gh.release();
  await Promise.all([...reads, refusal]);
  expect(changes(gh)).toHaveLength(0);
});

test("success and lost replies detach held reads without flushing another repository", async () => {
  const cache = gh.forge.cache;
  const read = (name: string, load: () => Promise<object>) =>
    cache.read({ ...repository, name }, login, ["forge.issues"], false, load);
  const first = vi.fn(async () => ({ old: true }));
  await read("second", first);
  for (const reply of [
    { status: 202 },
    { status: 202, stdout: "broken" },
    { status: 202, stdout: "a", bytes: 4 * 1024 * 1024 },
  ]) {
    let release!: () => void;
    const pending = read(
      "widget",
      async () =>
        new Promise<object>((resolve) => {
          release = () => resolve({ old: true });
        }),
    );
    gh.answer({}, { ...answers, ["POST " + runPath + "/cancel"]: reply });
    try {
      if ("stdout" in reply)
        await expect(cancel()).rejects.toMatchObject({
          code: "bytes" in reply ? "too_large" : "forge_failed",
          ...uncertain,
        });
      else await cancel();
    } finally {
      release();
    }
    expect(await pending).toBeUndefined();
    expect(await read("second", first)).toEqual({ old: true });
  }
  expect(first).toHaveBeenCalledTimes(1);
  expect(changes(gh)).toHaveLength(3);
});

test("timeouts use one deadline from arrival and distinguish before dispatch from a lost reply", async () => {
  const invalidate = vi.spyOn(gh.forge.cache, "invalidate");
  gh.answer({}, { ...answers, [item]: { wait: "forever" } });
  const early = expect(add()).rejects.toMatchObject({
    code: "timed_out",
    message: expect.not.stringContaining("may have"),
  });
  await gh.waitFor(1);
  gh.clock.advance(30_000);
  await early;
  expect(invalidate).not.toHaveBeenCalled();
  gh.answer(
    {},
    { ...answers, [item]: { ...success, wait: "file" }, AddComment: { wait: "forever" } },
  );
  const late = expect(add()).rejects.toMatchObject({ code: "timed_out", ...uncertain });
  await gh.waitFor(2);
  gh.clock.advance(29_999);
  gh.release();
  await gh.waitFor(3);
  gh.clock.advance(1);
  await late;
  expect(invalidate).toHaveBeenCalledExactlyOnceWith(repository);
  expect(changes(gh)).toHaveLength(1);
  expect(gh.clock.pending).toBe(0);
});

test("an accepted rerun with a timed out read reports acceptance and never resubmits", async () => {
  gh.answer(
    {},
    {
      ...answers,
      user: account,
      ["POST " + runPath + "/rerun-failed-jobs"]: { status: 201, wait: "file" },
      [runPath]: { wait: "forever" },
    },
  );
  const result = expect(rerun()).rejects.toMatchObject({
    code: "timed_out",
    message: expect.stringContaining("accepted the rerun"),
  });
  await gh.waitFor(1);
  gh.clock.advance(29_999);
  gh.release();
  await gh.waitFor(2);
  gh.clock.advance(1);
  await result;
  expect(changes(gh)).toHaveLength(1);
});

test("two identical actions never share a mutation and each invalidates its own result", async () => {
  const invalidate = vi.spyOn(gh.forge.cache, "invalidate");
  const results = await Promise.all([add(), add()]);
  expect(results[0]).toEqual(results[1]);
  expect(changes(gh)).toHaveLength(2);
  expect(invalidate.mock.calls).toEqual([[repository], [repository]]);
});

test("reject a misdirected comment or an unreadable change without replay", async () => {
  gh.answer(
    {},
    {
      ...answers,
      [item]: [{ json: { ...issue, node_id: "bad/id" } }, success, success],
      AddComment: {
        status: 200,
        json: {
          data: {
            addComment: { commentEdge: { node: { repository: { nameWithOwner: "acme/other" } } } },
          },
        },
      },
      ["PATCH " + item]: { status: 200 },
    },
  );
  await expect(add()).rejects.toMatchObject(failure);
  expect(changes(gh)).toEqual([]);
  await expect(add()).rejects.toMatchObject({ ...failure, ...uncertain });
  await expect(gh.forge.setLabels(repository, 42, [], request())).rejects.toMatchObject({
    ...failure,
    ...uncertain,
  });
  expect(changes(gh)).toHaveLength(2);
});

test("a new issue cannot be its own parent and an existing parent is never replaced", async () => {
  const created = await gh.forge.createIssue(repository, { ...creation, parent: 42 }, request());
  expect(created.parentFailed).toContain("own parent");
  gh.answer({}, { ...answers, [link]: { status: 422, json: { message: "Already has a parent" } } });
  expect((await create()).parentFailed).toContain("Already has a parent");
  expect(changes(gh).at(-1)?.body).toEqual({ sub_issue_id: issue.id });
  expect(changes(gh)).toHaveLength(3);
});

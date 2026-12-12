import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { answer, repo, thread } from "./forge-read-test-support.ts";
import {
  answers,
  changed,
  current,
  discussion,
  head,
  line,
  linePath,
  mergePath,
  merged,
  path,
  posted,
  reviewed,
  reviewPath,
  target,
  updatePath,
} from "./forge-pull-write-test-support.ts";
import { repository, standIn, token } from "./forge-test-support.ts";
import { changes, login } from "./forge-write-test-support.ts";
import { sha } from "./pull-request-test-support.ts";
import { root, useSessionServers } from "./test-session-server.ts";

useSessionServers();
vi.setConfig({ testTimeout: 30000 });
let gh: ReturnType<typeof standIn>;
const request = () => ({ ...gh.request(), login });
const squash = { ...head, method: "squash" as const };
const merge = () => gh.forge.merge(repository, 42, squash, request());
const enable = () => gh.forge.setAutoMerge(repository, 42, { ...squash, enabled: true }, request());
const update = () => gh.forge.updateBranch(repository, 42, sha, request());
const comment = () => gh.forge.addLineComment(repository, 42, { ...line, commit: sha }, request());
const review = (comments: (typeof line)[] = []) =>
  gh.forge.review(repository, 42, { commit: sha, event: "approve", body: "", comments }, request());
const reply = () => gh.forge.reply(repository, 42, thread.id, "Thanks", request());
const resolve = () => gh.forge.setThreadResolved(repository, 42, thread.id, true, request());
const conflict = { code: "forge_conflict" };
const unknown = { code: "forge_failed", message: expect.stringContaining("may have happened") };
const field = "enablePullRequestAutoMerge";
beforeEach(() => {
  gh = standIn(root);
  gh.forge.cache.signedInAs(login);
  gh.answer({}, answers);
});
afterEach(() => {
  gh.controller.abort();
  expect(gh.logs).toHaveLength(gh.calls().length);
  expect(gh.logs.every((log) => /^gh [a-zA-Z]+ ended with [a-z_]+ after \d+ ms$/.test(log))).toBe(
    true,
  );
});

test("a moved head stops every guarded operation and a stale edit stops before dispatch", async () => {
  gh.answer(
    {},
    {
      ...answers,
      PullTarget: repo({
        nameWithOwner: "acme/widget",
        issueOrPullRequest: { ...target, headRefOid: "b".repeat(40) },
      }),
    },
  );
  for (const action of [
    update,
    enable,
    merge,
    comment,
    () => review(),
    () => gh.forge.editPullRequest(repository, 42, { expectedUpdatedAt: 0, body: "" }, request()),
  ])
    await expect(action()).rejects.toMatchObject(conflict);
  expect(gh.api()).toHaveLength(6);
  expect(changes(gh)).toEqual([]);
});

test("wrong repository, kind, number, rounded number or missing item never receive a write", async () => {
  const wrong = (fields: object) =>
    repo({ nameWithOwner: "acme/widget", issueOrPullRequest: { ...target, ...fields } });
  for (const PullTarget of [
    repo({ nameWithOwner: "acme/other", issueOrPullRequest: target }),
    wrong({ __typename: "Issue" }),
    wrong({ number: 41 }),
    repo({ issueOrPullRequest: null }),
    { stdout: JSON.stringify(current.json).replace('"number":42', '"number":42.0000000000000001') },
    { status: 404 },
  ]) {
    gh.answer({}, { ...answers, PullTarget });
    await expect(merge()).rejects.toMatchObject({ code: "not_found" });
    await expect(reply()).rejects.toMatchObject({ code: "not_found" });
  }
  expect(changes(gh)).toEqual([]);
});

test("a node lookup binds the exact thread even outside the first page", async () => {
  for (const ThreadTarget of [
    answer({ node: null }),
    answer({ node: { ...discussion, id: "different" } }),
    answer({ node: { ...discussion, __typename: "IssueComment" } }),
    answer({ node: { ...discussion, pullRequest: { ...target, id: "PR_other" } } }),
    answer({ node: { ...discussion, pullRequest: { ...target, number: 41 } } }),
    answer({
      node: {
        ...discussion,
        pullRequest: { ...target, repository: { nameWithOwner: "elsewhere/widget" } },
      },
    }),
    {
      stdout: JSON.stringify(answer({ node: discussion }).json).replace(
        '"number":42',
        '"number":4.2e1',
      ),
    },
    { status: 200, json: { errors: [{ type: "NOT_FOUND" }] } },
  ]) {
    gh.answer({}, { ...answers, ThreadTarget });
    await expect(reply()).rejects.toMatchObject(conflict);
    await expect(resolve()).rejects.toMatchObject(conflict);
  }
  expect(changes(gh)).toEqual([]);
  gh.answer({}, answers);
  await resolve();
  expect(gh.api().every((c) => !c.input.includes("reviewThreads("))).toBe(true);
});

test("disallowed methods have no fallback, a rebase sends only sha and method and can return no commit", async () => {
  const input = { ...head, method: "rebase" as const };
  const rebase = () => gh.forge.merge(repository, 42, input, request());
  await expect(rebase()).rejects.toMatchObject({ code: "invalid_params" });
  await expect(
    gh.forge.setAutoMerge(repository, 42, { ...input, enabled: true }, request()),
  ).rejects.toMatchObject({ code: "invalid_params" });
  gh.answer(
    {},
    {
      ...answers,
      PullTarget: repo({
        nameWithOwner: "acme/widget",
        issueOrPullRequest: target,
        rebaseMergeAllowed: true,
      }),
      [mergePath]: { status: 200, json: { merged: true } },
    },
  );
  expect(await rebase()).toEqual({ merged: true, commit: null });
  expect(changes(gh)).toEqual([
    { method: "PUT", endpoint: path + "/merge", body: { sha, merge_method: "rebase" } },
  ]);
});

test("merge refusals preserve directional text after cleaning credentials and before cutting the reason", async () => {
  const invalidate = vi.spyOn(gh.forge.cache, "invalidate");
  const prefix = "GitHub did not merge this pull request: ";
  const message =
    "Required \u202echeck\u0001 " +
    token +
    " Bearer hidden https://name:pass@github.com/ " +
    "🌊".repeat(500);
  for (const status of [405, 422, 200]) {
    gh.answer(
      {},
      {
        ...answers,
        [mergePath]: { status, json: { message, ...(status === 200 ? { merged: false } : {}) } },
      },
    );
    const reason = Array.from(
      "Required \u202echeck *** Bearer *** https://***@github.com/ " + "🌊".repeat(500),
    )
      .slice(0, 500)
      .join("");
    await expect(merge()).rejects.toMatchObject({
      code: "merge_refused",
      message: prefix + reason,
    });
  }
  gh.answer({}, { ...answers, [mergePath]: { status: 409 } });
  await expect(merge()).rejects.toMatchObject({
    ...conflict,
    message:
      "New commits were pushed to this pull request since you opened it. Load it again before you merge.",
  });
  expect(invalidate).not.toHaveBeenCalled();
  expect(changes(gh)).toHaveLength(4);
});

test("validation can reject an update, self approval or one line in an atomic review", async () => {
  const refusal = {
    status: 422,
    json: { message: "Validation failed", errors: [{ message: "Cannot do this " + token }] },
  };
  gh.answer({}, { ...answers, [updatePath]: refusal, [reviewPath]: refusal });
  for (const action of [
    update,
    () => review(),
    () => review([...Array(49).fill(line), { ...line, line: 900 }]),
  ])
    await expect(action()).rejects.toMatchObject({
      code: "forge_failed",
      message: "Cannot do this ***",
    });
  expect(changes(gh).map((c) => c.endpoint)).toEqual([
    path + "/update-branch",
    path + "/reviews",
    path + "/reviews",
  ]);
});

test("permission and rate limits take precedence, including GraphQL errors on the mutation", async () => {
  const forbidden = { type: "FORBIDDEN", path: [field] };
  for (const [status, errors] of [
    [403, undefined],
    [200, [forbidden]],
  ] as const) {
    gh.answer(
      {},
      {
        ...answers,
        [mergePath]: { status: 403 },
        EnablePullRequestAutoMerge: { status, json: { errors } },
      },
    );
    await expect(merge()).rejects.toMatchObject({ code: "forge_no_permission" });
    await expect(enable()).rejects.toMatchObject({ code: "forge_no_permission" });
  }
  gh.answer(
    {},
    {
      ...answers,
      EnablePullRequestAutoMerge: {
        status: 200,
        json: { errors: [forbidden, { extensions: { code: "RATE_LIMITED" } }] },
      },
    },
  );
  await expect(enable()).rejects.toMatchObject({ code: "forge_rate_limited" });
  await expect(merge()).rejects.toMatchObject({ code: "forge_rate_limited" });
  expect(changes(gh)).toHaveLength(5);
});

test("queued operations see the same limit and never reach a mutation", async () => {
  gh.answer({ wait: "file", status: 429 });
  const pending = Array.from({ length: 36 }, (_, i) =>
    expect(i % 2 ? enable() : merge()).rejects.toMatchObject({ code: "forge_rate_limited" }),
  );
  await gh.waitFor(4);
  await expect(update()).rejects.toMatchObject({ code: "forge_busy" });
  gh.release();
  await Promise.all(pending);
  expect(gh.api()).toHaveLength(4);
  expect(changes(gh)).toEqual([]);
});

test("an error with an unknown outcome always drops cached and pending reads for this repository alone", async () => {
  const cache = gh.forge.cache;
  const other = { ...repository, name: "other" };
  const read = (repo: typeof repository, value: string) =>
    cache.read(repo, login, ["forge.pullRequest", 42], false, async () => ({ value }));
  await read(other, "old");
  for (const EnablePullRequestAutoMerge of [
    answers.EnablePullRequestAutoMerge,
    ...[200, 400, 500].map((status) => ({
      status,
      json: { data: null, errors: [{ type: "INTERNAL", message: "Unavailable" }] },
    })),
    { status: 200, json: { errors: [{ type: "INTERNAL" }] } },
    {
      status: 200,
      json: { ...answers.EnablePullRequestAutoMerge.json, errors: [{ type: "INTERNAL" }] },
    },
    { status: 200, stdout: "not json" },
    changed(field, { autoMergeRequest: { mergeMethod: "unknown" } }),
    changed(field, { number: 43 }),
  ]) {
    let finish!: () => void;
    const held = cache.read(
      repository,
      login,
      ["forge.issues"],
      false,
      () =>
        new Promise<object>((resolve) => {
          finish = () => resolve({});
        }),
    );
    await read(repository, "old");
    gh.answer({}, { ...answers, EnablePullRequestAutoMerge });
    if (EnablePullRequestAutoMerge === answers.EnablePullRequestAutoMerge) await enable();
    else await expect(enable()).rejects.toMatchObject(unknown);
    finish();
    expect(await held).toBeUndefined();
    expect(await read(repository, "new")).toEqual({ value: "new" });
    expect(await read(other, "new")).toEqual({ value: "old" });
    cache.invalidate(repository);
  }
  expect(changes(gh)).toHaveLength(9);
});

test("a merge has one deadline including preflight and a lost reply is never replayed", async () => {
  const invalidate = vi.spyOn(gh.forge.cache, "invalidate");
  gh.answer(
    {},
    { ...answers, PullTarget: { ...current, wait: "file" }, [mergePath]: { wait: "forever" } },
  );
  const result = expect(merge()).rejects.toMatchObject({
    code: "timed_out",
    message: expect.stringContaining("may have merged. Load it again."),
  });
  await gh.waitFor(1);
  gh.clock.advance(29999);
  gh.release();
  await gh.waitFor(2);
  gh.clock.advance(1);
  await result;
  expect(gh.clock.pending).toBe(0);
  expect(invalidate).toHaveBeenCalledExactlyOnceWith(repository);
  expect(changes(gh)).toHaveLength(1);
});

test("unconfirmed responses cannot invent merge, comment, review, thread or update success", async () => {
  const lost = { message: expect.stringContaining("may have merged") };
  gh.answer(
    {},
    {
      ...answers,
      [mergePath]: [
        { status: 200, json: {} },
        { ...merged, json: { merged: true, sha: "broken" } },
        { status: 502 },
        { status: 200, stdout: "a", bytes: 4 * 1024 * 1024 },
      ],
      [reviewPath]: [
        reviewed("PENDING"),
        { status: 200, json: { ...reviewed("APPROVED").json, commit_id: "b".repeat(40) } },
      ],
      [linePath]: {
        status: 201,
        json: { node_id: posted.id, pull_request_url: "https://api.github.com/" + path + "0" },
      },
      [updatePath]: { status: 200, json: {} },
      ResolveReviewThread: answer({
        resolveReviewThread: { thread: { id: "other", isResolved: true } },
      }),
      AddPullRequestReviewThreadReply: answer({
        addPullRequestReviewThreadReply: {
          comment: { ...posted, pullRequest: { ...target, number: 4 } },
        },
      }),
    },
  );
  const invalidate = vi.spyOn(gh.forge.cache, "invalidate");
  for (const code of ["forge_failed", "forge_failed", "forge_failed", "too_large"])
    await expect(merge()).rejects.toMatchObject({ code, ...lost });
  for (const action of [() => review(), () => review(), comment, update, resolve, reply])
    await expect(action()).rejects.toMatchObject(unknown);
  expect(changes(gh)).toHaveLength(10);
  expect(invalidate).toHaveBeenCalledTimes(10);
});

test("a failed follow-up tells the person the comment was posted and preserves the code", async () => {
  gh.answer({}, { ...answers, Comment: { status: 403 } });
  await expect(comment()).rejects.toMatchObject({
    code: "forge_no_permission",
    message: expect.stringContaining("Posted the line comment. Load the pull request again."),
  });
  expect(changes(gh)).toHaveLength(1);
});

test("a changed sign-in while reading the target blocks dispatch", async () => {
  gh.answer({}, { ...answers, PullTarget: { ...current, wait: "file" } });
  const result = expect(merge()).rejects.toMatchObject(conflict);
  await gh.waitFor(1);
  gh.forge.cache.signedInAs("changed");
  gh.release();
  await result;
  expect(changes(gh)).toEqual([]);
});

test("automatic merging keeps the cleaned permission reason and falls back only without one", async () => {
  const prefix = "Automatic merging is disabled \u202e*** ";
  for (const [message, expected] of [
    [
      "Automatic merging is disabled\u0001 \u202e" + token + " " + "🌊".repeat(500),
      prefix + "🌊".repeat(500 - Array.from(prefix).length),
    ],
    ["\u0001\t", "This GitHub sign-in may not do that in this repository."],
    [undefined, "This GitHub sign-in may not do that in this repository."],
  ]) {
    gh.answer(
      {},
      {
        ...answers,
        EnablePullRequestAutoMerge: {
          status: 200,
          json: { data: null, errors: [{ type: "FORBIDDEN", path: [field], message }] },
        },
      },
    );
    await expect(enable()).rejects.toMatchObject({
      code: "forge_no_permission",
      message: expected,
    });
  }
});

test.each([
  [
    403,
    { type: "FORBIDDEN", path: [field] },
    "forge_no_permission",
    "This GitHub sign-in may not do that in this repository.",
  ],
  [
    429,
    { extensions: { code: "RATE_LIMITED" }, path: [field] },
    "forge_rate_limited",
    "GitHub's rate limit for this sign-in is used up. Try again in a few minutes.",
  ],
] as const)(
  "an explicit HTTP %i refusal without data keeps the cache",
  async (status, error, code, message) => {
    const invalidate = vi.spyOn(gh.forge.cache, "invalidate");
    gh.answer(
      {},
      {
        ...answers,
        EnablePullRequestAutoMerge: {
          status,
          json: { data: status === 403 ? null : undefined, errors: [error] },
        },
      },
    );
    await expect.soft(enable()).rejects.toMatchObject({ code, message });
    expect(invalidate).not.toHaveBeenCalled();
    expect(changes(gh)).toHaveLength(1);
  },
);

test.each([
  [403, { data: { [field]: null }, errors: [{ type: "FORBIDDEN", path: [field] }] }],
  [429, { errors: [{ type: "RATE_LIMITED", path: [field, "pullRequest"] }] }],
  [403, { errors: [{ type: "FORBIDDEN", path: ["other"] }] }],
  [403, { data: null, errors: [{ type: "FORBIDDEN" }, { type: "INTERNAL" }] }],
  [500, { errors: [{ type: "FORBIDDEN", path: [field] }] }],
] as const)(
  "partial or ambiguous GraphQL failures on HTTP %i stay uncertain",
  async (status, json) => {
    const invalidate = vi.spyOn(gh.forge.cache, "invalidate");
    gh.answer({}, { ...answers, EnablePullRequestAutoMerge: { status, json } });
    await expect(enable()).rejects.toMatchObject({
      message: expect.stringContaining("may have happened"),
    });
    expect(invalidate).toHaveBeenCalledExactlyOnceWith(repository);
    expect(changes(gh)).toHaveLength(1);
  },
);

test("a posted line comment must read back from the same pull request", async () => {
  for (const pullRequest of [{ number: 43 }, null, { number: 42 }]) {
    const json = answer({ node: { ...posted, pullRequest } }).json;
    const stdout = JSON.stringify(json).replace('"number":42', '"number":42.0000000000000001');
    gh.answer({}, { ...answers, Comment: { status: 200, stdout } });
    await expect(comment()).rejects.toMatchObject({
      message: expect.stringContaining("Posted the line comment. Load the pull request again."),
    });
  }
  expect(changes(gh)).toHaveLength(3);
  expect(JSON.parse(gh.api().at(-1)!.input).query).toMatch(/pullRequest\s*\{\s*number\s*\}/);
});

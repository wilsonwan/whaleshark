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

test("a changed base stops a merge even with the confirmed head", async () => {
  const input = { ...squash, expectedBase: "develop" };
  await expect(gh.forge.merge(repository, 42, input, request())).rejects.toMatchObject(conflict);
  expect(changes(gh)).toEqual([]);
});

test("revert checks state and write access and leaves conflicts to GitHub", async () => {
  const revert = () =>
    gh.forge.revertPullRequest(
      repository,
      42,
      { title: "Undo", body: "", draft: false },
      request(),
    );
  await expect(revert()).rejects.toMatchObject(conflict);
  const mergedTarget = {
    nameWithOwner: "acme/widget",
    issueOrPullRequest: { ...target, state: "MERGED" },
  };
  for (const denied of [{ viewerPermission: "READ" }, { isArchived: true }]) {
    gh.answer({}, { ...answers, PullTarget: repo({ ...mergedTarget, ...denied }) });
    await expect(revert()).rejects.toMatchObject({ code: "forge_no_permission" });
  }
  expect(changes(gh)).toEqual([]);
  gh.answer(
    {},
    {
      ...answers,
      PullTarget: repo(mergedTarget),
      RevertPullRequest: {
        status: 200,
        json: {
          data: { revertPullRequest: null },
          errors: [
            { type: "UNPROCESSABLE", path: ["revertPullRequest"], message: "Merge conflicts" },
          ],
        },
      },
    },
  );
  await expect(revert()).rejects.toMatchObject({
    ...conflict,
    message: expect.stringContaining("conflicts"),
  });
  expect(changes(gh)).toHaveLength(1);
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
    { stdout: JSON.stringify(current.json).replace('"number":42', '"number":42.0000000000000001') },
  ]) {
    gh.answer({}, { ...answers, PullTarget });
    await expect(merge()).rejects.toMatchObject({ code: "not_found" });
    await expect(reply()).rejects.toMatchObject({ code: "not_found" });
  }
  expect(changes(gh)).toEqual([]);
});

test("a node lookup binds the exact thread even outside the first page", async () => {
  for (const ThreadTarget of [
    answer({ node: { ...discussion, id: "different" } }),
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

const ada = "Co-authored-by: Ada <ada@example.com>";
const claude = "Co-authored-by: Claude <claude@example.com>";
const agent = "Co-Authored-By: Claude <noreply@anthropic.com>";
const own = (viewerMergeBodyText: unknown, title = "Fix the count") =>
  repo({
    nameWithOwner: "acme/widget",
    pullRequest: { id: target.id, title, viewerMergeBodyText },
  });

/** What each change sent, or the variables of a change in GraphQL. */
const bodies = () =>
  changes(gh).map(({ body }) => {
    const sent = body as Record<string, unknown> & { variables?: { input: object } };
    return (sent.variables?.input ?? sent) as Record<string, unknown>;
  });

test("credit of an agent is taken out of a given message, and people stay", async () => {
  gh.credit.drop = true;
  const send = (message: string) =>
    gh.forge.merge(repository, 42, { ...squash, title: "Fix", message }, request());
  await send(`Why it is.\n\n${agent}\n${claude}\n${ada}`);
  await send(`Why it is.\n\n${ada}\n`);
  await send("");
  const body = { sha, merge_method: "squash", commit_title: "Fix" };
  expect(bodies()).toEqual([
    { ...body, commit_message: `Why it is.\n\n${claude}\n${ada}` },
    { ...body, commit_message: `Why it is.\n\n${ada}\n` },
    { ...body, commit_message: "" },
  ]);
  expect(gh.api()).toHaveLength(6);
  gh.answer({}, { ...answers, MergeText: own("Not this") });
  await send(agent);
  expect(bodies().at(-1)).toMatchObject({ commit_message: "Fix the count" });
});

test("GitHub's own message is asked for and replaced only when it credits an agent", async () => {
  gh.credit.drop = true;
  const sent = async (text: string) => {
    gh.answer({}, { ...answers, MergeText: own(text) });
    await merge();
    await enable();
    const asked = gh.api().filter((call) => call.input.includes("query MergeText"));
    expect(asked.map((call) => JSON.parse(call.input).variables)).toEqual(
      Array(asked.length).fill({ owner: "acme", name: "widget", number: 42, method: "SQUASH" }),
    );
    const [merged, turnedOn] = bodies().slice(-2);
    expect(merged).toMatchObject({ sha, merge_method: "squash" });
    expect(turnedOn).toMatchObject({
      pullRequestId: target.id,
      expectedHeadOid: sha,
      mergeMethod: "SQUASH",
    });
    return [merged?.commit_message, turnedOn?.commitBody];
  };
  const text = `* Count again\n\n* Say why\n\n---------\n\n${agent}\n${ada}`;
  const rest = `* Count again\n\n* Say why\n\n---------\n\n${ada}`;
  expect(await sent(text)).toEqual([rest, rest]);
  expect(await sent(rest)).toEqual([undefined, undefined]);
  expect(await sent("")).toEqual([undefined, undefined]);
  expect(await sent(agent)).toEqual(["Fix the count", "Fix the count"]);
});

test("nothing is merged or turned on when GitHub does not say its message", async () => {
  gh.credit.drop = true;
  for (const wrong of [{ status: 502 }, own(null), own("Text", 7 as never), repo({})]) {
    gh.answer({}, { ...answers, MergeText: wrong });
    await expect(merge()).rejects.toMatchObject({
      message: expect.stringMatching(/^Nothing was merged, because GitHub .+\. .+/),
    });
    await expect(enable()).rejects.toMatchObject({
      message: expect.stringMatching(/^Automatic merging was not turned on, because .+\. .+/),
    });
  }
  expect(changes(gh)).toEqual([]);
});

test("without the switch, for a rebase and to turn automatic merging off, nothing more is asked or sent", async () => {
  await gh.forge.merge(repository, 42, { ...squash, message: agent }, request());
  await merge();
  await enable();
  gh.credit.drop = true;
  await gh.forge.setAutoMerge(repository, 42, { enabled: false }, request());
  const allowed = {
    nameWithOwner: "acme/widget",
    issueOrPullRequest: target,
    rebaseMergeAllowed: true,
  };
  gh.answer({}, { ...answers, PullTarget: repo(allowed) });
  await gh.forge.merge(repository, 42, { ...head, method: "rebase" }, request());
  expect(gh.api().some((call) => call.input.includes("MergeText"))).toBe(false);
  expect(bodies()).toEqual([
    { sha, merge_method: "squash", commit_message: agent },
    { sha, merge_method: "squash" },
    { pullRequestId: target.id, expectedHeadOid: sha, mergeMethod: "SQUASH" },
    { pullRequestId: target.id },
    { sha, merge_method: "rebase" },
  ]);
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
  for (const status of [422, 200]) {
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
  expect(changes(gh)).toHaveLength(3);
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

test("an error with an unknown outcome always drops cached and pending reads for this repository alone", async () => {
  const cache = gh.forge.cache;
  const other = { ...repository, name: "other" };
  const read = (repo: typeof repository, value: string) =>
    cache.read(repo, login, ["forge.pullRequest", 42], false, async () => ({ value }));
  await read(other, "old");
  for (const EnablePullRequestAutoMerge of [
    answers.EnablePullRequestAutoMerge,
    { status: 500, json: { data: null, errors: [{ type: "INTERNAL", message: "Unavailable" }] } },
    { status: 200, stdout: "not json" },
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
  expect(changes(gh)).toHaveLength(4);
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
        { ...merged, json: { merged: true, sha: "broken" } },
        { status: 200, stdout: "a", bytes: 4 * 1024 * 1024 },
      ],
      [reviewPath]: {
        status: 200,
        json: { ...reviewed("APPROVED").json, commit_id: "b".repeat(40) },
      },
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
  for (const code of ["forge_failed", "too_large"])
    await expect(merge()).rejects.toMatchObject({ code, ...lost });
  for (const action of [() => review(), comment, update, resolve, reply])
    await expect(action()).rejects.toMatchObject(unknown);
  expect(changes(gh)).toHaveLength(7);
  expect(invalidate).toHaveBeenCalledTimes(7);
});

test("a posted line comment must read back from the same pull request", async () => {
  for (const pullRequest of [{ number: 43 }, { number: 42 }]) {
    const json = answer({ node: { ...posted, pullRequest } }).json;
    const stdout = JSON.stringify(json).replace('"number":42', '"number":42.0000000000000001');
    gh.answer({}, { ...answers, Comment: { status: 200, stdout } });
    await expect(comment()).rejects.toMatchObject({
      message: expect.stringContaining("Posted the line comment. Load the pull request again."),
    });
  }
  expect(changes(gh)).toHaveLength(2);
  expect(JSON.parse(gh.api().at(-1)!.input).query).toMatch(/pullRequest\s*\{\s*number\s*\}/);
});

test("only the author or a writer on an open pull can ask, and never ask the author", async () => {
  const endpoint = path + "/requested_reviewers";
  const ask = (login: string) =>
    gh.forge.requestReviews(
      repository,
      42,
      { reviewers: [login], teams: [], remove: false },
      request(),
    );
  function setup(state: string, viewerDidAuthor: boolean) {
    gh.answer(
      {},
      {
        PullTarget: repo({
          viewerPermission: "READ",
          nameWithOwner: "acme/widget",
          issueOrPullRequest: { ...target, state, viewerDidAuthor },
        }),
        ["POST " + endpoint]: {
          status: 201,
          json: { number: 42, url: "https://api.github.com/" + path },
        },
      },
    );
  }
  setup("OPEN", false);
  await expect(ask("sky")).rejects.toMatchObject(conflict);
  for (const state of ["CLOSED", "MERGED"]) {
    setup(state, true);
    await expect(ask("sky")).rejects.toMatchObject(conflict);
  }
  setup("OPEN", true);
  await expect(ask("Wave")).rejects.toMatchObject({ code: "invalid_params" });
  expect(changes(gh)).toHaveLength(0);
  expect(await ask("sky")).toEqual({ accepted: true });
});

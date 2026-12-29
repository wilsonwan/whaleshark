import { expect, test, vi } from "vite-plus/test";
import { pullDetails } from "./forge-github-items.ts";
import { date } from "./forge-read-test-support.ts";
import { repository, standIn, token } from "./forge-test-support.ts";
import { none, pull, pulls, sha } from "./pull-request-test-support.ts";
import { root, useSessionServers } from "./test-session-server.ts";

useSessionServers();
vi.setConfig({ testTimeout: 30_000 });

const item = (number: number) => ({ repository, number });
const issue = {
  number: 7,
  title: "Broken " + token,
  html_url: "https://github.com/acme/widget/issues/7",
  state: "open",
};
const other = (number: number, fields: object = {}) => ({
  [`${pulls}/${number}`]: { json: { ...pull, number, ...fields } },
});

test("items are read together in groups of ten, and a missing one leaves the others", async () => {
  const gh = standIn(root);
  const numbers = Array.from({ length: 12 }, (_, index) => index + 50);
  gh.answer(none, {
    ...Object.assign({}, ...numbers.map((number) => other(number))),
    "repos/acme/widget/issues/7": { json: issue },
  });
  const read = await gh.forge.readItems([...numbers, 7, 404].map(item), gh.request());
  expect(gh.api()).toHaveLength(2);
  expect(read.slice(0, 12)).toMatchObject(
    numbers.map((number) => ({ kind: "pullRequest", pull: { number, headCommit: sha } })),
  );
  expect(read[12]).toMatchObject({ kind: "issue", issue: { number: 7, state: "open" } });
  expect(JSON.stringify(read[12])).not.toContain(token);
  expect(read[13]).toMatchObject({ code: "not_found" });
});

test("a server without stacks is asked again without them, and then left alone for an hour", async () => {
  const gh = standIn(root);
  const { json } = other(42)[pulls + "/42"]!;
  gh.answer(none, { [pulls + "/42"]: { json } });
  const answered = await gh.forge.readItems([item(42)], gh.request());
  const data = {
    viewer: { login: "ada" },
    item0: {
      issueOrPullRequest: {
        __typename: "PullRequest",
        number: 42,
        title: pull.title,
        url: pull.html_url,
        state: "OPEN",
        isDraft: false,
        headRefName: "topic",
        baseRefName: "main",
        headRefOid: sha,
        isCrossRepository: false,
        reviewDecision: "CHANGES_REQUESTED",
        mergeStateStatus: "DIRTY",
        reviewRequests: { nodes: [{ requestedReviewer: { login: "ada" } }] },
        commits: { nodes: [{ commit: { statusCheckRollup: null } }] },
      },
    },
  };
  const refused = {
    status: 200,
    code: 1,
    json: {
      errors: [
        {
          message: "Field 'stack' doesn't exist on type 'PullRequest'",
          extensions: { code: "undefinedField", fieldName: "stack" },
        },
      ],
    },
  };
  gh.answer(none, { Items: [refused, { status: 200, json: { data } }] });
  const read = await gh.forge.readItems([item(42)], gh.request());
  expect(answered).toMatchObject([{ details: { stack: null } }]);
  expect(read).toMatchObject([
    {
      kind: "pullRequest",
      pull: { number: 42, checks: { summary: "none" } },
      details: { mergeable: "conflicting", review: "changes-requested", reviewRequested: true },
    },
  ]);
  const asked = () => gh.items().map(({ input }) => input.includes("stack {"));
  expect(asked()).toEqual([true, true, false]);
  gh.answer(none, { Items: { status: 200, json: { data } } });
  await gh.forge.readItems([item(42)], gh.request());
  gh.clock.advance(60 * 60_000);
  await gh.forge.readItems([item(42)], gh.request());
  expect(asked()).toEqual([true, true, false, false, true]);
});

test("a stack comes in order with its base, size and which layers are open", async () => {
  const gh = standIn(root);
  const stack = {
    number: 3,
    size: 3,
    baseRefName: "main",
    entries: {
      nodes: [
        { position: 3, pullRequest: { number: 44, state: "OPEN" } },
        { position: 1, pullRequest: { number: 42, state: "MERGED" } },
        { position: 2, pullRequest: null },
      ],
    },
  };
  gh.answer(none, other(44, { graph: { stack } }));
  expect(await gh.forge.readItems([item(44)], gh.request())).toMatchObject([
    {
      details: {
        stack: {
          number: 3,
          size: 3,
          base: "main",
          entries: [
            { number: 42, open: false },
            { number: 44, open: true },
          ],
        },
      },
    },
  ]);
});

test.each([
  ["automatic merging only", { autoMergeRequest: { enabledAt: date } }, true],
  ["a merge queue only", { isInMergeQueue: true }, true],
  ["both", { autoMergeRequest: { enabledAt: date }, isInMergeQueue: true }, true],
  ["neither", {}, false],
])("a reading of %s says whether the pull request is landing", async (_, graph, landing) => {
  const gh = standIn(root);
  gh.answer(none, other(42, { graph }));
  expect(await gh.forge.readItems([item(42)], gh.request())).toMatchObject([
    { details: { landing } },
  ]);
  expect(gh.api()).toHaveLength(1);
});

test("an answer without the two fields does not say whether a pull request is landing", () => {
  expect(pullDetails({}, null)).not.toHaveProperty("landing");
  expect(pullDetails({ autoMergeRequest: null }, null)).toHaveProperty("landing", false);
  expect(pullDetails({ isInMergeQueue: false }, null)).toHaveProperty("landing", false);
});

test("an address names a pull request or an issue on GitHub, and nothing else does", () => {
  const gh = standIn(root);
  const found = { repository, number: 42 };
  for (const url of [
    "https://github.com/acme/widget/pull/42",
    " http://www.github.com/acme/widget/issues/42/ ",
    "github.com/acme/widget/pull/42/files?diff=split#top",
  ])
    expect(gh.forge.itemOf(url), url).toEqual(found);
  for (const url of [
    "https://github.com/acme/widget",
    "https://github.com/acme/widget/pull/0",
    "https://github.com/acme/widget/pull/4294967296",
    "https://github.com.example.org/acme/widget/pull/42",
    "https://example.org/github.com/acme/widget/pull/42",
    "https://github.com/acme/wid%2Fget/pull/42",
    "https://github.com/acme/widget/pull/42x",
    "42",
  ])
    expect(gh.forge.itemOf(url), url).toBeNull();
});

test("a failure after a full page of pending checks is listed first", async () => {
  const gh = standIn(root);
  const runs = `repos/acme/widget/commits/${sha}/check-runs?per_page=100&page=`;
  const page = (check_runs: object[]) => ({ json: { total_count: 101, check_runs } });
  gh.answer(none, {
    ...other(42),
    [runs + "1"]: page(
      Array.from({ length: 100 }, (_, i) => ({
        name: "waiting " + i,
        status: "queued",
        conclusion: null,
      })),
    ),
    [runs + "2"]: page([{ name: "build", status: "completed", conclusion: "failure" }]),
  });
  const [result] = await gh.forge.readItems([item(42)], gh.request());
  expect(result).toMatchObject({
    kind: "pullRequest",
    pull: { checks: { summary: "failed", counts: { failed: 1, pending: 100 } } },
  });
  if (!result || !("kind" in result) || result.kind !== "pullRequest")
    throw new Error("Missing pull request");
  expect(result.pull.checks.items[0]).toMatchObject({ name: "build", state: "failed" });
});

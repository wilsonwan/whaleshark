import { expect, test } from "vite-plus/test";
import { methodExamples } from "./examples.ts";
import { forgeMethods } from "./forge.ts";
import { encodeMessage } from "./messages.ts";
import { methods } from "./methods.ts";

const target = { project: "proj" };
const max = Number.MAX_SAFE_INTEGER;
const number = 2 ** 31 - 1;
const points = (length: number) => "🌊".repeat(length);
const id = "A_9-=".repeat(40);
const cursor = "x".repeat(512);

test("every browser method takes exactly one project or session and refuses NUL in its id", () => {
  for (const name of Object.keys(forgeMethods) as (keyof typeof forgeMethods)[]) {
    const { params } = methods[name];
    const valid = params.parse(methodExamples[name].params[0]);
    for (const target of [{ project: "p" }, { session: "s" }]) {
      expect(params.parse({ ...valid, target })).toEqual({ ...valid, target });
    }
    for (const target of [
      {},
      { project: "p", session: "s" },
      { project: "p\0" },
      { session: "\0s" },
    ]) {
      expect(params.safeParse({ ...valid, target }).success).toBe(false);
    }
  }
});

test("comment ids are opaque and cursor text is bounded", () => {
  const { params } = methods["forge.comment"];
  for (const candidate of ["x", id])
    expect(params.parse({ target, id: candidate }).id).toBe(candidate);
  for (const candidate of ["", id + "A", "a\0", "a/", "a+", "a ", "a\n", "🌊"]) {
    expect(params.safeParse({ target, id: candidate }).success).toBe(false);
  }
  const comments = methods["forge.comments"].params;
  expect(comments.parse({ target, number, cursor }).cursor).toBe(cursor);
  for (const value of [cursor + "x", "a\0"])
    expect(comments.safeParse({ target, number, cursor: value }).success).toBe(false);
});

test.each(["forge.issues", "forge.pullRequests"] as const)(
  "%s accepts optional filters and checks lengths in code points",
  (name) => {
    const { params } = methods[name];
    const filter = {
      query: points(256),
      author: points(39),
      assignee: "@me",
      labels: Array(5).fill(points(100)),
      milestone: points(255),
      sort: "created",
      state: "closed",
    };
    const input = { target, filter, cursor, limit: 50, refresh: true };
    expect(params.parse({ target })).toEqual({ target });
    expect(params.parse(input)).toEqual(input);
    expect(params.parse({ target, limit: 1, filter: { query: "", assignee: "none" } }).limit).toBe(
      1,
    );
    for (const invalid of [
      { limit: 0 },
      { limit: 51 },
      { limit: 1.5 },
      { cursor: cursor + "x" },
      { cursor: "\0" },
      { refresh: 1 },
    ])
      expect(params.safeParse({ ...input, ...invalid }).success).toBe(false);
    for (const invalid of [
      ...["\0", "\r", "\n", "\u0085", "\u2028", "\u2029", points(257)].map((query) => ({ query })),
      { author: "ab\0" },
      { assignee: "ab\0" },
      { author: points(40) },
      { assignee: points(40) },
      { labels: ["a\0"] },
      { labels: [points(101)] },
      { labels: [...filter.labels, "extra"] },
      { milestone: "\0" },
      { milestone: points(256) },
      { state: "draft" },
      { sort: "oldest" },
    ])
      expect(params.safeParse({ target, filter: invalid }).success).toBe(false);
  },
);

test("only issues can filter by no milestone and only pull requests can filter by merged", () => {
  const issues = methods["forge.issues"].params;
  const pulls = methods["forge.pullRequests"].params;
  const noMilestone = { target, filter: { milestone: "none" } };
  const merged = {
    target,
    filter: { state: "merged", review: "requested-from-me", checks: "passed", draft: false },
  };
  expect(issues.parse(noMilestone)).toEqual(noMilestone);
  expect(pulls.safeParse(noMilestone).success).toBe(false);
  expect(pulls.parse(merged)).toEqual(merged);
  expect(issues.safeParse(merged).success).toBe(false);
  for (const filter of [{ review: "pending" }, { checks: "required" }, { draft: 0 }]) {
    expect(pulls.safeParse({ target, filter }).success).toBe(false);
  }
});

const person = { login: points(39) };
const label = { name: points(100), color: "Ff0000", description: points(199) + '"' };
const milestone = { number, title: points(255), state: "open", dueOn: max };
const times = { createdAt: max, updatedAt: max };
const common = {
  number,
  title: points(300),
  url: "https://a/" + points(1990),
  state: "closed",
  author: person,
  labels: Array(20).fill(label),
  labelsMore: false,
  assignees: Array(10).fill(person),
  assigneesMore: false,
  milestone,
  comments: max,
  ...times,
};
const page = {
  repository: { forge: "github", owner: "a".repeat(39), name: "b".repeat(100) },
  total: max,
  unreadable: max,
  next: cursor,
  capped: false,
};
const issue = { ...common, stateReason: "not-planned", subIssues: { total: max, completed: max } };
const pull = {
  ...common,
  head: '"'.repeat(255),
  base: "\\".repeat(255),
  headCommit: "a".repeat(64),
  checks: { summary: "pending", counts: { passed: max, failed: max, skipped: max, pending: max } },
  review: "changes-requested",
  mergeable: "conflicting",
  autoMerge: false,
  additions: max,
  deletions: max,
  changedFiles: max,
  sessions: Array(10).fill(points(200)),
};
const comment = {
  id,
  author: person,
  ...times,
  editable: false,
  body: points(65_535) + "\t",
  cut: false,
};
const choices = {
  labels: { items: Array(500).fill(label), more: false },
  milestones: {
    items: [...Array(100).fill(milestone), ...Array(100).fill({ ...milestone, state: "closed" })],
    more: false,
  },
  assignable: { items: Array(500).fill(person), more: false },
};

test("full lists, choices and a whole comment each encode in one frame below 4 MiB", () => {
  for (const result of [
    methods["forge.issues"].result.parse({ ...page, items: Array(50).fill(issue) }),
    methods["forge.pullRequests"].result.parse({ ...page, items: Array(50).fill(pull) }),
    methods["forge.choices"].result.parse(choices),
    methods["forge.comment"].result.parse({ comment }),
  ]) {
    expect(encodeMessage({ type: "reply", id: max, result }).length).toBeLessThan(4 * 1024 * 1024);
  }
});

test("the result schemas enforce the list and choice limits and count open and closed milestones separately", () => {
  for (const [schema, summary] of [
    [methods["forge.issues"].result, issue],
    [methods["forge.pullRequests"].result, pull],
  ] as const) {
    expect(schema.safeParse({ ...page, items: Array(51).fill(summary) }).success).toBe(false);
    for (const invalid of [
      { number: number + 1 },
      { title: points(301) },
      { author: { login: points(40) } },
      { labels: Array(21).fill(label) },
      { labels: [{ ...label, color: "red" }] },
      { labels: [{ ...label, name: points(101) }] },
      { labels: [{ ...label, description: points(201) }] },
      { assignees: Array(11).fill(person) },
      { milestone: { ...milestone, number: number + 1 } },
      { milestone: { ...milestone, title: points(256) } },
      { updatedAt: max + 1 },
      { comments: -1 },
    ])
      expect(schema.safeParse({ ...page, items: [{ ...summary, ...invalid }] }).success).toBe(
        false,
      );
  }
  for (const sessions of [Array(11).fill("s"), [points(201)]]) {
    expect(
      methods["forge.pullRequests"].result.safeParse({ ...page, items: [{ ...pull, sessions }] })
        .success,
    ).toBe(false);
  }
  for (const invalid of [
    { labels: { items: Array(501).fill(label), more: false } },
    { assignable: { items: Array(501).fill(person), more: true } },
    ...["open", "closed"].map((state) => ({
      milestones: { items: Array(101).fill({ ...milestone, state }), more: true },
    })),
  ])
    expect(methods["forge.choices"].result.safeParse({ ...choices, ...invalid }).success).toBe(
      false,
    );
});

test("detail limits distinguish UTF-8 paths, character counts and positive line numbers", () => {
  const schema = methods["forge.pullRequest"].result;
  const { repository, pullRequest } = schema.parse(methodExamples["forge.pullRequest"].result[0]);
  const thread = {
    ...pullRequest.threads[0],
    line: max,
    startLine: null,
    path: points(1024),
    id: points(200),
    comments: Array(10).fill({ ...comment, body: "" }),
  };
  const commit = { id: pull.headCommit, headline: points(300), author: null, committedAt: max };
  const review = { author: null, state: "dismissed", submittedAt: max };
  const full = {
    ...pullRequest,
    commits: Array(100).fill(commit),
    reviews: Array(50).fill(review),
    requestedReviewers: Array(20).fill(person),
    threads: Array(100).fill(thread),
  };
  expect(schema.safeParse({ repository, pullRequest: full }).success).toBe(true);
  for (const invalid of [
    { commits: Array(101).fill(commit) },
    { commits: [{ ...commit, headline: points(301) }] },
    { reviews: Array(51).fill(review) },
    { requestedReviewers: Array(21).fill(person) },
    { threads: Array(101).fill(thread) },
    { body: points(65_537) },
    ...[
      { path: thread.path + "a" },
      { id: points(201) },
      { line: 0 },
      { startLine: max + 1 },
      { comments: [...thread.comments, comment] },
    ].map((fields) => ({ threads: [{ ...thread, ...fields }] })),
  ])
    expect(
      schema.safeParse({ repository, pullRequest: { ...pullRequest, ...invalid } }).success,
    ).toBe(false);
  const issues = methods["forge.issue"].result;
  const detail = issues.parse(methodExamples["forge.issue"].result[0]);
  const subIssueItems = Array(50).fill(detail.issue.parent);
  expect(issues.safeParse({ repository, issue: { ...detail.issue, subIssueItems } }).success).toBe(
    true,
  );
  expect(
    issues.safeParse({
      repository,
      issue: { ...detail.issue, subIssueItems: [...subIssueItems, detail.issue.parent] },
    }).success,
  ).toBe(false);
  const items = Array(50).fill({ ...comment, body: "" });
  const comments = methods["forge.comments"].result;
  expect(comments.safeParse({ items, next: cursor }).success).toBe(true);
  expect(comments.safeParse({ items: [...items, comment], next: null }).success).toBe(false);
  expect(
    methods["forge.comment"].result.safeParse({ comment: { ...comment, body: comment.body + "x" } })
      .success,
  ).toBe(false);
});

test("the Git tab keeps its account states and link fields outside the browser", () => {
  const accounts = methodExamples["forge.account"].result.map((value) =>
    methods["forge.account"].result.parse(value),
  );
  expect(accounts.map((account) => account.state)).toEqual([
    "signed-in",
    "signed-out",
    "signed-out",
    "unavailable",
  ]);
  const linked = methods["pullRequests.publish"].result.parse(
    methodExamples["pullRequests.publish"].result[0],
  ).pullRequest;
  expect(linked).toMatchObject({ linkedBy: "published", checkedAt: 1765451200000 });
  const browser = methods["forge.pullRequests"].result;
  const result = browser.parse({ ...page, items: [{ ...pull, ...linked }] });
  expect(result.items[0]).not.toHaveProperty("linkedBy");
  expect(result.items[0]).not.toHaveProperty("checkedAt");
  expect(result.items[0]!.checks).toEqual({
    summary: linked.checks.summary,
    counts: linked.checks.counts,
  });
  for (const name of ["pullRequests.get", "pullRequests.refresh"] as const) {
    const example = methodExamples[name].result[0];
    const reading = methods[name].result.parse(example);
    expect(reading).toEqual(example);
    const larger = { ...reading, pullRequest: { ...linked, number: max } };
    expect(methods[name].result.parse(larger)).toEqual(larger);
  }
});

test("a pull chain is optional and has two to ten pull requests", () => {
  const result = methods["forge.pullRequest"].result;
  const pull = result.parse(methodExamples["forge.pullRequest"].result[0]);
  expect(pull.pullRequest.chain).toBeUndefined();
  const layer = { number: 1, title: "First", state: "merged" };
  const read = (chain: unknown[]) =>
    result.safeParse({ ...pull, pullRequest: { ...pull.pullRequest, chain } });
  for (const size of [1, 2, 10, 11])
    expect(read(Array(size).fill(layer)).success).toBe(size === 2 || size === 10);
  expect(read([layer, { ...layer, state: "other" }]).success).toBe(false);
});

test("details may name the issues a pull request closes and the pull requests that close an issue", () => {
  const pulls = methods["forge.pullRequest"].result;
  const issues = methods["forge.issue"].result;
  const pull = pulls.parse(methodExamples["forge.pullRequest"].result[0]);
  const issue = issues.parse(methodExamples["forge.issue"].result[0]);
  const closes = Array(10).fill({ number, title: points(300), state: "open" });
  const closers = ["open", "draft", "merged", "closed"].map((state) => ({
    number: 1,
    title: "t",
    state,
  }));
  const withPull = {
    ...pull,
    pullRequest: { ...pull.pullRequest, closesIssues: closes, closesIssuesMore: true },
  };
  const withIssue = { ...issue, issue: { ...issue.issue, closedBy: closers, closedByMore: false } };
  expect(pulls.parse(withPull)).toEqual(withPull);
  expect(issues.parse(withIssue)).toEqual(withIssue);
  for (const bad of [[...closes, closes[0]], [{ ...closes[0], state: "merged" }]])
    expect(
      pulls.safeParse({ ...pull, pullRequest: { ...pull.pullRequest, closesIssues: bad } }).success,
    ).toBe(false);
  expect(
    issues.safeParse({
      ...issue,
      issue: { ...issue.issue, closedBy: [{ ...closers[0], state: "x" }] },
    }).success,
  ).toBe(false);
});

test("a pull request can be marked seen up to a time and its summary may say it is unread", () => {
  const mark = methods["forge.markSeen"];
  const params = { target, number, updatedAt: max };
  expect(mark.params.parse(params)).toEqual(params);
  for (const bad of [{ number: 0 }, { updatedAt: -1 }, { updatedAt: 1.5 }, { target: {} }])
    expect(mark.params.safeParse({ ...params, ...bad }).success).toBe(false);
  const pulls = methods["forge.pullRequests"].result;
  const page = pulls.parse(methodExamples["forge.pullRequests"].result[0]);
  const unread = { ...page, items: page.items.map((item) => ({ ...item, unread: true })) };
  expect(pulls.parse(unread)).toEqual(unread);
});

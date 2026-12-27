import { expect, test, vi } from "vite-plus/test";
import { methods } from "@whaleshark/protocol";
import { repository, standIn, token } from "./forge-test-support.ts";
import {
  author,
  answer,
  comment,
  commit,
  connection,
  date,
  detail,
  issue,
  label,
  milestone,
  note,
  pull,
  repo,
  search,
  thread,
  threads,
} from "./forge-read-test-support.ts";
import { none, sha } from "./pull-request-test-support.ts";
import { searchText } from "./forge-github-queries.ts";
import { root, useSessionServers } from "./test-session-server.ts";

useSessionServers();
vi.setConfig({ testTimeout: 30000 });
const address = { forge: "github", owner: "acme", name: "widget" };
const points = (length: number) => "🌊".repeat(length);

test("search quotes words and structured values only on stdin and counts outsiders and unreadable rows", async () => {
  const gh = standIn(root);
  const max = {
    ...issue,
    repository: { nameWithOwner: "ACME/Widget" },
    url: "https://user@example.org",
    assignees: connection(Array(10).fill(author), null, 11),
    labels: connection(
      Array(20).fill({ name: points(101), description: points(201), color: "red" }),
      null,
      21,
    ),
    milestone: { ...milestone, title: points(256), dueOn: 1 },
    author: { login: points(40) },
    subIssuesSummary: { total: 2, completed: -1 },
  };
  gh.answer(
    search(
      [
        max,
        { ...issue, repository: { nameWithOwner: "other/widget" } },
        null,
        { ...issue, number: 2 ** 31 },
        { ...issue, comments: { totalCount: 2 ** 53 } },
        { ...issue, title: points(301), milestone: false },
      ],
      "next",
      1250,
    ),
  );
  const filter = {
    query: '-- -label:x {branch} repo:other/thing is:private "abc\\d"',
    labels: ['-" is:closed', "a\\b"],
    milestone: "-{branch}",
    assignee: "none",
    author: "@me",
    state: "all" as const,
    sort: "comments" as const,
  };
  const page = await gh.forge.listIssues(repository, filter, "after", 30, gh.request());
  expect(page).toMatchObject({ next: "next", total: 1250, unreadable: 4 });
  expect(page.items).toHaveLength(2);
  expect(page.items[0]).toMatchObject({
    title: "Fix\u202e***",
    author: null,
    url: null,
    labelsMore: true,
    assigneesMore: true,
    milestone: { title: points(255), dueOn: null },
    stateReason: "not-planned",
    subIssues: null,
  });
  expect(page.items[0]!.labels[0]).toEqual({
    name: points(100),
    description: points(200),
    color: null,
  });
  expect(page.items[1]).toMatchObject({ title: points(300), milestone: null });
  const { args, input } = gh.api()[0]!;
  expect(args).toEqual(["api", "graphql", "--hostname", "github.com", "--include", "--input", "-"]);
  expect(JSON.parse(input).variables).toEqual({
    after: "after",
    limit: 30,
    query: String.raw`repo:acme/widget is:issue author:"@me" no:assignee label:"-\" is:closed" label:"a\\b" milestone:"-{branch}" sort:comments-desc "--" "-label:x" "{branch}" "repo:other/thing" "is:private" "abcd"`,
  });
  expect(gh.logs).toEqual([
    "gh version ended with ok after 0 ms",
    "gh listIssues ended with ok after 0 ms",
  ]);
});

test("pull search keeps every status count and the byte limit on both refs", async () => {
  const gh = standIn(root);
  gh.answer(
    search([
      { ...pull, headRefName: points(64), baseRefName: "b".repeat(256), state: "MERGED" },
      { ...pull, headRefOid: "0".repeat(41) },
    ]),
  );
  const filter = {
    state: "merged",
    review: "requested-from-me",
    draft: false,
    sort: "created",
    checks: "failed",
    author: "wave",
    assignee: "@me",
  } as const;
  const result = await gh.forge.listPullRequests(repository, filter, null, 50, gh.request());
  expect(result.unreadable).toBe(1);
  expect(result.items[0]).toMatchObject({
    state: "merged",
    head: points(63),
    base: "b".repeat(255),
    review: "changes-requested",
    mergeable: "conflicting",
    autoMerge: true,
    checks: { summary: "failed", counts: { passed: 3, skipped: 1, pending: 2, failed: 1 } },
  });
  expect(JSON.parse(gh.api()[0]!.input).variables.query).toBe(
    'repo:acme/widget is:pr is:merged author:"wave" assignee:"@me" review-requested:@me status:failure draft:false sort:created-desc',
  );
  expect(
    searchText(repository, "pr", {
      state: "closed",
      checks: "passed",
      draft: true,
      review: "changes-requested",
    }),
  ).toBe(
    "repo:acme/widget is:pr is:closed is:unmerged review:changes-requested status:success draft:true sort:updated-desc",
  );
  expect(searchText(repository, "issue", { milestone: "none" })).toBe(
    "repo:acme/widget is:issue is:open no:milestone sort:updated-desc",
  );
});

test("pull search keeps pulls with no commits but rejects malformed commits", async () => {
  const gh = standIn(root);
  gh.answer(
    search([
      { ...pull, commits: connection([]) },
      { ...pull, commits: connection([{}]) },
    ]),
  );
  const page = await gh.forge.listPullRequests(repository, {}, null, 30, gh.request());
  expect(page.unreadable).toBe(1);
  expect(page.items.map((item) => item.checks.summary)).toEqual(["none"]);
});

test("a null rollup means no checks and unknown states make the row unreadable", async () => {
  const gh = standIn(root);
  const row = (statusCheckRollup: unknown) => ({
    ...pull,
    commits: connection([{ commit: { ...commit, statusCheckRollup } }]),
  });
  const runs = (state: string) =>
    row({
      contexts: {
        checkRunCountsByState: [{ state, count: 2 }],
        statusContextCountsByState: [],
      },
    });
  gh.answer(search([row(null), runs("FAILURE"), runs("ACTION_REQUIRED"), runs("FUTURE_STATE")]));
  const page = await gh.forge.listPullRequests(repository, {}, null, 30, gh.request());
  expect(page.unreadable).toBe(1);
  expect(page.items.map((p) => p.checks)).toEqual([
    { summary: "none", counts: { passed: 0, failed: 0, pending: 0, skipped: 0 } },
    { summary: "failed", counts: { passed: 0, failed: 2, pending: 0, skipped: 0 } },
    { summary: "failed", held: 2, counts: { passed: 0, failed: 2, pending: 0, skipped: 0 } },
  ]);
});

test.each([
  ["MERGED", "WRITE", false, true],
  ["MERGED", "WRITE", true, false],
  ["MERGED", "READ", false, false],
  ["CLOSED", "ADMIN", false, false],
] as const)(
  "Revert on %s with %s access, archived %s",
  async (state, viewerPermission, isArchived, allowed) => {
    const gh = standIn(root);
    gh.answer(none, {
      Pull: repo({ viewerPermission, isArchived, issueOrPullRequest: { ...pull, state } }),
      Threads: threads(),
      Bodies: answer({ nodes: [comment] }),
    });
    const result = await gh.forge.readPullRequestFull(repository, 42, gh.request());
    expect(!!result.viewer.canRevert).toBe(allowed);
  },
);

test("authors cannot review their own open pull requests", async () => {
  const gh = standIn(root);
  gh.answer(none, {
    Pull: detail({ ...pull, viewerDidAuthor: true }),
    Threads: threads(),
    Bodies: answer({ nodes: [comment] }),
  });
  const result = await gh.forge.readPullRequestFull(repository, 42, gh.request());
  expect(result.viewer.canReview).toBe(false);
  for (const viewerDidAuthor of [true, false]) {
    gh.answer(none, {
      Pull: repo({ viewerPermission: "READ", issueOrPullRequest: { ...pull, viewerDidAuthor } }),
      Threads: threads(),
      Bodies: answer({ nodes: [comment] }),
    });
    const detail = await gh.forge.readPullRequestFull(repository, 42, gh.request());
    expect(detail.viewer.canRequestReviews).toBe(viewerDidAuthor);
  }
});

test("a pull request names the issues it closes and an issue the pull requests that close it, in this repository only", async () => {
  const gh = standIn(root);
  const here = { repository: { nameWithOwner: "ACME/widget" } };
  const elsewhere = { repository: { nameWithOwner: "other/widget" } };
  gh.answer(none, {
    Pull: detail({
      ...pull,
      closingIssuesReferences: {
        totalCount: 12,
        nodes: [
          { number: 7, title: "Uploads restart", state: "OPEN", ...here },
          { number: 8, title: "Elsewhere", state: "OPEN", ...elsewhere },
        ],
      },
    }),
    Issue: detail({
      ...issue,
      closedByPullRequestsReferences: {
        totalCount: 3,
        nodes: [
          { number: 42, title: "Batch", state: "MERGED", isDraft: false, ...here },
          { number: 43, title: "Draft", state: "OPEN", isDraft: true, ...here },
          { number: 44, title: "Shut", state: "CLOSED", isDraft: false, ...here },
        ],
      },
    }),
    Threads: threads(),
    Bodies: answer({ nodes: [comment] }),
    Comments: detail(issue),
  });
  const full = await gh.forge.readPullRequestFull(repository, 42, gh.request());
  expect(full.closesIssues).toEqual([{ number: 7, title: "Uploads restart", state: "open" }]);
  expect(full.closesIssuesMore).toBe(true);
  const read = await gh.forge.readIssue(repository, 42, gh.request());
  expect(read.closedBy).toEqual([
    { number: 42, title: "Batch", state: "merged" },
    { number: 43, title: "Draft", state: "draft" },
    { number: 44, title: "Shut", state: "closed" },
  ]);
  expect(read.closedByMore).toBe(false);
  expect(
    methods["forge.issue"].result.safeParse({ repository: address, issue: read }).success,
  ).toBe(true);
  const plain = await (async () => {
    gh.answer(none, {
      Pull: detail(pull),
      Threads: threads(),
      Bodies: answer({ nodes: [comment] }),
    });
    return gh.forge.readPullRequestFull(repository, 42, gh.request());
  })();
  expect(plain).not.toHaveProperty("closesIssues");
});

test("a body for another comment cannot be attached to the requested id", async () => {
  const gh = standIn(root);
  gh.answer({}, { Issue: detail(issue), Bodies: answer({ nodes: [{ ...comment, id: "other" }] }) });
  await expect(gh.forge.readIssue(repository, 42, gh.request())).rejects.toMatchObject({
    code: "forge_failed",
  });
});

test("masked issue and pull request descriptions are incomplete for editing", async () => {
  const gh = standIn(root);
  const body = "highp_value";
  gh.answer(none, {
    Issue: detail({ ...issue, body }),
    Pull: detail({ ...pull, body }),
    Threads: threads(),
    Bodies: answer({ nodes: [comment] }),
  });
  const item = await gh.forge.readIssue(repository, 42, gh.request());
  const pr = await gh.forge.readPullRequestFull(repository, 42, gh.request());
  expect([item, pr]).toMatchObject([
    { body: "hi***", cut: true },
    { body: "hi***", cut: true },
  ]);
});

test("foreign parents and children cannot become local links", async () => {
  const gh = standIn(root);
  const foreign = { ...issue.parent, repository: { nameWithOwner: "other/widget" } };
  gh.answer(
    {},
    {
      Issue: detail({
        ...issue,
        parent: foreign,
        subIssues: connection([{ ...foreign, number: 3 }]),
      }),
      Bodies: answer({ nodes: [comment] }),
    },
  );
  expect(await gh.forge.readIssue(repository, 42, gh.request())).toMatchObject({
    parent: null,
    subIssueItems: [],
    subIssuesMore: false,
  });
});

test("an issue keeps text and deleted authors, its parent, children and the oldest comments", async () => {
  const gh = standIn(root);
  gh.answer(
    {},
    {
      Issue: detail({
        ...issue,
        body: "<b>\t![](image)\n\u0001" + token,
        subIssues: connection(Array(50).fill(issue.parent), null, 51),
      }),
      Bodies: answer({ nodes: [comment] }),
      Comment: answer({ node: comment }),
      Comments: detail({ comments: issue.comments }),
    },
  );
  const item = await gh.forge.readIssue(repository, 42, gh.request());
  expect(item).toMatchObject({
    number: 42,
    body: "<b>\t![](image)\n***",
    cut: true,
    subIssuesMore: true,
    parent: { number: 2, title: "Parent", state: "closed" },
    viewer: { canEdit: true, canComment: true },
    comments: 300,
    commentPage: {
      items: [
        {
          id: note.id,
          author: null,
          editable: false,
          body: comment.body,
          cut: false,
          createdAt: Date.parse(date),
        },
      ],
      next: "comments-end",
    },
  });
  expect(item.subIssueItems).toHaveLength(50);
  expect(await gh.forge.listComments(repository, 42, "cursor", gh.request())).toEqual(
    item.commentPage,
  );
  expect(JSON.parse(gh.api()[2]!.input).variables.after).toBe("cursor");
  expect(await gh.forge.readComment(repository, note.id, gh.request())).toEqual(
    item.commentPage.items[0],
  );
  gh.answer(answer({ node: { ...comment, repository: { nameWithOwner: "foreign/widget" } } }));
  await expect(gh.forge.readComment(repository, note.id, gh.request())).rejects.toMatchObject({
    code: "not_found",
  });
});

test("the wrong kind gives a navigable error, a missing item or bad required data never succeeds", async () => {
  const gh = standIn(root);
  const read = () => gh.forge.readIssue(repository, 42, gh.request());
  gh.answer(detail(pull));
  await expect(read()).rejects.toMatchObject({
    code: "not_found",
    message: "#42 is a pull request.",
  });
  gh.answer(detail(issue));
  await expect(gh.forge.readPullRequestFull(repository, 42, gh.request())).rejects.toMatchObject({
    code: "not_found",
    message: "#42 is an issue.",
  });
  gh.answer(detail(null));
  await expect(read()).rejects.toMatchObject({
    code: "not_found",
    message: "GitHub has no such issue or pull request, or this sign-in cannot see it.",
  });
  for (const bad of [{ title: null }, { number: 43 }]) {
    gh.answer(detail({ ...issue, ...bad }));
    await expect(read()).rejects.toMatchObject({ code: "forge_failed" });
  }
});

test("the last 100 commits, checks across three pages and unresolved threads from later pages win", async () => {
  const gh = standIn(root);
  const endpoint = "repos/acme/widget/commits/" + sha + "/check-runs?per_page=100&page=";
  const passed = { name: "ok", status: "completed", conclusion: "success" };
  const checks = (check_runs: unknown[]) => ({ json: { total_count: 250, check_runs } });
  const reviews = Array.from({ length: 50 }, (_, i) => ({
    id: "summary" + i,
    author,
    state: i === 0 ? "CHANGES_REQUESTED" : "APPROVED",
    submittedAt: date,
  }));
  const bodies = [
    { id: "review", body: "please fix" },
    ...reviews.map(({ id }, i) => ({ id, body: i === 0 ? "Explain " + token : "" })),
    comment,
  ];
  const full = {
    ...pull,
    commits: connection(
      Array(100).fill({ commit: { ...commit, messageHeadline: points(301) } }),
      null,
      400,
    ),
    latestReviews: connection(reviews),
    reviewRequests: connection([
      ...Array(21).fill({ requestedReviewer: author }),
      { requestedReviewer: { slug: "web" } },
    ]),
  };
  const old = { ...thread, id: "old", isResolved: true, comments: connection() };
  gh.answer(none, {
    Pull: detail(full),
    Threads: [threads(Array(100).fill(old), "more"), threads([thread, ...Array(49).fill(old)])],
    Bodies: Array.from({ length: Math.ceil(bodies.length / 10) }, (_, batch) =>
      answer({ nodes: bodies.slice(batch * 10, batch * 10 + 10) }),
    ),
    [endpoint + "1"]: checks(Array(100).fill(passed)),
    [endpoint + "2"]: checks(Array(100).fill(passed)),
    [endpoint + "3"]: checks([
      ...Array(47).fill(passed),
      { name: "pending", status: "queued" },
      { ...passed, name: points(201), conclusion: "failure" },
      { ...passed, name: "Waiting", conclusion: "action_required" },
    ]),
  });
  const result = await gh.forge.readPullRequestFull(repository, 42, gh.request());
  const parsed = methods["forge.pullRequest"].result.parse({
    repository: address,
    pullRequest: { ...result, sessions: [] },
  });
  expect(result).toMatchObject({
    state: "open",
    commitsTotal: 400,
    mergeMethods: ["merge", "squash"],
    viewer: { canEdit: true, canReview: true, canMerge: true },
    checks: {
      summary: "failed",
      truncated: true,
      held: 1,
      counts: { failed: 2, pending: 1, passed: 247 },
    },
    threadsMore: true,
  });
  expect(result.checks.items.slice(0, 3).map((c) => c.name)).toEqual([
    points(200),
    "Waiting",
    "pending",
  ]);
  expect(result.checks.items).toHaveLength(100);
  expect(result.commits).toHaveLength(100);
  expect(result.commits[0]).toMatchObject({ headline: points(300), id: sha, author });
  expect(result.reviews).toHaveLength(50);
  expect(parsed.pullRequest.reviews[0]).toMatchObject({
    state: "changes-requested",
    body: "Explain ***",
    cut: false,
  });
  expect(result.requestedReviewers).toHaveLength(20);
  expect(result.requestedTeams).toEqual([{ slug: "web" }]);
  expect(result.viewer.canRequestReviews).toBe(true);
  expect(result.threads).toHaveLength(100);
  expect(result.threads[0]).toMatchObject({
    resolved: false,
    side: "new",
    comments: [{ body: "please fix" }],
  });
  expect(result.threads[1]).toMatchObject({ resolved: true, canResolve: false });
  expect(JSON.parse(gh.api()[0]!.input).query).toContain("commits(last:100)");
  const pages = gh.api().filter(({ input }) => input.includes("query Threads"));
  expect(JSON.parse(pages.at(-1)!.input).variables.after).toBe("more");
});

test("choices page people and labels independently and keep 100 milestones of each state", async () => {
  const gh = standIn(root);
  const group = (value: unknown) => connection(Array(100).fill(value), "next");
  gh.answer(
    repo({
      labels: group(label),
      assignableUsers: group(author),
      open: group(milestone),
      closed: group({ ...milestone, state: "CLOSED" }),
    }),
  );
  const result = await gh.forge.listChoices(repository, gh.request());
  expect(gh.api()).toHaveLength(5);
  expect(result.labels.items).toHaveLength(500);
  expect(result.assignable.items).toHaveLength(500);
  expect(result.milestones.items).toHaveLength(200);
  for (const group of [result.labels, result.milestones, result.assignable])
    expect(group.more).toBe(true);
  expect(result.milestones.items[100]).toMatchObject({ state: "closed", dueOn: Date.parse(date) });
  gh.answer(
    {},
    {
      Choices: [
        repo({
          labels: connection(),
          assignableUsers: group(author),
          open: connection(),
          closed: connection(),
        }),
        repo({ assignableUsers: connection([author]) }),
      ],
    },
  );
  expect((await gh.forge.listChoices(repository, gh.request())).assignable.items).toHaveLength(101);
  expect(JSON.parse(gh.api().at(-1)!.input).variables).toMatchObject({
    getLabels: false,
    people: "next",
    first: false,
  });
});

test("review choices include repository teams only for organizations", async () => {
  const gh = standIn(root);
  for (const kind of ["User", "Organization", "Hidden"]) {
    gh.answer(
      {},
      {
        Choices: repo({
          owner: { __typename: kind === "Hidden" ? "Organization" : kind },
          assignableUsers: connection([author]),
          labels: connection(),
          open: connection(),
          closed: connection(),
        }),
        "repos/acme/widget/teams?per_page=100&page=1":
          kind === "Hidden" ? { status: 404 } : { status: 200, json: [{ slug: "web" }] },
      },
    );
    const result = await gh.forge.listChoices(repository, gh.request(), true);
    expect(result.assignable.items).toEqual([author]);
    expect(result.teams?.items).toEqual(kind === "Organization" ? [{ slug: "web" }] : undefined);
  }
});

test("continue reviewer logins and teams past five pages", async () => {
  const gh = standIn(root);
  const pages = Array.from({ length: 5 }, (_, i) =>
    repo({
      owner: { __typename: "Organization" },
      labels: connection(),
      open: connection(),
      closed: connection(),
      assignableUsers: connection(Array(100).fill(author), "people" + i),
    }),
  );
  const path = "repos/acme/widget/teams?per_page=100&page=";
  gh.answer(none, {
    Choices: [...pages, repo({ assignableUsers: connection([{ login: "sky" }]) })],
    ...Object.fromEntries(
      pages.map((_, i) => [path + (i + 1), { json: Array(100).fill({ slug: "early" }) }]),
    ),
    [path + 6]: { json: [{ slug: "later" }] },
  });
  const first = await gh.forge.listChoices(repository, gh.request(), true);
  expect(first.next).toBe("people4");
  expect(first.teams?.more).toBe(true);
  const last = await gh.forge.listChoices(repository, gh.request(), true, first.next, 5);
  expect(JSON.parse(gh.api().at(-2)!.input).variables.people).toBe("people4");
  expect(last.assignable.items).toEqual([{ login: "sky" }]);
  expect(last.teams?.items).toEqual([{ slug: "later" }]);
  expect(last.next).toBeUndefined();
});

test("the pull and thread reads find both ends of a chain even outside the recent page", async () => {
  const gh = standIn(root);
  const current = { ...pull, baseRefName: "grid", isCrossRepository: false };
  const parent = {
    ...current,
    number: 41,
    title: "Grid",
    headRefName: "grid",
    baseRefName: "main",
    state: "MERGED",
  };
  const child = {
    ...current,
    number: 43,
    title: "Colour",
    headRefName: "colour",
    baseRefName: "topic",
    isDraft: true,
  };
  gh.answer(none, {
    Pull: repo({
      issueOrPullRequest: current,
      defaultBranchRef: { name: "main" },
      recent: connection([{ ...child, number: 44, state: "CLOSED" }, current], "next"),
    }),
    Threads: repo({
      pullRequest: { reviewThreads: connection() },
      parent: connection([parent]),
      child: connection([child]),
    }),
    Chain: repo({ child: connection() }),
    Bodies: answer({ nodes: [comment] }),
  });
  const result = await gh.forge.readPullRequestFull(repository, 42, gh.request());
  expect(result.chain).toEqual([
    { number: 41, title: "Grid", state: "merged" },
    { number: 42, title: result.title, state: "open" },
    { number: 43, title: "Colour", state: "draft" },
  ]);
  const queries = gh
    .api()
    .filter(({ args }) => args[1] === "graphql")
    .map(({ input }) => JSON.parse(input));
  expect(queries[0].query).toContain("recent: pullRequests");
  expect(queries[1].query.match(/states:\[OPEN,MERGED\]/g)).toHaveLength(2);
  expect(queries[1].variables).toMatchObject({ parent: "grid", child: "topic" });
  expect(queries[2].variables).toEqual({
    owner: repository.owner,
    name: repository.name,
    child: "colour",
  });
});

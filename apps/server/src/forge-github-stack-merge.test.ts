import { vi, expect, test } from "vite-plus/test";
import { GitHub } from "./forge-github.ts";
import { TestClock } from "./test-sessions.ts";
import { executeStack, previewStack, type StackRemote } from "./forge-github-stack-merge.ts";
import { GhRunner, UncertainChange } from "./forge-run.ts";
import { MethodError } from "./method-error.ts";

function pull(number: number, baseRefName: string, headRefName: string) {
  const headRefOid = number.toString(16).padStart(40, "0");
  return {
    number,
    baseRefName,
    headRefName,
    headRefOid,
    title: "Layer " + number,
    state: "OPEN",
    isDraft: false,
    isCrossRepository: false,
    reviewDecision: "APPROVED",
    mergeStateStatus: "CLEAN",
    isInMergeQueue: false,
    autoMergeRequest: null,
    commits: { nodes: [{ commit: { oid: headRefOid, statusCheckRollup: { state: "SUCCESS" } } }] },
  };
}
function example() {
  const a = pull(1, "main", "a"),
    b = pull(2, "a", "b"),
    c = pull(3, "b", "c");
  const rows = [a, b, c];
  const writes: string[] = [];
  const settings = { truncated: false, automatic: false, mergeCommitAllowed: true, login: "river" };
  const remote: StackRemote = {
    repo: { owner: "demo", name: "app", host: "github.com" },
    login: "river",
    async destination(branch) {
      return {
        data: {
          viewer: { login: settings.login },
          repository: {
            nameWithOwner: "demo/app",
            ref: branch === "release" ? { name: branch } : null,
            pullRequests: { totalCount: 0 },
          },
        },
      };
    },
    async read(n) {
      return structuredClone({
        data: {
          viewer: { login: settings.login },
          repository: {
            nameWithOwner: "demo/app",
            viewerPermission: "WRITE",
            isArchived: false,
            mergeCommitAllowed: settings.mergeCommitAllowed,
            defaultBranchRef: { name: "main" },
            pullRequest: rows.find((row) => row.number === n),
            pullRequests: {
              nodes: rows,
              totalCount: rows.length,
              pageInfo: { hasNextPage: settings.truncated, endCursor: null },
            },
          },
        },
      });
    },
    async retarget(layer, base) {
      writes.push("base " + layer.number + " " + base);
      rows.find((row) => row.number === layer.number)!.baseRefName = base;
    },
    async merge(row, base) {
      writes.push("merge " + row.number + " " + base);
      rows.splice(
        rows.findIndex((value) => value.number === row.number),
        1,
      );
      if (settings.automatic) rows[0]!.baseRefName = base;
    },
  };
  return { remote, a, b, c, rows, settings, writes, preview: () => previewStack(remote, 2) };
}

test.each([false, true])(
  "preserves the next pull and reports even automatic base changes (%s)",
  async (automatic) => {
    const { remote, c, writes, rows, settings, preview } = example();
    settings.automatic = automatic;
    const plan = await preview();
    expect(plan.layers.map((row) => row.action)).toEqual(["merge", "merge", "retarget"]);
    const { steps } = await executeStack(remote, 2, plan);
    expect(steps.map((s) => [s.number, s.action, s.status])).toEqual([
      [1, "merge", "done"],
      [2, "retarget", "done"],
      [2, "merge", "done"],
      [3, "retarget", "done"],
    ]);
    expect(writes).toEqual(
      automatic
        ? ["merge 1 main", "merge 2 main"]
        : ["merge 1 main", "base 2 main", "merge 2 main", "base 3 main"],
    );
    expect(rows).toEqual([c]);
    expect(c.baseRefName).toBe("main");
  },
);

test("ambiguous, missing, incomplete, cyclic, cross-repository and overlong stacks have no preview", async () => {
  for (const change of [
    (s: ReturnType<typeof example>) => s.rows.push(pull(4, "a", "d")),
    (s: ReturnType<typeof example>) => s.rows.push(pull(4, "main", "a")),
    (s: ReturnType<typeof example>) => s.rows.shift(),
    (s: ReturnType<typeof example>) => (s.settings.truncated = true),
    (s: ReturnType<typeof example>) => (s.a.baseRefName = "c"),
    (s: ReturnType<typeof example>) => (s.b.isCrossRepository = true),
    (s: ReturnType<typeof example>) => (s.settings.mergeCommitAllowed = false),
    (s: ReturnType<typeof example>) => {
      for (let i = 4; i <= 11; i++) s.rows.push(pull(i, s.rows.at(-1)!.headRefName, "b" + i));
    },
  ]) {
    const s = example();
    change(s);
    await expect(s.preview()).rejects.toThrow();
    expect(s.writes).toEqual([]);
  }
});
test.each(["base", "head", "queue", "login", "draft", "reviews"])(
  "a changed %s stops before the first mutation",
  async (key) => {
    const { remote, a, b, c, writes, settings, preview } = example();
    const plan = await preview();
    if (key === "base") b.baseRefName = "main";
    if (key === "head") c.headRefOid = "a".repeat(40);
    if (key === "queue") a.isInMergeQueue = true;
    if (key === "login") settings.login = "other";
    if (key === "draft") a.isDraft = true;
    if (key === "reviews") a.reviewDecision = "CHANGES_REQUESTED";
    const { steps } = await executeStack(remote, 2, plan);
    expect(steps.map((s) => s.status)).toEqual(["failed", "skipped", "skipped", "skipped"]);
    expect(writes).toEqual([]);
  },
);
test("the changed base stands when the second pull fails checks", async () => {
  const { remote, b, c, writes, preview } = example();
  b.commits.nodes[0]!.commit.statusCheckRollup.state = "FAILURE";
  const { steps } = await executeStack(remote, 2, await preview());
  expect(steps.map((s) => s.status)).toEqual(["done", "done", "failed", "skipped"]);
  expect(steps[2]?.message).toContain("Checks");
  expect(writes).toEqual(["merge 1 main", "base 2 main"]);
  expect(c.baseRefName).toBe("b");
});
test.each(["lost", "refused", "pushed"])(
  "stops at a %s retarget without repeating it",
  async (reason) => {
    const { remote, b, writes, preview } = example();
    remote.retarget = async () => {
      writes.push("attempt");
      if (reason === "lost") throw new UncertainChange("forge_failed", "Lost reply.");
      if (reason === "refused") throw new MethodError("forge_conflict", "Refused.");
      b.headRefOid = "d".repeat(40);
      b.baseRefName = "main";
    };
    const { steps } = await executeStack(remote, 2, await preview());
    expect(steps.map((s) => s.status)).toEqual([
      "done",
      reason === "refused" ? "failed" : "uncertain",
      "skipped",
      "skipped",
    ]);
    expect(writes).toEqual(["merge 1 main", "attempt"]);
  },
);

test("the destination can be an independent release branch but never a missing prerequisite", async () => {
  const { remote, a, c, preview, writes } = example();
  a.baseRefName = "missing";
  await expect(preview()).rejects.toThrow("prerequisite");
  a.baseRefName = "release";
  const { steps } = await executeStack(remote, 2, await preview());
  expect(steps.every((step) => step.status === "done")).toBe(true);
  expect(writes).toEqual([
    "merge 1 release",
    "base 2 release",
    "merge 2 release",
    "base 3 release",
  ]);
  expect(c.baseRefName).toBe("release");
});

test("a successor entering the queue stops the stack before its base is changed", async () => {
  const { remote, b, preview, writes } = example();
  const merge = remote.merge;
  remote.merge = async (layer, base) => {
    await merge(layer, base);
    b.isInMergeQueue = true;
  };
  const { steps } = await executeStack(remote, 2, await preview());
  expect(steps.map((step) => step.status)).toEqual(["done", "failed", "skipped", "skipped"]);
  expect(steps[1]?.message).toContain("queued");
  expect(writes).toEqual(["merge 1 main"]);
});

test("reads all pages, sends a guarded merge and patches only the next base", async () => {
  const { a, b, c, remote } = example();
  const clock = new TestClock();
  const forge = new GitHub({ clock, log: vi.fn(), environment: async () => ({}) });
  const { repo, login } = remote;
  const request = { login, startedAt: clock.now(), signal: new AbortController().signal };
  forge.cache.signedInAs(login);
  const nameWithOwner = "Demo/App";
  const updated = { ...b, baseRefName: "main", mergeStateStatus: "BLOCKED" };
  const page = (
    current: typeof a,
    nodes: (typeof a)[],
    totalCount = nodes.length,
    endCursor: string | null = null,
  ) => ({
    data: {
      viewer: { login },
      repository: {
        nameWithOwner,
        viewerPermission: "WRITE",
        isArchived: false,
        mergeCommitAllowed: true,
        defaultBranchRef: { name: "main" },
        pullRequest: current,
        pullRequests: { nodes, totalCount, pageInfo: { hasNextPage: !!endCursor, endCursor } },
      },
    },
  });
  const pages = [
    page(b, [b, c], 3, "cursor"),
    page(b, [a], 3),
    page(a, [a, b, c]),
    page(b, [b, c]),
    page(updated, [updated, c]),
    page(updated, [updated, c]),
  ];
  const writes: object[] = [];
  const runner = vi
    .spyOn(GhRunner.prototype, "api")
    .mockImplementation(async (_request, operation, endpoint, parse, body, mutation) => {
      if (operation === "stackPath") return parse(pages.shift());
      if (operation === "pullTarget")
        return parse({
          data: {
            repository: {
              nameWithOwner,
              mergeCommitAllowed: true,
              squashMergeAllowed: false,
              rebaseMergeAllowed: false,
              issueOrPullRequest: { ...a, __typename: "PullRequest", id: "PR_1" },
            },
          },
        });
      writes.push({ method: mutation?.method, endpoint, body });
      if (operation === "merge") return parse({ merged: true, sha: "f".repeat(40) });
      if (operation === "retarget")
        return parse({
          number: 2,
          state: "open",
          base: { ref: "main", repo: { full_name: nameWithOwner } },
          head: { ref: "b", sha: b.headRefOid },
        });
      throw new Error("Unexpected operation");
    });
  try {
    const plan = await forge.previewStackMerge(repo, 2, request);
    expect(writes).toEqual([]);
    expect(runner.mock.calls[1]?.[4]).toMatchObject({ variables: { cursor: "cursor" } });
    const result = await forge.mergeStack(repo, 2, plan, request);
    expect(result.steps.map((step) => step.status)).toEqual(["done", "done", "failed", "skipped"]);
    expect(writes).toEqual([
      {
        method: "PUT",
        endpoint: "repos/demo/app/pulls/1/merge",
        body: { merge_method: "merge", sha: a.headRefOid },
      },
      { method: "PATCH", endpoint: "repos/demo/app/pulls/2", body: { base: "main" } },
    ]);
  } finally {
    runner.mockRestore();
  }
});

test("a lost merge response leaves the next base alone until a fresh read", async () => {
  const { remote, b, writes, preview } = example();
  remote.merge = async (row) => {
    writes.push("merge " + row.number);
    throw new UncertainChange("forge_failed", "Merge reply lost.");
  };
  const { steps } = await executeStack(remote, 2, await preview());
  expect(steps[0]).toMatchObject({ status: "uncertain", message: "Merge reply lost." });
  expect(steps.slice(1).every((step) => step.status === "skipped")).toBe(true);
  expect(writes).toEqual(["merge 1"]);
  expect(b.baseRefName).toBe("a");
});

import { methodExamples, methods } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { Forges, type Forge } from "./forge.ts";
import { ForgeCache, ForgeCursors } from "./forge-cache.ts";
import { ForgeLogs } from "./forge-log.ts";
import { forgePullWrites } from "./forge-pull-write.ts";
import { forgeWrites } from "./forge-write.ts";
import { checkoutOf, forgeReads, resolveForge } from "./forge-read.ts";
import { gitRunner } from "./git-run.ts";
import { GitTargets } from "./git-target.ts";
import { git, initRepository, testGitEnvironment } from "./git-test-support.ts";
import { MethodError } from "./method-error.ts";
import { repositoryKey } from "./repository-key.ts";
import { memoryDatabase } from "./test-connection.ts";
import { folder, root, useSessionServers } from "./test-session-server.ts";
import { TestClock } from "./test-sessions.ts";

useSessionServers();
vi.setConfig({ testTimeout: 30000 });
const target = { project: "project" };

function fixture() {
  const clock = new TestClock();
  const cache = new ForgeCache(clock);
  const login = "river";
  cache.signedInAs(login);
  const unused = async (): Promise<never> => {
    throw Error("unexpected call");
  };
  const issue = methods["forge.issue"].result.parse(methodExamples["forge.issue"].result[0]).issue;
  const pull = methods["forge.pullRequest"].result.parse(
    methodExamples["forge.pullRequest"].result[0],
  ).pullRequest;
  const choices = methods["forge.choices"].result.parse(methodExamples["forge.choices"].result[0]);
  const listIssues = vi.fn<Forge["listIssues"]>(async (_repo, _filter, cursor, limit, request) => {
    expect(request.folders).toContain(folder);
    const start = Number(cursor);
    return {
      items: Array.from({ length: limit }, (_, i) => ({ ...issue, number: start + i + 1 })),
      next: String(start + limit),
      total: 1200,
      unreadable: 0,
    };
  });
  const run = methods["forge.run"].result.parse(methodExamples["forge.run"].result[0]).run;
  const listRuns = vi.fn<Forge["listRuns"]>(async (_repo, filter, cursor, limit, request) => {
    expect(request.folders).toContain(folder);
    const start = Number(cursor);
    const total = filter.branch === "topic" ? 1000 : 1001;
    return {
      items: Array.from({ length: limit - 1 }, (_, i) => ({ ...run, number: start + i + 1 })),
      next: start + limit < total ? String(start + limit) : null,
      total,
      unreadable: 1,
      capped: false,
    };
  });
  const forge: Forge = {
    itemOf: () => null,
    readItems: async () => [],
    createIssue: async () => ({ issue }),
    editIssue: async () => issue,
    setIssueState: async () => issue,
    addComment: async () => issue.commentPage.items[0]!,
    setLabels: async () => issue.labels,
    setAssignees: async () => issue.assignees,
    setMilestone: async () => issue.milestone,
    addSubIssue: async () => issue.subIssues!,
    removeSubIssue: async () => issue.subIssues!,
    rerunRun: async () => run,
    approveRun: async () => run,
    cancelRun: async () => run,
    addLineComment: async () => issue.commentPage.items[0]!,
    reply: async () => issue.commentPage.items[0]!,
    restoreRateLimit: () => {},
    watchState: async () => {
      throw new Error("unexpected watch");
    },
    review: async () => ({ state: "approved", submittedAt: 0 }),
    setThreadResolved: async (_repo, _n, id, resolved) => ({ id, resolved }),
    editPullRequest: async () => pull,
    requestReviews: async () => ({ accepted: true }),
    revertPullRequest: async () => ({ number: 42 }),
    setDraft: async () => pull,
    updateBranch: async () => ({ accepted: true }),
    previewStackMerge: async () =>
      methods["forge.previewStackMerge"].result.parse(
        methodExamples["forge.previewStackMerge"].result[0],
      ),
    mergeStack: async () =>
      methods["forge.mergeStack"].result.parse(methodExamples["forge.mergeStack"].result[0]),
    merge: async () => ({ merged: true, commit: null }),
    setAutoMerge: async () => ({ enabled: false, method: null }),
    setPullRequestState: async () => pull,
    runBranch: async () => ({ branch: "topic" }),
    listRuns,
    downloadLog: async (_repo, job, sink, request) => {
      expect(request.folders).toContain(folder);
      await sink?.(Buffer.from("test " + job + "\nlast"));
    },
    readRun: async (_repo, id) => ({ ...run, id }),
    id: "github",
    cache,
    repositoryOf: (name) => ({ host: "test", owner: "bay", name }),
    account: async () => ({ state: "signed-in", login }),
    findPullRequest: unused,
    readPullRequest: unused,
    readComparison: async () => pull,
    createPullRequest: unused,
    defaultBranch: unused,
    listIssues,
    readIssue: async () => issue,
    listPullRequests: async () => ({ items: [pull], next: null, total: 1, unreadable: 0 }),
    readPullRequestFull: async () => pull,
    listChangedFiles: async () =>
      methods["forge.changedFiles"].result.parse(methodExamples["forge.changedFiles"].result[0]),
    readFileDiff: async () =>
      methods["forge.fileDiff"].result.parse(methodExamples["forge.fileDiff"].result[0]),
    readStartItem: async (_repo, kind, number) =>
      kind === "issue" ? { ...issue, number, url: null } : { ...pull, number, url: null },
    listChoices: async () => choices,
    listComments: async (_repo, _n, cursor) => ({
      items: Array(50).fill(issue.commentPage.items[0]),
      next: String(Number(cursor) + 50),
    }),
    readComment: async () => issue.commentPage.items[0]!,
  };
  const env = testGitEnvironment(root);
  initRepository(env, folder);
  git(env, folder, "remote", "add", "origin", "local");
  const db = memoryDatabase();
  const forges = new Forges({
    clock,
    forges: [forge],
    notOnForge: "unsupported",
    runGit: gitRunner({ clock, environment: async () => env }),
    targets: new GitTargets({ db, projects: { get: () => ({ path: folder }) } }),
  });
  return {
    db,
    forge,
    forges,
    env,
    clock,
    cache,
    read: forgeReads(forges, db),
    issue,
    pull,
    listRuns,
    listIssues,
  };
}

test("pull request actions follow the parent while publishing targets the fork", async () => {
  const { db, env, read, forge, forges } = fixture();
  const write = forgePullWrites(forges, db, { changed: vi.fn() });
  const review = vi.spyOn(forge, "review");
  const line = vi.spyOn(forge, "addLineComment");
  const comment = vi.spyOn(forge, "addComment");
  const choices = vi.spyOn(forge, "listChoices");
  try {
    git(env, folder, "remote", "add", "upstream", "parent");
    git(env, folder, "config", "branch.main.remote", "upstream");
    git(env, folder, "config", "remote.pushDefault", "origin");
    expect((await read["forge.pullRequests"]({ target })).repository.name).toBe("parent");
    const { repository, pullRequest } = await read["forge.pullRequest"]({ target, number: 42 });
    expect(repository.name).toBe("parent");
    const item = { target, repository, login: "river", number: pullRequest.number };
    const commit = pullRequest.headCommit;
    await write["forge.review"]({ ...item, commit, event: "approve", body: "", comments: [] });
    await write["forge.lineComment"]({
      ...item,
      commit,
      path: "a",
      line: 2,
      side: "new",
      body: "Hi",
    });
    await forgeWrites(forges)["forge.addComment"]({ ...item, body: "Thanks" });
    await read["forge.choices"]({ target, reviewers: true });
    for (const call of [review, line, comment, choices]) {
      expect(call).toHaveBeenCalledOnce();
      expect(call.mock.calls[0]![0]).toEqual({ host: "test", owner: "bay", name: "parent" });
    }
    const issue = await read["forge.issue"]({ target, number: 41 });
    await expect(
      write["forge.reply"]({ ...item, repository: issue.repository, thread: "t", body: "Hi" }),
    ).rejects.toMatchObject({ code: "forge_conflict" });
    await forgeWrites(forges)["forge.addComment"]({
      ...item,
      repository: issue.repository,
      number: 41,
      body: "Hi",
    });
    expect(comment.mock.calls[1]![0].name).toBe("local");
    expect((await forges.forTarget(target, forges.request())).remote).toBe("origin");
  } finally {
    db.close();
  }
});

test.each(["issue", "pullRequest"] as const)(
  "%s comment pages and whole comments follow the item across split remotes",
  async (kind) => {
    const { db, env, read, forge, issue, pull } = fixture();
    try {
      git(env, folder, "remote", "add", "upstream", "parent");
      git(env, folder, "config", "branch.main.remote", "upstream");
      git(env, folder, "config", "remote.pushDefault", "origin");
      const item = { target, number: 41 };
      const note = issue.commentPage.items[0]!;
      const commentPage = { items: Array(50).fill(note), next: "after-50" };
      forge.readIssue = async () => ({ ...issue, commentPage });
      forge.readPullRequestFull = async () => ({ ...pull, commentPage });
      const first =
        kind === "issue"
          ? (await read["forge.issue"](item)).issue
          : (await read["forge.pullRequest"](item)).pullRequest;
      const repo = expect.objectContaining({ name: kind === "issue" ? "local" : "parent" });
      const last = { ...note, id: "last" };
      const list = vi.spyOn(forge, "listComments").mockResolvedValue({ items: [last], next: null });
      const whole = vi.spyOn(forge, "readComment").mockResolvedValue(last);
      const params = methods["forge.comments"].params.parse({
        ...item,
        kind,
        cursor: first.commentPage.next,
      });
      expect(params.kind).toBe(kind);
      const page = await read["forge.comments"](params);
      expect(page).toEqual({ items: [last], next: null });
      expect(list).toHaveBeenCalledWith(repo, 41, "after-50", expect.anything());
      const comment = methods["forge.comment"].params.parse({ target, kind, id: last.id });
      expect(comment.kind).toBe(kind);
      await read["forge.comment"](comment);
      expect(whole).toHaveBeenCalledWith(repo, last.id, expect.anything());
    } finally {
      db.close();
    }
  },
);

test("a changed owner stops before the sign-in read", async () => {
  const { db, forge, forges } = fixture();
  const account = vi.spyOn(forge, "account");
  const repository = { forge: forge.id, owner: "other", name: "local" };
  try {
    await expect(
      forgeWrites(forges)["forge.addComment"]({
        target,
        repository,
        login: "river",
        number: 41,
        body: "hello",
      }),
    ).rejects.toMatchObject({ code: "forge_conflict" });
    expect(account).not.toHaveBeenCalled();
  } finally {
    db.close();
  }
});

test("each write reaches the selected forge once on the request used to check the sign-in", async () => {
  const { db, forge, forges, cache } = fixture();
  const write = { ...forgeWrites(forges), ...forgePullWrites(forges, db, { changed: vi.fn() }) };
  const read = vi.spyOn(cache, "read");
  const account = vi.spyOn(forge, "account");
  const destination = {
    target,
    repository: { forge: forge.id, owner: "bay", name: "local" },
    login: "river",
  };
  const item = { ...destination, number: 41 };
  const operations = [
    "createIssue",
    "editIssue",
    "setIssueState",
    "addComment",
    "setLabels",
    "setAssignees",
    "setMilestone",
    "addSubIssue",
    "removeSubIssue",
    "rerunRun",
    "approveRun",
    "cancelRun",
    "addLineComment",
    "reply",
    "review",
    "setThreadResolved",
    "editPullRequest",
    "requestReviews",
    "revertPullRequest",
    "setDraft",
    "updateBranch",
    "merge",
    "setAutoMerge",
    "setPullRequestState",
  ] as const;
  const calls = operations.map((name) => vi.spyOn(forge, name));
  try {
    await write["forge.createIssue"]({
      ...destination,
      title: "new",
      body: "",
      labels: [],
      assignees: [],
      milestone: null,
      parent: null,
    });
    await write["forge.editIssue"]({ ...item, title: "edit", expectedUpdatedAt: 0 });
    await write["forge.setIssueState"]({ ...item, state: "open" });
    await write["forge.addComment"]({ ...item, body: "hi" });
    await write["forge.setLabels"]({ ...item, labels: [] });
    await write["forge.setAssignees"]({ ...item, assignees: [] });
    await write["forge.setMilestone"]({ ...item, milestone: null });
    await write["forge.addSubIssue"]({ ...item, child: 1 });
    await write["forge.removeSubIssue"]({ ...item, child: 1 });
    await write["forge.rerunRun"]({ ...destination, run: "1", failedOnly: true });
    await write["forge.approveRun"]({ ...destination, run: "1", headCommit: "a".repeat(40) });
    await write["forge.cancelRun"]({ ...destination, run: "1" });
    const commit = "a".repeat(40);
    await write["forge.lineComment"]({
      ...item,
      commit,
      path: "a",
      line: 2,
      side: "new",
      body: "Hi",
    });
    await write["forge.reply"]({ ...item, thread: "t", body: "Reply" });
    await write["forge.review"]({ ...item, commit, event: "approve", body: "", comments: [] });
    await write["forge.resolveThread"]({ ...item, thread: "t", resolved: true });
    await write["forge.editPullRequest"]({ ...item, body: "", expectedUpdatedAt: 0 });
    await write["forge.requestReviews"]({ ...item, reviewers: ["sky"], teams: [], remove: false });
    await write["forge.revertPullRequest"]({ ...item, title: "Revert", body: "", draft: false });
    await write["forge.setDraft"]({ ...item, draft: true });
    await write["forge.updateBranch"]({ ...item, expectedHead: commit });
    await write["forge.merge"]({ ...item, method: "merge", expectedHead: commit });
    await write["forge.setAutoMerge"]({ ...item, enabled: false });
    await write["forge.setPullRequestState"]({ ...item, state: "open" });
    expect(read).not.toHaveBeenCalled();
    expect(account).toHaveBeenCalledTimes(calls.length);
    for (const [index, call] of calls.entries()) {
      expect(call).toHaveBeenCalledOnce();
      const args = call.mock.calls[0]!;
      expect(args[0]).toEqual({ host: "test", owner: "bay", name: "local" });
      const [request, refresh] = account.mock.calls[index]!;
      expect(refresh).toBe(true);
      expect(request.folders).toContain(folder);
      expect(args.at(-1)).toBe(request);
    }
  } finally {
    db.close();
  }
});

test("a read for a confirmed account reaches the forge only while that account is signed in", async () => {
  const { db, forge, forges, read } = fixture();
  const readIssue = vi.spyOn(forge, "readIssue");
  try {
    const checkout = await checkoutOf(await resolveForge(forges, target));
    const repository = { forge: forge.id, owner: "bay", name: "local" };
    const readAs = (login: string) =>
      read["forge.issue"]({ target, number: 41, expected: { repository, login, checkout } });
    await expect(readAs("harbour")).rejects.toMatchObject({ code: "forge_conflict" });
    expect(readIssue).not.toHaveBeenCalled();
    expect(await readAs("river")).toMatchObject({ repository });
    expect(readIssue).toHaveBeenCalledOnce();
  } finally {
    db.close();
  }
});

test("callers sharing an invalidated page get the same fresh read", async () => {
  const { db, cache, read, listIssues } = fixture();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reads = vi.spyOn(cache, "read");
  listIssues.mockImplementationOnce(async () => {
    await held;
    return { items: [], next: null, total: 0, unreadable: 0 };
  });
  try {
    const list = () => read["forge.issues"]({ target, limit: 1 });
    const pending = Promise.all([list(), list()]);
    await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(2), { timeout: 10000 });
    expect(listIssues).toHaveBeenCalledTimes(1);
    cache.invalidate();
    release();
    const [first, second] = await pending;
    expect(first.items).toHaveLength(1);
    expect(second).toEqual(first);
    expect(listIssues).toHaveBeenCalledTimes(2);
  } finally {
    release();
    db.close();
  }
});

test("a forge without gh serves every method, caps searches at 1,000 and keeps paging comments", async () => {
  const { db, read, listIssues } = fixture();
  try {
    const item = { target, number: 41 };
    const issue = await read["forge.issue"](item);
    expect(issue.issue.number).toBe(41);
    expect((await read["forge.choices"]({ target })).labels.items).toHaveLength(1);
    expect((await read["forge.pullRequests"]({ target })).items[0]!.number).toBe(42);
    expect((await read["forge.pullRequest"]({ target, number: 42 })).pullRequest.number).toBe(42);
    const comment = issue.issue.commentPage.items[0]!;
    expect(await read["forge.comment"]({ target, id: comment.id })).toEqual({ comment });
    let cursor: string | undefined;
    for (let i = 0; i < 21; i++) {
      const page = await read["forge.comments"]({ ...item, cursor });
      expect(page.items).toHaveLength(50);
      expect(page.next).toBeTruthy();
      cursor = page.next!;
    }
    cursor = undefined;
    for (let i = 0; i < 21; i++) {
      const page = await read["forge.issues"]({ target, limit: 49, cursor });
      expect(page.items[0]!.number).toBe(i * 49 + 1);
      expect(page.capped).toBe(i === 20);
      expect(page.total).toBe(1200);
      if (i === 20) {
        expect(page.next).toBeNull();
        expect(page.items.at(-1)!.number).toBe(1000);
      }
      cursor = page.next!;
    }
    expect(listIssues.mock.calls.at(-1)![3]).toBe(20);
  } finally {
    db.close();
  }
});

test("only the same list, repository, filter, page size and server accept the cursor", async () => {
  const { db, read, env, forges, listIssues } = fixture();
  try {
    const cursor = (await read["forge.issues"]({ target })).next!;
    expect(
      (
        await read["forge.issues"]({
          target,
          filter: { state: "open", sort: "updated" },
          limit: 30,
          cursor,
        })
      ).items[0]!.number,
    ).toBe(31);
    const comments = await read["forge.comments"]({ target, number: 2 });
    for (const call of [
      () => read["forge.pullRequests"]({ target, cursor }),
      () => read["forge.issues"]({ target, cursor, limit: 29 }),
      () => read["forge.issues"]({ target, cursor, filter: { state: "closed" } }),
      () => read["forge.comments"]({ target, number: 1, cursor: comments.next! }),
      () => forgeReads(forges, db)["forge.issues"]({ target, cursor }),
    ])
      await expect(call()).rejects.toMatchObject({
        code: "invalid_params",
        message: "This list changed. Load it again from the start.",
      });
    git(env, folder, "remote", "set-url", "origin", "different");
    await expect(read["forge.issues"]({ target, cursor })).rejects.toMatchObject({
      code: "invalid_params",
    });
    expect(listIssues).toHaveBeenCalledTimes(2);
  } finally {
    db.close();
  }
});

test("run reads use the forge and count unreadable rows towards the cap", async () => {
  const { db, read, listRuns, forges, env } = fixture();
  try {
    const { run } = await read["forge.run"]({ target, run: "1001" });
    expect(run.jobs[0]!.steps[0]!.name).toBe("Compile");
    const list = read["forge.runs"];
    const first = await list({ target });
    expect(listRuns.mock.calls[0]!.slice(1, 4)).toEqual([{}, null, 30]);
    const cursor = first.next!;
    for (const call of [
      () => list({ target, cursor, limit: 31 }),
      () => list({ target, cursor, filter: { event: "push" } }),
      () => list({ target, cursor: cursor + "x" }),
      () => read["forge.issues"]({ target, cursor }),
      () => forgeReads(forges, db)["forge.runs"]({ target, cursor }),
    ])
      await expect(call()).rejects.toMatchObject({
        code: "invalid_params",
        message: "This list changed. Load it again from the start.",
      });
    let next: string | undefined;
    for (let i = 0; i < 20; i++) {
      const page = await list({ target, limit: 50, cursor: next });
      expect(page.items[0]!.number).toBe(i * 50 + 1);
      expect(page.unreadable).toBe(1);
      expect(page.total).toBe(1001);
      expect(page.capped).toBe(i === 19);
      expect(page.next === null).toBe(i === 19);
      next = page.next ?? undefined;
    }
    git(env, folder, "remote", "set-url", "origin", "different");
    await expect(list({ target, cursor })).rejects.toMatchObject({ code: "invalid_params" });
  } finally {
    db.close();
  }
});

test("run caches distinguish ids and effective filters and refresh both the list and head", async () => {
  const { db, forges, read, listRuns } = fixture();
  const branch = vi.spyOn(forges.provider("github"), "runBranch");
  try {
    for (const run of ["11", "12", "11"])
      expect((await read["forge.run"]({ target, run })).run.id).toBe(run);
    const list = read["forge.runs"];
    const params = { target, filter: { pullRequest: 42 } };
    await list(params);
    await list(params);
    expect(listRuns).toHaveBeenCalledTimes(1);
    expect(branch).toHaveBeenCalledTimes(1);
    const fresh = await list({ ...params, refresh: true });
    expect(listRuns).toHaveBeenCalledTimes(2);
    expect(branch).toHaveBeenCalledTimes(2);
    await list({ target, filter: { pullRequest: 42, event: "push" } });
    expect(listRuns).toHaveBeenCalledTimes(3);
    branch.mockResolvedValue({ branch: "moved" });
    await expect(list({ ...params, cursor: fresh.next! })).rejects.toMatchObject({
      code: "invalid_params",
    });
    expect((await list(params)).total).toBe(29);
    expect(listRuns.mock.calls.at(-1)![1]).toEqual({ branch: "moved", pullRequest: 42 });
  } finally {
    branch.mockRestore();
    db.close();
  }
});

test("file reads reject a push after opening the pull request or during the read", async () => {
  const { db, forge, read } = fixture();
  try {
    const { pullRequest, repository } = await read["forge.pullRequest"]({ target, number: 42 });
    const { headCommit, base } = pullRequest;
    const params = methods["forge.changedFiles"].params.parse({
      target,
      number: 42,
      comparison: { headCommit, base, repository },
    });
    const moved = { ...pullRequest, headCommit: "b".repeat(40) };
    const current = vi.spyOn(forge, "readComparison").mockResolvedValue(moved);
    const diff = methods["forge.fileDiff"].params.parse({ ...params, path: "lib/a" });
    const changed = { code: "invalid_params" };
    await expect(read["forge.fileDiff"](diff)).rejects.toMatchObject(changed);
    await expect(read["forge.changedFiles"](params)).rejects.toMatchObject(changed);
    current.mockResolvedValueOnce(pullRequest);
    await expect(read["forge.fileDiff"](diff)).rejects.toMatchObject(changed);
    current.mockResolvedValue(pullRequest);
    const page = await read["forge.changedFiles"](params);
    const patches = vi.spyOn(forge, "readFileDiff");
    await read["forge.fileDiff"](diff);
    const since = "d".repeat(40);
    await read["forge.fileDiff"]({ ...diff, since });
    expect(patches).toHaveBeenCalledTimes(2);
    expect(patches.mock.calls[1]?.[4]).toEqual({ since, head: headCommit });
    patches.mockRestore();
    const other = {
      ...diff,
      comparison: { headCommit, base, repository: { ...repository, name: "other" } },
    };
    await expect(read["forge.fileDiff"](other)).rejects.toMatchObject(changed);
    await expect(read["forge.changedFiles"](other)).rejects.toMatchObject(changed);
    current.mockResolvedValue(moved);
    const next = { ...params, comparison: { base, repository, headCommit: moved.headCommit } };
    await expect(read["forge.changedFiles"]({ ...next, cursor: page.next! })).rejects.toMatchObject(
      changed,
    );
    const list = vi.spyOn(forge, "listChangedFiles");
    const file = vi.spyOn(forge, "readFileDiff");
    await read["forge.fileDiff"]({ ...next, path: diff.path });
    expect(file).toHaveBeenCalledOnce();
    await read["forge.changedFiles"](next);
    expect(list).toHaveBeenCalledOnce();
  } finally {
    db.close();
  }
});

test("file cursors are bound to the repository, number, method, page size and server", async () => {
  const { db, read, forges, env } = fixture();
  const issue = vi.spyOn(ForgeCursors.prototype, "issue");
  try {
    const params = { target, number: 42 };
    const files = read["forge.changedFiles"];
    const page = await files(params);
    expect(page.items[0]!.oldPath).toBe("src/a");
    expect(page.next).not.toBe("next-files");
    expect((await read["forge.fileDiff"]({ ...params, path: "lib/a" })).shown).toBe(true);
    for (const kind of ["issue", "pullRequest"] as const) {
      const { text } = await read["forge.startText"]({ ...params, kind });
      expect(text).toContain(kind === "issue" ? "issue #42" : "pull request #42");
    }
    const cursor = page.next!;
    const signer = issue.mock.instances[0] as ForgeCursors;
    const repo = repositoryKey({ host: "test", owner: "bay", name: "local" });
    const binding = ["github", repo, "forge.changedFiles", params.number];
    expect(signer.open(JSON.stringify([...binding, 100]), cursor).after).toBe("next-files");
    expect(await files({ ...params, cursor })).toEqual(page);
    const stale = {
      code: "invalid_params",
      message: "This list changed. Load it again from the start.",
    };
    const otherSize = signer.issue(JSON.stringify([...binding, 50]), "next-files")!;
    await expect(files({ ...params, cursor: otherSize })).rejects.toMatchObject(stale);
    await expect(files({ ...params, cursor, number: 41 })).rejects.toMatchObject(stale);
    await expect(read["forge.comments"]({ ...params, cursor })).rejects.toMatchObject(stale);
    await expect(
      forgeReads(forges, db)["forge.changedFiles"]({ ...params, cursor }),
    ).rejects.toMatchObject(stale);
    git(env, folder, "remote", "set-url", "origin", "different");
    await expect(files({ ...params, cursor })).rejects.toMatchObject(stale);
  } finally {
    issue.mockRestore();
    db.close();
  }
});

test("range and search use one request each, with the same forge, folders and account on a hit", async () => {
  const { db, forge, forges, clock } = fixture();
  const logs = new ForgeLogs(forges, clock, root, process.getuid!());
  const account = vi.spyOn(forge, "account");
  const download = vi.spyOn(forge, "downloadLog");
  const request = vi.spyOn(forges, "request");
  try {
    const input = { target, job: "2" };
    expect(await logs.handlers["forge.log"]({ ...input, from: -1, count: 1 })).toEqual({
      lines: [{ line: 2, text: "last", time: null, cut: false }],
      total: 2,
      dropped: 0,
      complete: true,
      more: false,
    });
    expect(await logs.handlers["forge.logSearch"]({ ...input, text: "Test 2" })).toEqual({
      matches: [1],
      more: false,
    });
    expect(request).toHaveBeenCalledTimes(2);
    for (const i of [0, 1]) {
      expect(account.mock.calls[i]![0]).toBe(request.mock.results[i]!.value);
      expect(download.mock.calls[i]![3]).toBe(request.mock.results[i]!.value);
    }
    expect(download.mock.calls[1]![2]).toBeNull();
  } finally {
    await logs.close();
    db.close();
  }
});

test.each([119999, 120000])(
  "a cached range still observes the original deadline after %i ms",
  async (elapsed) => {
    const { db, forge, forges, clock } = fixture();
    const logs = new ForgeLogs(forges, clock, root, process.getuid!());
    try {
      const input = { target, job: "2", from: 1, count: 1 };
      await logs.handlers["forge.log"](input);
      vi.spyOn(forge, "downloadLog").mockImplementationOnce(async (_repo, _job, sink) => {
        expect(sink).toBeNull();
        clock.jump(elapsed);
      });
      const range = logs.handlers["forge.log"](input);
      if (elapsed === 120000) await expect(range).rejects.toMatchObject({ code: "timed_out" });
      else expect((await range).lines[0]?.text).toBe("test 2");
    } finally {
      await logs.close();
      db.close();
    }
  },
);

test("a rate limit that begins during a cache hit stops the log handler", async () => {
  const { db, forge, forges, clock } = fixture();
  const logs = new ForgeLogs(forges, clock, root, process.getuid!());
  try {
    const params = { target, job: "2", from: 1, count: 1 };
    await logs.handlers["forge.log"](params);
    vi.spyOn(forge, "downloadLog").mockImplementationOnce(async () => {
      vi.spyOn(forge.cache, "checkLimit").mockImplementation(() => {
        throw new MethodError("forge_rate_limited", "Wait.");
      });
    });
    await expect(logs.handlers["forge.log"](params)).rejects.toMatchObject({
      code: "forge_rate_limited",
    });
  } finally {
    await logs.close();
    db.close();
  }
});

test("an aborted reader starts no load after the account wait", async () => {
  const { db, forge, read, listIssues } = fixture();
  const controller = new AbortController();
  vi.spyOn(forge, "account").mockImplementationOnce(async () => {
    controller.abort();
    return { state: "signed-in", login: "river" };
  });
  try {
    await expect(read["forge.issues"]({ target, signal: controller.signal })).rejects.toMatchObject(
      { name: "AbortError" },
    );
    expect(listIssues).not.toHaveBeenCalled();
  } finally {
    db.close();
  }
});

test.each([true, false])(
  "aborting a reader cancels the shared load only without another reader (joined %s)",
  async (joined) => {
    const { db, cache, read, listIssues } = fixture();
    const controller = new AbortController();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reads = vi.spyOn(cache, "read");
    listIssues.mockImplementationOnce(async () => {
      await held;
      return { items: [], next: null, total: 0, unreadable: 0 };
    });
    try {
      const first = read["forge.issues"]({ target, signal: controller.signal });
      await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(1), { timeout: 10000 });
      const second = joined ? read["forge.issues"]({ target }) : undefined;
      if (joined)
        await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(2), { timeout: 10000 });
      controller.abort();
      await expect(first).rejects.toBe(controller.signal.reason);
      expect(listIssues.mock.calls[0]![4].signal.aborted).toBe(!joined);
      release();
      if (second) expect((await second).items).toEqual([]);
      expect(listIssues).toHaveBeenCalledOnce();
    } finally {
      release();
      db.close();
    }
  },
);

test("cancelling a log read during account resolution prevents download", async () => {
  const { db, forge, forges, clock } = fixture();
  const logs = new ForgeLogs(forges, clock, root, process.getuid!());
  const controller = new AbortController();
  const download = vi.spyOn(forge, "downloadLog");
  vi.spyOn(forge, "account").mockImplementationOnce(async () => {
    controller.abort();
    return { state: "signed-in", login: "river" };
  });
  try {
    await expect(
      logs.handlers["forge.log"]({
        target,
        job: "2",
        from: 1,
        count: 1,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(download).not.toHaveBeenCalled();
  } finally {
    await logs.close();
    db.close();
  }
});

test("review choices continue teams alone without restarting people or reusing the first page", async () => {
  const { db, read, forge } = fixture();
  try {
    const choices = vi.spyOn(forge, "listChoices");
    const page = methods["forge.choices"].result.parse(methodExamples["forge.choices"].result[0]);
    choices
      .mockResolvedValueOnce({ ...page, teams: { items: [], more: true } })
      .mockResolvedValueOnce({ ...page, teams: { items: [{ slug: "last" }], more: false } });
    const params = { target, reviewers: true };
    const first = await read["forge.choices"](params);
    expect(first.next).toBeTruthy();
    const last = await read["forge.choices"]({ ...params, cursor: first.next });
    expect(choices.mock.calls[1]?.slice(2)).toEqual([true, "", 5]);
    expect(last.teams?.items).toEqual([{ slug: "last" }]);
    expect(last.next).toBeUndefined();
    await expect(read["forge.choices"]({ ...params, cursor: "bad" })).rejects.toMatchObject({
      code: "invalid_params",
    });
  } finally {
    db.close();
  }
});

test("stack calls require negotiation and resolve the account again before any write", async () => {
  const { db, forge, forges, cache } = fixture();
  const writes = forgePullWrites(forges, db, { changed: vi.fn() });
  const preview = writes["forge.previewStackMerge"];
  const merge = writes["forge.mergeStack"];
  const destination = {
    target,
    repository: { forge: forge.id, owner: "bay", name: "local" },
    login: "river",
    number: 42,
  };
  const call = { features: ["github-stack-merge"] };
  const sent = vi.spyOn(forge, "mergeStack");
  const invalidate = vi.spyOn(cache, "invalidate");
  try {
    await expect(preview(destination, {})).rejects.toMatchObject({ code: "unsupported" });
    const plan = await preview(destination, call);
    const confirmed = { ...destination, ...plan };
    await expect(merge(confirmed, {})).rejects.toMatchObject({ code: "unsupported" });
    await expect(merge({ ...confirmed, login: "other" }, call)).rejects.toThrow();
    expect(sent).not.toHaveBeenCalled();
    const result = await merge(confirmed, call);
    expect(result.steps.map((step) => step.status)).toEqual(["done", "done", "failed", "skipped"]);
    expect(sent).toHaveBeenCalledOnce();
    expect(invalidate).toHaveBeenCalledWith({ host: "test", owner: "bay", name: "local" });
  } finally {
    db.close();
  }
});

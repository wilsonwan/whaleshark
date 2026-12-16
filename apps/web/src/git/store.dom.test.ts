import { sampleLink } from "./mock-pull-requests";
import { errorCode } from "@whaleshark/protocol";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { appFailures } from "../sessions/project-actions";
import { getCommitDraft, resetCommitDrafts, setCommitDraft } from "./drafts";
import { fileLists, type FileRow, type ListName } from "./model";
import type { MockFile, MockRepositoryInit } from "./mock-repository";
import { createMockGitSource, type MockGitOptions } from "./mock-source";
import { createGitStore, type GitStore } from "./store";

afterEach(() => {
  resetCommitDrafts();
  vi.useRealTimers();
});

const head = "1".repeat(40);

async function flush() {
  for (let turn = 0; turn < 10; turn++) await Promise.resolve();
}

const files: MockFile[] = [
  { path: "a.txt", head: "1\n2\n3\n", index: "1\n2\n3\n", worktree: "1\n2\nthree\n" },
  { path: "b.txt", worktree: "new\n" },
  { path: "c.txt", head: "x\n", index: "y\n", worktree: "y\n" },
  { path: "old.txt", head: "moved\n" },
  { path: "new.txt", index: "moved\n", worktree: "moved\n" },
];

function repository(change: MockRepositoryInit = {}): MockRepositoryInit {
  return {
    head,
    upstream: { name: "origin/main", ahead: 1, behind: 0 },
    files: files.map((file) => ({ ...file })),
    ...change,
  };
}

function setup(change: MockRepositoryInit = {}, options: Partial<MockGitOptions> = {}) {
  const source = createMockGitSource({
    repositories: { s1: repository(change), s2: repository() },
    ...options,
  });
  const store = createGitStore(source, "s1");
  return { source, store };
}

async function started(change: MockRepositoryInit = {}, options: Partial<MockGitOptions> = {}) {
  const made = setup(change, options);
  made.store.attach();
  await made.store.afterFirstRead();
  return made;
}

function repositoryOf(store: GitStore) {
  const { status } = store.getSnapshot();
  if (status.kind !== "shown" || !status.status.repository) throw new Error("No status shown");
  return status.status.repository;
}

function rowOf(store: GitStore, list: ListName, path: string): FileRow {
  const row = fileLists(repositoryOf(store))[list].find((candidate) => candidate.path === path);
  if (!row) throw new Error(`No ${list} row ${path}`);
  return row;
}

const listed = (store: GitStore, list: ListName) =>
  fileLists(repositoryOf(store))[list].map((row) => row.path);

const callsOf = (source: ReturnType<typeof setup>["source"], action: string) =>
  source.calls.filter((call) => call.action === action);

describe("the first read", () => {
  test("starts loading, and shows the status once it arrives", async () => {
    const { store } = setup();
    expect(store.getSnapshot().status).toEqual({ kind: "loading" });
    store.attach();
    await store.afterFirstRead();
    expect(listed(store, "staged")).toEqual(["c.txt", "new.txt"]);
    expect(listed(store, "changes")).toEqual(["a.txt", "b.txt"]);
  });

  test("a folder that is not a repository shows a status with no repository", async () => {
    const source = createMockGitSource({ repositories: { s1: null } });
    const store = createGitStore(source, "s1");
    store.attach();
    await store.afterFirstRead();
    expect(store.getSnapshot().status).toMatchObject({
      kind: "shown",
      status: { repository: null },
    });
  });

  test("a failed read keeps the status shown before it as the last one", async () => {
    const { source, store } = await started();
    source.fail({ action: "status", code: errorCode.gitUnavailable, message: "Git is missing." });
    store.refresh();
    await vi.waitFor(() => expect(store.getSnapshot().status.kind).toBe("failed"));
    const { status } = store.getSnapshot();
    expect(status).toMatchObject({
      failure: { message: "Git is missing." },
      lastShown: { folder: expect.any(String) },
    });
  });

  test("retry shows a failed read as loading until it answers", async () => {
    const { source, store } = await started();
    source.fail({ action: "status", code: "x", message: "No.", once: true });
    store.refresh();
    await vi.waitFor(() => expect(store.getSnapshot().status.kind).toBe("failed"));
    source.setHold(true);
    store.retry();
    expect(store.getSnapshot().status.kind).toBe("loading");
    source.pending()[0]!.release();
    await vi.waitFor(() => expect(store.getSnapshot().status.kind).toBe("shown"));
  });
});

describe("when the status is read", () => {
  test("on attach, on window focus, and when the app connects again", async () => {
    const { source } = await started();
    expect(callsOf(source, "status")).toHaveLength(1);
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(callsOf(source, "status")).toHaveLength(2));
    source.setConnected(false);
    expect(callsOf(source, "status")).toHaveLength(2);
    source.setConnected(true);
    await vi.waitFor(() => expect(callsOf(source, "status")).toHaveLength(3));
  });

  test("when the agent's turn ends, and not when it starts", async () => {
    const { source, store } = await started();
    store.observeSession(false);
    store.observeSession(true);
    expect(callsOf(source, "status")).toHaveLength(1);
    store.observeSession(false);
    await vi.waitFor(() => expect(callsOf(source, "status")).toHaveLength(2));
  });

  test("not again for a turn that ended while the view was hidden, since showing it reads", async () => {
    const { source, store } = setup();
    const hide = store.attach();
    await store.afterFirstRead();
    store.observeSession(true);
    hide();
    store.attach();
    store.observeSession(false);
    await vi.waitFor(() => expect(store.getSnapshot().status.kind).toBe("shown"));
    await flush();
    await flush();
    expect(callsOf(source, "status")).toHaveLength(2);
  });

  test("when the agent needs the user and then finishes, as one turn", async () => {
    const { source, store } = await started();
    store.observeSession(true);
    store.observeSession(true);
    store.observeSession(false);
    await vi.waitFor(() => expect(callsOf(source, "status")).toHaveLength(2));
  });

  test("not while the view is not attached", async () => {
    const { source, store } = setup();
    store.observeSession(true);
    store.observeSession(false);
    window.dispatchEvent(new Event("focus"));
    expect(source.calls).toEqual([]);
    const detach = store.attach();
    await store.afterFirstRead();
    detach();
    expect(store.isAttached()).toBe(false);
    window.dispatchEvent(new Event("focus"));
    source.setConnected(false);
    source.setConnected(true);
    expect(callsOf(source, "status")).toHaveLength(1);
  });

  test("never on a timer", async () => {
    vi.useFakeTimers();
    const { source, store } = setup();
    store.attach();
    await store.afterFirstRead();
    vi.advanceTimersByTime(60 * 60 * 1000);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(callsOf(source, "status")).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("several reasons at once start one read now and at most one more after it", async () => {
    const { source, store } = setup({}, { hold: ["status"] });
    store.attach();
    window.dispatchEvent(new Event("focus"));
    store.refresh();
    store.observeSession(true);
    store.observeSession(false);
    window.dispatchEvent(new Event("focus"));
    expect(source.pending()).toHaveLength(1);
    source.pending()[0]!.release();
    await vi.waitFor(() => expect(source.pending()).toHaveLength(1));
    source.pending()[0]!.release();
    await vi.waitFor(() => expect(store.getSnapshot().status.kind).toBe("shown"));
    expect(callsOf(source, "status")).toHaveLength(2);
  });
});

describe("the order of answers", () => {
  test("a read sent before a write's answer never replaces it", async () => {
    const { source, store } = await started();
    source.setHold(["status"]);
    store.refresh();
    const [read] = source.pending();
    await store.stage(rowOf(store, "changes", "a.txt"));
    expect(listed(store, "changes")).toEqual(["b.txt"]);
    source.edit("s1", (repo) => {
      repo.files.find((file) => file.path === "a.txt")!.index = "1\n2\n3\n";
    });
    read!.release();
    await vi.waitFor(() => expect(source.pending()).toHaveLength(0));
    await flush();
    expect(listed(store, "changes")).toEqual(["b.txt"]);
  });

  test("a read sent after a write's answer is shown", async () => {
    const { source, store } = await started();
    await store.stage(rowOf(store, "changes", "a.txt"));
    source.edit("s1", (repo) => {
      repo.files.find((file) => file.path === "a.txt")!.index = "1\n2\n3\n";
    });
    store.refresh();
    await vi.waitFor(() => expect(listed(store, "changes")).toEqual(["a.txt", "b.txt"]));
  });
});

const writesOf = (source: ReturnType<typeof setup>["source"]) =>
  source.calls.filter(
    (c) => !["status", "account", "getPullRequest", "refreshPullRequest"].includes(c.action),
  );

describe("writes", () => {
  test("stage and unstage send a row's path, and a staged rename's both paths", async () => {
    const { source, store } = await started();
    await store.stage(rowOf(store, "changes", "b.txt"));
    await store.unstage(rowOf(store, "staged", "new.txt"));
    await store.unstage(rowOf(store, "staged", "c.txt"));
    expect(writesOf(source)).toEqual([
      { action: "stage", session: "s1", params: { paths: ["b.txt"] } },
      { action: "unstage", session: "s1", params: { paths: ["new.txt", "old.txt"] } },
      { action: "unstage", session: "s1", params: { paths: ["c.txt"] } },
    ]);
  });

  test("stage all and unstage all send all, and show the status they return", async () => {
    const { source, store } = await started();
    await store.stageAll();
    expect(listed(store, "changes")).toEqual([]);
    expect(listed(store, "staged")).toEqual(["a.txt", "b.txt", "c.txt", "new.txt"]);
    await store.unstageAll();
    expect(listed(store, "staged")).toEqual([]);
    expect(source.calls.filter((call) => call.action.endsWith("stage"))).toEqual([
      { action: "stage", session: "s1", params: { all: true } },
      { action: "unstage", session: "s1", params: { all: true } },
    ]);
  });

  test("a write needs no read of its own when it returns the status", async () => {
    const { source, store } = await started();
    await store.stageAll();
    expect(callsOf(source, "status")).toHaveLength(1);
  });

  test("a write that returns no status is followed by one read", async () => {
    const { source, store } = await started();
    source.omitStatusAfterWrites(true);
    await store.stageAll();
    await vi.waitFor(() => expect(listed(store, "changes")).toEqual([]));
    expect(callsOf(source, "status")).toHaveLength(2);
  });

  test("no second write is sent while one runs", async () => {
    const { source, store } = await started();
    source.setHold(["stage", "fetch", "commit"]);
    store.setMessage("Work");
    const first = store.stage(rowOf(store, "changes", "b.txt"));
    expect(store.getSnapshot().running).toBe("stage");
    await store.stage(rowOf(store, "changes", "a.txt"));
    await store.fetch();
    await store.commit();
    await store.stageAll();
    expect(source.pending()).toHaveLength(1);
    source.pending()[0]!.release();
    await first;
    expect(store.getSnapshot().running).toBeNull();
    expect(writesOf(source)).toHaveLength(1);
  });

  test("no write is sent while the app is not connected", async () => {
    const { source, store } = await started();
    source.setConnected(false);
    await store.stage(rowOf(store, "changes", "b.txt"));
    await store.fetch();
    await store.push();
    expect(writesOf(source)).toEqual([]);
  });

  test("a write that the status rules out is not sent", async () => {
    const { source, store } = await started({ operation: "merge", upstream: null });
    store.setMessage("Work");
    await store.commit();
    await store.pull();
    await store.push();
    expect(writesOf(source)).toEqual([]);
  });

  test("no write is sent before a status has been read", async () => {
    const { source, store } = setup();
    await store.fetch();
    await store.stageAll();
    expect(source.calls).toEqual([]);
  });

  test("a failure shows the server's message as given, then reads once", async () => {
    const { source, store } = await started();
    source.fail({
      action: "push",
      code: errorCode.rejected,
      message: "The remote has commits this branch does not.",
    });
    await store.push();
    expect(store.getSnapshot().notice).toMatchObject({
      text: "The remote has commits this branch does not.",
      failed: true,
    });
    expect(store.getSnapshot().running).toBeNull();
    await vi.waitFor(() => expect(callsOf(source, "status")).toHaveLength(2));
  });

  test("the results of fetch, pull and push are told on the notice line", async () => {
    const { source, store } = await started({
      unfetched: 2,
      upstream: { name: "origin/main", ahead: 0 },
    });
    await store.fetch();
    expect(store.getSnapshot().notice).toMatchObject({ text: "Fetched.", failed: false });
    await store.pull();
    expect(store.getSnapshot().notice?.text).toMatch(/^Pulled to [0-9a-f]{7}\.$/);
    await store.pull();
    expect(store.getSnapshot().notice?.text).toBe("Already up to date.");
    source.edit("s1", (repo) => {
      repo.upstream!.ahead = 1;
    });
    await store.push();
    expect(store.getSnapshot().notice?.text).toBe("Pushed main to origin/main.");
  });

  test("the same result twice is a new notice, so that it is announced again", async () => {
    const { store } = await started();
    await store.fetch();
    const first = store.getSnapshot().notice!;
    await store.fetch();
    const second = store.getSnapshot().notice!;
    expect(second.text).toBe(first.text);
    expect(second.id).not.toBe(first.id);
  });

  test("a result tells which action ran while it runs", async () => {
    const { source, store } = await started();
    source.setHold(["pull"]);
    const running = store.pull();
    expect(store.getSnapshot().running).toBe("pull");
    source.pending()[0]!.release();
    await running;
    expect(store.getSnapshot().running).toBeNull();
  });
});

describe("commit", () => {
  test("sends the message, clears the field and the draft, and tells the commit", async () => {
    const { source, store } = await started();
    store.setMessage("Fix the thing");
    expect(getCommitDraft("s1")).toBe("Fix the thing");
    await store.commit();
    expect(callsOf(source, "commit")).toEqual([
      { action: "commit", session: "s1", params: { message: "Fix the thing" } },
    ]);
    expect(store.getSnapshot().message).toBe("");
    expect(getCommitDraft("s1")).toBe("");
    expect(store.getSnapshot().notice?.text).toMatch(/^Committed [0-9a-f]{7}\.$/);
    expect(listed(store, "staged")).toEqual([]);
  });

  test("sends nothing for a blank message", async () => {
    const { source, store } = await started();
    store.setMessage("  \n ");
    await store.commit();
    expect(callsOf(source, "commit")).toEqual([]);
  });

  test("sends nothing when nothing is staged or a file is conflicted", async () => {
    const none = await started({ files: [{ path: "b.txt", worktree: "new\n" }] });
    none.store.setMessage("Work");
    await none.store.commit();
    expect(callsOf(none.source, "commit")).toEqual([]);
    const conflicted = await started({
      files: [...files, { path: "z.txt", head: "q\n", conflict: "both-modified", worktree: "r\n" }],
    });
    conflicted.store.setMessage("Work");
    await conflicted.store.commit();
    expect(callsOf(conflicted.source, "commit")).toEqual([]);
  });

  test("a failure keeps the message and shows below the field, not on the notice line", async () => {
    const { source, store } = await started();
    source.fail({ action: "commit", code: errorCode.gitFailed, message: "The hook said no." });
    store.setMessage("Work");
    await store.commit();
    expect(store.getSnapshot().message).toBe("Work");
    expect(getCommitDraft("s1")).toBe("Work");
    expect(store.getSnapshot().commitFailure).toMatchObject({ text: "The hook said no." });
    expect(store.getSnapshot().notice).toBeNull();
  });

  test("a refused Ctrl+Enter is forgotten once the message changes, but a failed commit is not", async () => {
    const { source, store } = await started();
    await store.commit();
    expect(store.getSnapshot().commitFailure).not.toBeNull();
    store.setMessage("Work");
    expect(store.getSnapshot().commitFailure).toBeNull();
    source.fail({ action: "commit", code: errorCode.gitFailed, message: "The hook said no." });
    await store.commit();
    store.setMessage("Work, again");
    expect(store.getSnapshot().commitFailure).toMatchObject({ text: "The hook said no." });
  });

  test("a new attempt clears the failure", async () => {
    const { source, store } = await started();
    const remove = source.fail({ action: "commit", code: "x", message: "No." });
    store.setMessage("Work");
    await store.commit();
    remove();
    await store.commit();
    expect(store.getSnapshot().commitFailure).toBeNull();
  });

  test("text typed while the commit runs stays in the field", async () => {
    const { source, store } = await started();
    source.setHold(["commit"]);
    store.setMessage("Work");
    const running = store.commit();
    store.setMessage("Work, and more");
    source.pending()[0]!.release();
    await running;
    expect(store.getSnapshot().message).toBe("Work, and more");
  });

  test("a dropped connection ends it with a failure, keeps the message, and the next connection reads", async () => {
    const { source, store } = await started();
    source.setHold(["commit"]);
    store.setMessage("Work");
    const running = store.commit();
    source.setConnected(false);
    await running;
    expect(store.getSnapshot().running).toBeNull();
    expect(store.getSnapshot().message).toBe("Work");
    expect(store.getSnapshot().commitFailure?.text).toBe(appFailures.connection_lost);
    const reads = callsOf(source, "status").length;
    source.setConnected(true);
    await vi.waitFor(() => expect(callsOf(source, "status").length).toBeGreaterThan(reads));
  });

  test("the draft is the message of a new store of the same session", () => {
    setCommitDraft("s1", "Half written");
    expect(setup().store.getSnapshot().message).toBe("Half written");
  });
});

describe("a store that is disposed", () => {
  test("ignores a held write's result, but its commit still clears the draft", async () => {
    const { source, store } = await started();
    source.setHold(["commit"]);
    store.setMessage("Work");
    const running = store.commit();
    const before = store.getSnapshot();
    const changed = vi.fn();
    store.subscribe(changed);
    store.dispose();
    source.pending()[0]!.release();
    await running;
    expect(store.getSnapshot()).toBe(before);
    expect(changed).not.toHaveBeenCalled();
    expect(getCommitDraft("s1")).toBe("");
  });

  test("ignores a held read, and starts none", async () => {
    const { source, store } = setup({}, { hold: ["status"] });
    store.attach();
    store.refresh();
    store.dispose();
    source.pending()[0]!.release();
    await flush();
    expect(store.getSnapshot().status.kind).toBe("loading");
    expect(callsOf(source, "status")).toHaveLength(1);
    store.refresh();
    window.dispatchEvent(new Event("focus"));
    expect(callsOf(source, "status")).toHaveLength(1);
  });

  test("lets a waiting command go", async () => {
    const { store } = setup({}, { hold: ["status"] });
    store.attach();
    const waited = store.afterFirstRead();
    store.dispose();
    await waited;
  });
});

describe("the diff", () => {
  test("reads the staged side for a staged row and the unstaged side for the others", async () => {
    const { source, store } = await started();
    store.choose(rowOf(store, "staged", "new.txt"));
    store.choose(rowOf(store, "changes", "a.txt"));
    await vi.waitFor(() => expect(store.getSnapshot().diff.kind).toBe("shown"));
    expect(
      source.calls.filter((call) => call.action === "diff").map((call) => call.params),
    ).toEqual([
      { path: "new.txt", oldPath: "old.txt", side: "staged" },
      { path: "a.txt", side: "unstaged" },
    ]);
  });

  test("is loading until the answer, then shows the lines", async () => {
    const { source, store } = await started();
    source.setHold(["diff"]);
    store.choose(rowOf(store, "changes", "a.txt"));
    expect(store.getSnapshot().diff).toEqual({ kind: "loading" });
    source.pending()[0]!.release();
    await vi.waitFor(() =>
      expect(store.getSnapshot().diff).toMatchObject({
        kind: "shown",
        content: { kind: "lines", added: 1, removed: 1 },
      }),
    );
  });

  test("a failure is kept to show, and trying again reads again", async () => {
    const { source, store } = await started();
    const remove = source.fail({ action: "diff", code: errorCode.gitFailed, message: "No diff." });
    store.choose(rowOf(store, "changes", "a.txt"));
    await vi.waitFor(() =>
      expect(store.getSnapshot().diff).toMatchObject({
        kind: "failed",
        failure: { message: "No diff." },
      }),
    );
    remove();
    store.retryDiff();
    await vi.waitFor(() => expect(store.getSnapshot().diff.kind).toBe("shown"));
  });

  test("a file that left the side before the diff was read is no change, not a failure", async () => {
    const { source, store } = await started();
    source.fail({ action: "diff", code: errorCode.notFound, message: "Not found." });
    store.choose(rowOf(store, "changes", "a.txt"));
    await vi.waitFor(() => expect(store.getSnapshot().diff).toEqual({ kind: "no-change" }));
  });

  test("a change with no lines is no change", async () => {
    const { store } = await started();
    store.choose(rowOf(store, "staged", "c.txt"));
    await vi.waitFor(() => expect(store.getSnapshot().diff.kind).toBe("shown"));
    await store.unstage(rowOf(store, "staged", "c.txt"));
    expect(store.getSnapshot().diff).toEqual({ kind: "no-change" });
  });

  test("is read again after each status while the row is still listed", async () => {
    const { source, store } = await started();
    store.choose(rowOf(store, "changes", "a.txt"));
    await vi.waitFor(() => expect(store.getSnapshot().diff.kind).toBe("shown"));
    source.edit("s1", (repo) => {
      repo.files.find((file) => file.path === "a.txt")!.worktree = "1\n2\nthree\nfour\n";
    });
    store.refresh();
    await vi.waitFor(() =>
      expect(store.getSnapshot().diff).toMatchObject({ content: { added: 2 } }),
    );
    expect(callsOf(source, "diff")).toHaveLength(2);
  });

  test("goes when the row leaves its list, and is not read", async () => {
    const { source, store } = await started();
    store.choose(rowOf(store, "changes", "b.txt"));
    await vi.waitFor(() => expect(store.getSnapshot().diff.kind).toBe("shown"));
    await store.stage(rowOf(store, "changes", "b.txt"));
    expect(store.getSnapshot().diff).toEqual({ kind: "no-change" });
    expect(store.getSnapshot().chosen?.path).toBe("b.txt");
    expect(callsOf(source, "diff")).toHaveLength(1);
  });

  test("an answer for a row chosen before another is ignored", async () => {
    const { source, store } = await started();
    source.setHold(["diff"]);
    store.choose(rowOf(store, "changes", "a.txt"));
    store.choose(rowOf(store, "changes", "b.txt"));
    const [first, second] = source.pending();
    second!.release();
    await vi.waitFor(() => expect(store.getSnapshot().diff.kind).toBe("shown"));
    first!.release();
    await flush();
    expect(store.getSnapshot().diff).toMatchObject({ content: { added: 1, removed: 0 } });
    expect(store.getSnapshot().chosen?.path).toBe("b.txt");
  });

  test("an answer that comes after its row left is ignored", async () => {
    const { source, store } = await started();
    source.setHold(["diff"]);
    store.choose(rowOf(store, "changes", "b.txt"));
    await store.stage(rowOf(store, "changes", "b.txt"));
    source.pending()[0]!.release();
    await flush();
    expect(store.getSnapshot().diff).toEqual({ kind: "no-change" });
  });

  test("choosing nothing clears it", async () => {
    const { store } = await started();
    store.choose(rowOf(store, "changes", "a.txt"));
    await vi.waitFor(() => expect(store.getSnapshot().diff.kind).toBe("shown"));
    store.choose(null);
    expect(store.getSnapshot()).toMatchObject({ chosen: null, diff: { kind: "none" } });
  });
});

describe("waiting for the first read", () => {
  test("resolves when the status has been read, and at once afterwards", async () => {
    const { source, store } = setup({}, { hold: ["status"] });
    store.attach();
    let done = false;
    const waited = store.afterFirstRead().then(() => {
      done = true;
    });
    await flush();
    expect(done).toBe(false);
    source.pending()[0]!.release();
    await waited;
    await store.afterFirstRead();
  });
});

test.each(["success", "failure"])(
  "disposing a store drops a pending suggestion and its late %s",
  async (outcome) => {
    const { store, source } = await started({}, { hold: ["generate"] });
    await flush();
    store.openPublish();
    store.openPublish();
    await store.generate();
    expect(callsOf(source, "generate")).toHaveLength(1);
    expect(store.getSnapshot()).toMatchObject({ running: null, suggestion: { kind: "waiting" } });
    store.editPublish({ title: "Mine" });
    store.dispose();
    expect(store.getSnapshot().suggestion).toBeNull();
    const next = createGitStore(source, "s1");
    next.attach();
    await flush();
    expect(callsOf(source, "generate")).toHaveLength(1);
    const written = next.generate();
    if (outcome === "failure")
      source.fail({ action: "generate", code: "git_failed", message: "Old", once: true });
    source.pending()[0]!.release();
    await flush();
    expect(next.getSnapshot()).toMatchObject({
      form: { title: "Mine", body: "" },
      suggestion: { kind: "waiting" },
    });
    source.pending()[0]!.release();
    await written;
    expect(next.getSnapshot()).toMatchObject({
      form: { title: "Mine", body: "Revise the examples and their tests." },
      suggestion: { kind: "ready" },
    });
    next.dispose();
  },
);

test("a pull request read can reveal a branch change before the next Git status", async () => {
  const { source, store } = await started({}, { hold: ["generate"] });
  await flush();
  store.openPublish();
  source.edit("s1", (repo) => {
    repo.branch = "other";
  });
  store.readPullRequest("force");
  await flush();
  expect(store.getSnapshot().suggestion).toBeNull();
  source.pending()[0]!.release();
  await flush();
  expect(store.getSnapshot().form?.body).toBe("");
  store.dispose();
});

test("only a connected, supported draft with a valid base can ask for text", async () => {
  const { source, store } = await started({}, { hold: ["publish"] });
  await flush();
  await store.generate();
  store.openPublish();
  await flush();
  store.editPublish({ base: "bad..branch" });
  await store.generate();
  store.editPublish({ base: "" });
  source.setConnected(false);
  await store.generate();
  source.setConnected(true);
  await flush();
  const published = store.publish();
  await store.generate();
  expect(callsOf(source, "generate")).toHaveLength(1);
  source.pending()[0]!.release();
  await published;
  source.edit("s1", (repo) => {
    repo.pullRequest = null;
  });
  store.readPullRequest("force");
  await flush();
  source.fail({ action: "generate", code: "unsupported", message: "Unavailable." });
  store.openPublish();
  await flush();
  expect(store.getSnapshot().suggestion?.kind).toBe("unsupported");
  store.editPublish({ base: "topic" });
  await store.generate();
  expect(callsOf(source, "generate")).toHaveLength(2);
  store.dispose();
  await store.generate();
  expect(callsOf(source, "generate")).toHaveLength(2);
});

test("cancelling immediately clears the request before reopening and receiving either reply", async () => {
  const { source, store } = await started({}, { hold: ["generate"] });
  await flush();
  store.openPublish();
  store.cancelPublish();
  expect(store.getSnapshot()).toMatchObject({ form: null, suggestion: null });
  store.openPublish();
  expect(callsOf(source, "generate")).toHaveLength(2);
  source.pending()[0]!.release();
  await flush();
  expect(store.getSnapshot()).toMatchObject({
    form: { title: "" },
    suggestion: { kind: "waiting" },
  });
  source.pending()[0]!.release();
  await flush();
  expect(store.getSnapshot()).toMatchObject({
    form: { title: "Update the project" },
    suggestion: { kind: "ready" },
  });
  store.dispose();
});

test("opening an already open form after the suggestion settles sends no second request", async () => {
  const { source, store } = await started();
  await flush();
  store.openPublish();
  await flush();
  expect(store.getSnapshot().suggestion?.kind).toBe("ready");
  store.openPublish();
  expect(callsOf(source, "generate")).toHaveLength(1);
  expect(store.getSnapshot().suggestion?.kind).toBe("ready");
  store.dispose();
});

test("a Git link read cannot acquire a replacement connection while it waits", async () => {
  const { store, source } = setup(
    { pullRequest: sampleLink(7, head) },
    { hold: ["getPullRequest"] },
  );
  const connection = vi.spyOn(source, "connection").mockReturnValue(10);
  store.attach();
  connection.mockReturnValue(11);
  source.pending()[0]!.release();
  await flush();
  expect(store.getSnapshot().reading).toBeNull();
  store.readPullRequest("directory");
  source.pending()[0]!.release();
  await flush();
  expect(store.getSnapshot().readingConnection).toBe(11);
  expect(store.getSnapshot().reading?.pullRequest?.number).toBe(7);
  store.dispose();
});

test("a new publication discards the former stored repository until the link is read back", async () => {
  const previous = { forge: "github", owner: "previous", name: "other" } as const;
  const { store, source } = await started({
    pullRequest: { ...sampleLink(100, head), state: "closed" },
    linkedRepository: previous,
  });
  await flush();
  expect(store.getSnapshot().reading?.linkedRepository).toEqual(previous);
  store.openPublish();
  await flush();
  await store.publish();
  expect(callsOf(source, "publish")).toHaveLength(1);
  expect(store.getSnapshot().reading?.linkedRepository).toBeNull();
  store.readPullRequest("directory");
  await flush();
  expect(store.getSnapshot().reading?.linkedRepository).toEqual({
    forge: "github",
    owner: "sample",
    name: "whaleshark",
  });
  store.dispose();
});

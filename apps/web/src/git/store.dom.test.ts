import { sampleLink } from "./mock-pull-requests";
import { errorCode } from "@whaleshark/protocol";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { restoreRealTimers } from "../test/timers";
import { appFailures } from "../sessions";
import { getCommitDraft, resetCommitDrafts, setCommitDraft } from "./drafts";
import { fileLists, type FileRow, type ListName } from "./model";
import type { MockFile, MockRepositoryInit } from "./mock-repository";
import { createMockGitSource, type MockGitOptions } from "./mock-source";
import { gitStoreFor, retireGitStore } from "./holder";
import { publishMemory } from "./publish-memory";
import { createGitStore, type GitStore } from "./store";

afterEach(() => {
  retireGitStore();
  resetCommitDrafts();
  restoreRealTimers();
});

test("moving between folders replaces Git state even without a change of session or branch", () => {
  const source = createMockGitSource({ repositories: { s1: repository() } });
  const first = gitStoreFor(source, "s1", "p1");
  expect(gitStoreFor(source, "s1", "p1")).toBe(first);
  expect(gitStoreFor(source, "s1", "p2")).not.toBe(first);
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

test("the message follows staged files even when the first answer comes last", async () => {
  let text = "Change a";
  const { source, store } = await started(
    { files: files.slice(0, 2) },
    { hold: ["writeMessage"], commitText: () => text },
  );
  const both = source.pending()[0]!;
  source.setHold([]);
  await store.stage(rowOf(store, "changes", "a.txt"));
  await flush();
  text = "Change both";
  both.release();
  await flush();
  expect(store.getSnapshot().message).toBe("Change a");
  expect(callsOf(source, "writeMessage").map((call) => call.params)).toEqual([
    { staged: false },
    { staged: true },
  ]);

  source.setHold(["writeMessage"]);
  await store.stage(rowOf(store, "changes", "b.txt"));
  expect(store.getSnapshot()).toMatchObject({ message: "", writing: true });
  source.pending()[0]!.release();
  await flush();
  expect(store.getSnapshot().message).toBe("Change both");
  source.setHold([]);
  store.setMessage("Mine");
  await store.unstage(rowOf(store, "staged", "a.txt"));
  await flush();
  expect(store.getSnapshot().message).toBe("Mine");
});

test("focus refreshes the staged contents even when the paths stay the same", async () => {
  let text = "First edit";
  const { store, source } = await started({ files: [files[2]!] }, { commitText: () => text });
  await flush();
  expect(store.getSnapshot().message).toBe("First edit");
  source.setHold(["writeMessage"]);
  const earlier = store.writeMessage();
  source.edit("s1", (repo) => {
    repo.files[0]!.index = "later";
    repo.files[0]!.worktree = "later";
  });
  source.setHold([]);
  text = "Later edit";
  window.dispatchEvent(new Event("focus"));
  await flush();
  text = "First edit";
  source.pending()[0]!.release();
  await earlier;
  expect(store.getSnapshot().message).toBe("Later edit");
  store.setMessage("Mine");
  window.dispatchEvent(new Event("focus"));
  await flush();
  expect(store.getSnapshot().message).toBe("Mine");
});

test("restaging the same file replaces its message and ignores the earlier answer", async () => {
  let text = "First edit";
  const { store, source } = await started(
    { files: [{ path: "a.txt", head: "one", index: "two", worktree: "three" }] },
    { commitText: () => text },
  );
  await flush();
  expect(store.getSnapshot().message).toBe("First edit");
  source.setHold(["writeMessage"]);
  const first = store.writeMessage();
  const earlier = source.pending()[0]!;
  await store.stage(rowOf(store, "changes", "a.txt"));
  earlier.release();
  await first;
  expect(store.getSnapshot()).toMatchObject({ message: "", writing: true });
  text = "Both edits";
  source.pending()[0]!.release();
  await flush();
  expect(store.getSnapshot().message).toBe("Both edits");

  store.setMessage("Mine");
  await store.commit();
  expect(callsOf(source, "baseFiles")).toHaveLength(1);
});

test.each([false, true])(
  "a rewrite during commit leaves no Undo for the next commit with push=%s",
  async (push) => {
    let text = "Staged";
    const { store, source } = await started({}, { commitText: () => text });
    await flush();
    store.setMessage("Mine");
    source.setHold(["writeMessage", "commit"]);
    const rewrite = store.writeMessage();
    const commit = push ? store.commitAndPush() : store.commit();
    const [written, committed] = source.pending();
    written!.release();
    await rewrite;
    expect(store.getSnapshot()).toMatchObject({ message: "Staged", replaced: "Mine" });
    text = "Remaining";
    source.setHold([]);
    committed!.release();
    await commit;
    await flush();
    expect(store.getSnapshot()).toMatchObject({ message: "Remaining", replaced: null });
  },
);

test.each([true, false])(
  "commit and push stops for newly staged changes with automatic staging support %s",
  async (supported) => {
    const { source, store } = await started({ files: [files[0]!] });
    source.canAutoStage = () => supported;
    expect(repositoryOf(store).counts.staged).toBe(0);
    source.edit("s1", (repo) => {
      repo.files[0]!.index = "prepared";
      repo.files[0]!.worktree = "later";
    });
    store.setMessage("Save");
    await store.commitAndPush();
    expect(writesOf(source)).toEqual([]);
  },
);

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

test("returning to a running push keeps Stop and shows what reached the remote", async () => {
  const { source, store } = await started({}, { hold: ["push"] });
  const runs: string[] = [];
  source.canStop = () => true;
  source.stop = async (run) => {
    runs.push(run);
    return { ok: true, value: {} };
  };
  const pending = store.push();
  store.dispose();
  const next = createGitStore(source, "s1");
  next.attach();
  await next.afterFirstRead();
  const stop = next.getSnapshot().stop!;
  stop.press();
  stop.press();
  expect(runs).toHaveLength(1);
  expect(next.getSnapshot().stop).toBeNull();
  const message = "The remote already has this commit.";
  source.fail({ action: "push", code: errorCode.gitInterrupted, message });
  source.pending()[0]!.release();
  await pending;
  expect(next.getSnapshot().notice).toMatchObject({ text: message, failed: false });
  next.dispose();
});

test("a push checked while away is reported once on return", async () => {
  const { source, store } = await started({}, { hold: ["push"] });
  source.canStop = () => true;
  source.stop = async () => ({ ok: true, value: {} });
  const pending = store.push();
  store.getSnapshot().stop!.press();
  store.dispose();
  const message = "The remote already has this commit.";
  source.fail({ action: "push", code: errorCode.gitInterrupted, message });
  source.pending()[0]!.release();
  await pending;
  const next = createGitStore(source, "s1");
  next.attach();
  await next.afterFirstRead();
  expect(next.getSnapshot().notice).toMatchObject({ text: message, failed: false });
  next.acknowledgePublish();
  next.dispose();
  const again = createGitStore(source, "s1");
  again.attach();
  expect(again.getSnapshot().notice).toBeNull();
  again.dispose();
});

describe("when the status is read", () => {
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

  test("and a message is written only while a view shows it, also when the view closes before the answer", async () => {
    const { source, store } = setup();
    store.refresh();
    await store.afterFirstRead();
    await flush();
    const hideChanges = store.attach({ showsMessage: false });
    store.refresh();
    await flush();
    source.setHold(["status"]);
    const hide = store.attach();
    store.refresh();
    hide();
    source.setHold([]);
    for (const read of source.pending()) read.release();
    await flush();
    await flush();
    expect(callsOf(source, "writeMessage")).toEqual([]);
    hideChanges();
    store.attach();
    await vi.waitFor(() => expect(callsOf(source, "writeMessage")).toHaveLength(1));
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
});

describe("the order of answers", () => {
  test("a read sent before a write's answer never replaces it", async () => {
    const { source, store } = await started();
    source.setHold(["status"]);
    store.refresh();
    const [read] = source.pending();
    expect(store.getSnapshot().status).toMatchObject({ kind: "shown", refreshing: true });
    await store.stage(rowOf(store, "changes", "a.txt"));
    expect(store.getSnapshot().status).not.toHaveProperty("refreshing");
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
    (c) =>
      !["status", "account", "getPullRequest", "refreshPullRequest", "writeMessage"].includes(
        c.action,
      ),
  );

describe("writes", () => {
  test.each(["stage", "unstage", "stageAll", "unstageAll"] as const)(
    "%s carries the displayed index",
    async (action) => {
      const { source, store } = await started();
      const repo = repositoryOf(store);
      repo.index = "c".repeat(64);
      if (action === "stage") await store.stage(rowOf(store, "changes", "b.txt"));
      else if (action === "unstage") await store.unstage(rowOf(store, "staged", "c.txt"));
      else await store[action]();
      expect(writesOf(source)[0]?.params).toMatchObject({
        expected: { root: repo.root, head, branch: repo.branch, index: repo.index },
      });
    },
  );

  test("stage and unstage send a row's path or a staged rename's both paths, and all sends all", async () => {
    const { source, store } = await started();
    await store.stage(rowOf(store, "changes", "b.txt"));
    await store.unstage(rowOf(store, "staged", "new.txt"));
    await store.unstage(rowOf(store, "staged", "c.txt"));
    await store.stageAll();
    expect(listed(store, "changes")).toEqual([]);
    expect(listed(store, "staged")).toEqual(["a.txt", "b.txt", "c.txt", "new.txt"]);
    await store.unstageAll();
    expect(listed(store, "staged")).toEqual([]);
    expect(writesOf(source)).toEqual([
      { action: "stage", session: "s1", params: { paths: ["b.txt"] } },
      { action: "unstage", session: "s1", params: { paths: ["new.txt", "old.txt"] } },
      { action: "unstage", session: "s1", params: { paths: ["c.txt"] } },
      { action: "stage", session: "s1", params: { all: true } },
      { action: "unstage", session: "s1", params: { all: true } },
    ]);
  });

  test("bulk requests stop at a conflict, including one found before an older server stages", async () => {
    const { source, store } = await started({ files: [files[0]!] });
    source.canAutoStage = () => false;
    store.setMessage("Save");
    source.edit("s1", (repo) => {
      repo.files[0]!.conflict = "both-modified";
    });
    await store.commit();
    expect(writesOf(source)).toEqual([]);
    store.refresh();
    await vi.waitFor(() => expect(listed(store, "conflicts")).toEqual(["a.txt"]));
    await store.stageAll();
    await store.unstageAll();
    expect(writesOf(source)).toEqual([]);
  });

  test.each(["stageAll", "unstageAll", "includeLeftOut"] as const)(
    "%s checks for new conflicts and refreshes without writing",
    async (action) => {
      const { source, store } = await started({
        files: [
          files[0]!,
          action === "unstageAll" ? files[2]! : { path: ".env", leftOut: true, worktree: "x" },
        ],
      });
      source.canAutoStage = () => false;
      source.edit("s1", (repo) => {
        repo.files[0]!.conflict = "both-modified";
      });
      expect(listed(store, "conflicts")).toEqual([]);
      await store[action]();
      expect(writesOf(source)).toEqual([]);
      await vi.waitFor(() => expect(listed(store, "conflicts")).toEqual(["a.txt"]));
    },
  );

  test("Include uses the index returned by Stage all", async () => {
    const { source, store } = await started({
      files: [files[0]!, { path: ".env", leftOut: true, worktree: "x" }],
    });
    const repo = repositoryOf(store);
    repo.index = "a".repeat(64);
    const index = "b".repeat(64);
    vi.spyOn(source, "stage").mockResolvedValueOnce({
      ok: true,
      value: { status: { folder: repo.root, repository: { ...repo, index } } },
    });
    await store.includeLeftOut();
    expect(source.stage).toHaveBeenNthCalledWith(
      2,
      "s1",
      expect.objectContaining({ expected: expect.objectContaining({ index }) }),
    );
  });

  test("Include stages only the left out file when the panel showed no other changes", async () => {
    const { source, store } = await started({
      files: [
        { path: "a.txt", head: "one", index: "one", worktree: "one" },
        { path: ".env", leftOut: true, worktree: "x" },
      ],
    });
    source.edit("s1", (repo) => {
      repo.files[0]!.worktree = "two";
    });
    expect(listed(store, "changes")).toEqual([".env"]);
    await store.includeLeftOut();
    expect(listed(store, "staged")).toEqual([".env"]);
    expect(listed(store, "changes")).toEqual(["a.txt"]);
  });

  test("stage all stops when the latest status is incomplete", async () => {
    const { source, store } = await started();
    source.edit("s1", (repo) => {
      repo.report.complete = false;
    });
    await store.stageAll();
    expect(writesOf(source)).toEqual([]);
    await vi.waitFor(() => expect(repositoryOf(store).complete).toBe(false));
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

  test("no write is sent before a status, while not connected, or when the status rules it out", async () => {
    const early = setup();
    await early.store.fetch();
    await early.store.stageAll();
    expect(early.source.calls).toEqual([]);

    const offline = await started();
    offline.source.setConnected(false);
    await offline.store.stage(rowOf(offline.store, "changes", "b.txt"));
    await offline.store.fetch();
    await offline.store.push();
    expect(writesOf(offline.source)).toEqual([]);

    const ruled = await started({ operation: "merge", upstream: null });
    ruled.store.setMessage("Work");
    await ruled.store.commit();
    await ruled.store.pull();
    await ruled.store.push();
    expect(writesOf(ruled.source)).toEqual([]);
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
});

describe("commit", () => {
  test("sends the message, clears the field and the draft, and tells the commit", async () => {
    const { source, store } = await started({ root: "/work" });
    const commit = vi.spyOn(source, "commit");
    store.setMessage("Fix the thing");
    expect(getCommitDraft("s1")).toBe("Fix the thing");
    await store.commit();
    expect(commit).toHaveBeenCalledWith("s1", "Fix the thing", false, {
      root: "/work",
      branch: "main",
      head,
    });
    expect(callsOf(source, "commit")).toEqual([
      { action: "commit", session: "s1", params: { message: "Fix the thing" } },
    ]);
    expect(store.getSnapshot().message).toBe("");
    expect(getCommitDraft("s1")).toBe("");
    expect(store.getSnapshot().notice?.text).toMatch(/^Committed [0-9a-f]{7}\.$/);
    expect(listed(store, "staged")).toEqual([]);
  });

  test("sends nothing for a blank message, when nothing changed, or when a file is conflicted", async () => {
    const blank = await started();
    blank.store.setMessage("  \n ");
    await blank.store.commit();
    expect(callsOf(blank.source, "commit")).toEqual([]);
    const none = await started({ files: [] });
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

  test("a failure keeps the message and shows below the field, not on the notice line, until a new attempt", async () => {
    const { source, store } = await started();
    const remove = source.fail({
      action: "commit",
      code: errorCode.gitFailed,
      message: "The hook said no.",
    });
    store.setMessage("Work");
    await store.commit();
    expect(store.getSnapshot().message).toBe("Work");
    expect(getCommitDraft("s1")).toBe("Work");
    expect(store.getSnapshot().commitFailure).toMatchObject({ text: "The hook said no." });
    expect(store.getSnapshot().notice).toBeNull();
    remove();
    await store.commit();
    expect(store.getSnapshot().commitFailure).toBeNull();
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

  test("ignores a held read, starts none, and lets a waiting command go", async () => {
    const { source, store } = setup({}, { hold: ["status"] });
    store.attach();
    const waited = store.afterFirstRead();
    store.refresh();
    store.dispose();
    await waited;
    source.pending()[0]!.release();
    await flush();
    expect(store.getSnapshot().status.kind).toBe("loading");
    expect(callsOf(source, "status")).toHaveLength(1);
    store.refresh();
    window.dispatchEvent(new Event("focus"));
    expect(callsOf(source, "status")).toHaveLength(1);
  });
});

describe("the diff", () => {
  test("reads only the destination of a staged copy", async () => {
    const { source, store } = await started();
    store.choose({ ...rowOf(store, "staged", "new.txt"), letter: "C" });
    expect(callsOf(source, "diff")[0]?.params).toEqual({ path: "new.txt", side: "staged" });
  });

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

test.each(["publish", "publishNow"] as const)(
  "an older server stops publication for newly staged changes with %s",
  async (action) => {
    const { source, store } = await started({ files: [files[0]!] });
    source.canAutoStage = () => false;
    await flush();
    store.setMessage("Save");
    if (action === "publish") store.openPublish();
    await flush();
    source.edit("s1", (repo) => {
      repo.files[0]!.index = "prepared";
      repo.files[0]!.worktree = "later";
    });
    await store[action]();
    expect(callsOf(source, "publish")).toEqual([]);
    store.dispose();
  },
);

test("publishing the staged files ends Undo for the previous commit message", async () => {
  let text = "Staged";
  const { store, source } = await started({}, { commitText: () => text });
  await flush();
  store.setMessage("Mine");
  await store.writeMessage();
  expect(store.getSnapshot().replaced).toBe("Mine");
  store.openPublish();
  await flush();
  text = "Remaining";
  await store.publish();
  await flush();
  expect(callsOf(source, "publish")).toMatchObject([{ params: { commit: { all: false } } }]);
  expect(store.getSnapshot()).toMatchObject({ message: "Remaining", replaced: null });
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

describe("the store of the open session", () => {
  const sourceOf = () =>
    createMockGitSource({ repositories: { s1: repository(), s2: repository() } });

  test.each([
    ["commit", false],
    ["commit", true],
    ["publishNow", false],
    ["publishNow", true],
  ] as const)(
    "returning during %s only clears the submitted draft, edited=%s",
    async (action, edited) => {
      const source = createMockGitSource({
        repositories: { s1: repository(), s2: repository() },
        commitText: () => "Remaining",
        hold: [action === "commit" ? "commit" : "publish"],
      });
      const first = gitStoreFor(source, "s1");
      first.attach();
      await first.afterFirstRead();
      await flush();
      first.setMessage("Work");
      const running = first[action]();
      await flush();
      gitStoreFor(source, "s2");
      const returned = gitStoreFor(source, "s1");
      returned.attach();
      await returned.afterFirstRead();
      expect(returned.getSnapshot().message).toBe("Work");
      if (edited) returned.setMessage("Next");
      source.pending()[0]!.release();
      await running;
      await flush();
      expect(returned.getSnapshot().message).toBe(edited ? "Next" : "Remaining");
      expect(getCommitDraft("s1")).toBe(edited ? "Next" : "");
    },
  );

  test("switching sessions during commit still pushes once for the original session", async () => {
    const source = sourceOf();
    source.setHold(["commit", "push"]);
    const first = gitStoreFor(source, "s1");
    first.attach();
    await first.afterFirstRead();
    first.setMessage("Work");
    const running = first.commitAndPush();
    const before = first.getSnapshot();
    gitStoreFor(source, "s2");
    const returned = gitStoreFor(source, "s1");
    source.pending()[0]!.release();
    await flush();
    expect(callsOf(source, "push").map((call) => call.session)).toEqual(["s1"]);
    expect(returned.getSnapshot()).toMatchObject({ running: "push", message: "" });
    source.pending()[0]!.release();
    await running;
    expect(returned.getSnapshot().running).toBeNull();
    expect(first.getSnapshot()).toBe(before);
  });

  test("returning during commit lets Stop target the subsequent push", async () => {
    const source = sourceOf();
    source.setHold(["commit", "push"]);
    source.canStop = () => true;
    const push = vi.spyOn(source, "push");
    const stop = vi.fn(async () => ({ ok: true as const, value: {} }));
    source.stop = stop;
    const first = gitStoreFor(source, "s1");
    first.attach();
    await first.afterFirstRead();
    first.setMessage("Work");
    const running = first.commitAndPush();
    gitStoreFor(source, "s2");
    const returned = gitStoreFor(source, "s1");
    returned.attach();
    await returned.afterFirstRead();
    expect(returned.getSnapshot().stop).toBeNull();
    source.pending()[0]!.release();
    await flush();
    expect(returned.getSnapshot().stop?.primary).toBe(true);
    returned.getSnapshot().stop!.press();
    const repo = repositoryOf(returned);
    expect(push).toHaveBeenCalledWith("s1", expect.any(String), {
      root: repo.root,
      branch: repo.branch,
      head: repo.head,
    });
    expect(stop).toHaveBeenCalledWith(push.mock.calls[0]![1]);
    source.fail({ action: "push", code: errorCode.gitInterrupted, message: "Push stopped." });
    source.pending()[0]!.release();
    await running;
    expect(returned.getSnapshot().notice).toMatchObject({ failed: false, text: "Push stopped." });
  });

  test("returning during commit preserves a new draft and shows a failed push", async () => {
    const source = sourceOf();
    source.setHold(["commit"]);
    source.fail({ action: "push", code: errorCode.gitFailed, message: "Authentication failed" });
    const first = gitStoreFor(source, "s1");
    first.attach();
    await first.afterFirstRead();
    first.setMessage("Work");
    const running = first.commitAndPush();
    gitStoreFor(source, "s2");
    const returned = gitStoreFor(source, "s1");
    returned.attach();
    await returned.afterFirstRead();
    returned.setMessage("Next");
    source.pending()[0]!.release();
    await running;
    expect(returned.getSnapshot().message).toBe("Next");
    expect(returned.getSnapshot().notice).toMatchObject({
      failed: true,
      text: "Authentication failed",
    });
  });

  test.each(["switch", "close"])(
    "a visit with Git closed keeps a failed push until acknowledged (%s)",
    async (leave) => {
      const source = sourceOf();
      source.setHold(["push"]);
      source.fail({ action: "push", code: errorCode.gitFailed, message: "Authentication failed" });
      const first = gitStoreFor(source, "s1");
      const close = first.attach();
      await first.afterFirstRead();
      first.setMessage("Work");
      const running = first.commitAndPush();
      await flush();
      if (leave === "switch") gitStoreFor(source, "s2");
      else close();
      source.pending()[0]!.release();
      await running;
      expect(gitStoreFor(source, "s1").getSnapshot().notice?.text).toBe("Authentication failed");
      gitStoreFor(source, "s2");
      const visible = gitStoreFor(source, "s1");
      visible.attach();
      await visible.afterFirstRead();
      expect(visible.getSnapshot().notice?.text).toBe("Authentication failed");
      visible.acknowledgePublish();
      gitStoreFor(source, "s2");
      expect(gitStoreFor(source, "s1").getSnapshot().notice).toBeNull();
    },
  );

  test("switching branches after commit stops the push and clears the draft", async () => {
    const { source, store } = await started({ branch: "topic" });
    const commit = source.commit;
    source.commit = async (...args) => {
      const result = await commit(...args);
      if (result.ok && result.value.status?.repository)
        result.value.status.repository.branch = "main";
      return result;
    };
    store.setMessage("Work");
    await store.commitAndPush();
    expect(callsOf(source, "push")).toEqual([]);
    expect(store.getSnapshot()).toMatchObject({
      message: "",
      notice: {
        failed: true,
        text: "Committed, but the repository, branch or commit changed. Nothing was pushed.",
      },
    });
    store.dispose();
  });

  test("a held commit never pushes to a different machine", async () => {
    const source = sourceOf();
    source.setHold(["commit"]);
    const first = gitStoreFor(source, "s1");
    first.attach();
    await first.afterFirstRead();
    first.setMessage("Work");
    const running = first.commitAndPush();
    source.setMachine("other");
    source.pending()[0]!.release();
    await running;
    expect(callsOf(source, "push")).toEqual([]);
  });

  test("is retired when another session is asked for, and its answers are ignored", async () => {
    const source = sourceOf();
    source.setHold(["status"]);
    const first = gitStoreFor(source, "s1");
    first.attach();
    const second = gitStoreFor(source, "s2");
    expect(second).not.toBe(first);
    source.pending()[0]!.release();
    await flush();
    expect(first.getSnapshot().status.kind).toBe("loading");
  });

  test("retains publish state only while there is something to restore", () => {
    const source = sourceOf();
    const { memory, save } = publishMemory(source, "s1");
    expect(publishMemory(source, "s1").memory).not.toBe(memory);
    memory.draft = { title: "Title", body: "", base: "", draft: false, message: "", edits: {} };
    save();
    expect(publishMemory(source, "s1").memory).toBe(memory);
    memory.draft = null;
    save();
    expect(publishMemory(source, "s1").memory).not.toBe(memory);
  });
});

test.each([false, true])(
  "switching branches while writing a quick description stops publication with server checks %s",
  async (checks) => {
    const { source, store } = await started(
      { branch: "topic", suggestedBase: "release" },
      { hold: ["generate"] },
    );
    await flush();
    source.checksPublish = () => checks;
    store.setMessage("Save topic");
    const work = store.publishNow();
    source.edit("s1", (repo) => {
      repo.branch = "other";
    });
    source.pending()[0]!.release();
    await work;
    expect(callsOf(source, "publish")).toHaveLength(checks ? 1 : 0);
    source.edit("s1", (repo) => {
      expect(repo.head).toBe(head);
    });
    expect(store.getSnapshot().publishFailure?.text).toMatch(/changed/);
    store.dispose();
  },
);

test("commit carries the reviewed index", async () => {
  const { source, store } = await started();
  const index = "a".repeat(64);
  repositoryOf(store).index = index;
  const commit = vi.spyOn(source, "commit");
  store.setMessage("Save");
  await store.commit();
  expect(commit.mock.calls[0]?.[3]).toMatchObject({ index });
  store.dispose();
});

test("quick publish carries the reviewed checkout and destination", async () => {
  const { source, store } = await started({ branch: "topic", suggestedBase: "release" });
  await flush();
  const index = "a".repeat(64);
  repositoryOf(store).index = index;
  store.setMessage("Save topic");
  await store.publishNow();
  expect(callsOf(source, "publish")).toMatchObject([
    {
      params: {
        base: "release",
        expected: { index, branch: "topic", head, repository: { name: "whaleshark" } },
      },
    },
  ]);
  store.dispose();
});

test("a refreshed checkout cannot publish another branch's form and restores its own words", async () => {
  const { source, store } = await started({ branch: "topic", suggestedBase: "main" });
  await flush();
  const switchTo = async (branch: string) => {
    source.edit("s1", (repo) => {
      repo.branch = branch;
    });
    store.refresh();
    await flush();
  };
  store.openPublish();
  await flush();
  store.editPublish({ title: "Topic only" });
  await switchTo("other");
  await store.publish();
  expect(callsOf(source, "publish")).toHaveLength(0);
  store.cancelPublish();
  store.openPublish();
  await flush();
  expect(store.getSnapshot().form?.title).toBe("Update the project");
  store.editPublish({ title: "Other only" });
  await store.publish();
  await flush();
  source.edit("s1", (repo) => {
    repo.pullRequest = null;
  });
  await switchTo("topic");
  store.openPublish();
  await flush();
  expect(store.getSnapshot().form?.title).toBe("Topic only");
  store.dispose();
});

test("reopening Publish after a refusal uses the refreshed index", async () => {
  const { source, store } = await started({ suggestedBase: "release" });
  await flush();
  const repo = repositoryOf(store);
  repo.index = "a".repeat(64);
  store.openPublish();
  await flush();
  const index = "b".repeat(64);
  vi.spyOn(source, "status").mockResolvedValue({
    ok: true,
    value: { folder: repo.root, repository: { ...repo, index } },
  });
  const publish = vi.spyOn(source, "publish").mockResolvedValueOnce({
    ok: false,
    failure: { message: "The staged files changed." },
  });
  await store.publish();
  await flush();
  expect(repositoryOf(store).index).toBe(index);
  await store.publish();
  expect(publish).toHaveBeenCalledTimes(1);
  store.cancelPublish();
  store.openPublish();
  await flush();
  await store.publish();
  expect(publish.mock.calls[1]?.[1].expected?.index).toBe(index);
  store.dispose();
});

test("refreshing the same branch cannot silently approve a later commit", async () => {
  const { source, store } = await started({ suggestedBase: "release" });
  await flush();
  store.openPublish();
  await flush();
  source.edit("s1", (repo) => {
    repo.head = "2".repeat(40);
  });
  store.refresh();
  await flush();
  await store.publish();
  expect(callsOf(source, "publish")).toHaveLength(0);
  store.dispose();
});
test("a pending suggestion cannot publish to an unnamed base", async () => {
  const { source, store } = await started({}, { hold: ["generate"] });
  await flush();
  store.openPublish();
  store.editPublish({ title: "Mine", message: "Save" });
  await store.publish();
  expect(callsOf(source, "publish")).toHaveLength(0);
  source.pending()[0]!.release();
  store.dispose();
});

test("ordinary push carries the displayed checkout", async () => {
  const { source, store } = await started();
  const push = vi.spyOn(source, "push");
  const { root, branch, head } = repositoryOf(store);
  await store.push();
  expect(push).toHaveBeenCalledWith("s1", undefined, undefined, { root, branch, head });
});

describe("a commit on a new branch", () => {
  const index = "a".repeat(64);

  /** A store of s1 whose source tells the index, and what it sent to commit. */
  async function reviewed(change: MockRepositoryInit = {}) {
    const made = await started({ branch: "main", ...change });
    const { source } = made;
    source.edit("s1", (repo) => (repo.report = { ...repo.report, index }));
    made.store.refresh();
    await flush();
    made.store.setMessage(" Add the form \n");
    return { ...made, commit: vi.spyOn(source, "commit") };
  }

  const sent = (source: ReturnType<typeof setup>["source"]) =>
    source.calls
      .map((call) => call.action)
      .filter((action) => ["startBranch", "stage", "commit", "push"].includes(action));

  test.each(["main", "topic", null])("works from %s and does not push", async (branch) => {
    const { source, store, commit } = await reviewed({ branch });
    await store.commitOnNewBranch();
    expect(sent(source)).toEqual(["startBranch", "commit"]);
    expect(callsOf(source, "startBranch")[0]!.params).toEqual({ hint: "Add the form" });
    expect(commit.mock.calls[0]?.[3]).toEqual({
      root: repositoryOf(store).root,
      branch: "add-the-form",
      head,
      index,
    });
    expect(repositoryOf(store).branch).toBe("add-the-form");
    expect(repositoryOf(store).entries.map((entry) => entry.path)).toEqual(["a.txt", "b.txt"]);
    expect(store.getSnapshot()).toMatchObject({ message: "", running: null, commitFailure: null });
    expect(store.getSnapshot().notice?.text).toMatch(/^Committed [0-9a-f]{7} on add-the-form\.$/);
    expect(getCommitDraft("s1")).toBe("");
    store.dispose();
  });

  test.each([
    ["branch", "The checkout changed. Refresh and try again."],
    ["head", "The checkout changed. Refresh and try again."],
    ["index", "The staged files changed. Review them and try again."],
  ] as const)("makes no branch when the %s changed before", async (part, words) => {
    const { source, store } = await reviewed();
    source.edit("s1", (repo) => {
      if (part === "branch") repo.branch = "other";
      else if (part === "head") repo.head = "2".repeat(40);
      else repo.report = { index: "b".repeat(64) };
    });
    await store.commitOnNewBranch();
    expect(sent(source)).toEqual([]);
    expect(store.getSnapshot().commitFailure?.text).toBe(words);
    expect(store.getSnapshot().message).toBe(" Add the form \n");
    store.dispose();
  });

  test("reads the status once when the answer to the branch has none, and stops when the index moved", async () => {
    const { source, store } = await reviewed();
    const startBranch = source.startBranch;
    source.startBranch = async (...args) => {
      const made = await startBranch(...args);
      source.edit("s1", (repo) => (repo.report = { index: "b".repeat(64) }));
      return made.ok ? { ok: true, value: { ...made.value, status: null } } : made;
    };
    await store.commitOnNewBranch();
    expect(sent(source)).toEqual(["startBranch"]);
    expect(store.getSnapshot().commitFailure?.text).toBe(
      "The changes are now on add-the-form, but were not committed. The staged files changed. Review them and try again.",
    );
    expect(repositoryOf(store).branch).toBe("add-the-form");
    store.dispose();
  });

  test("a second press sends nothing, and nor does another action in between", async () => {
    const { source, store } = await reviewed();
    source.setHold(["startBranch", "commit"]);
    const running = store.commitOnNewBranch();
    await flush();
    expect(store.getSnapshot().running).toBe("commitOnBranch");
    await store.commitOnNewBranch();
    source.pending()[0]!.release();
    await flush();
    expect(store.getSnapshot().running).toBe("commit");
    await store.commitOnNewBranch();
    await store.push();
    source.pending()[0]!.release();
    await running;
    expect(sent(source)).toEqual(["startBranch", "commit"]);
    store.dispose();
  });

  test("a lost answer to the commit does not say that it was not made", async () => {
    const { source, store } = await reviewed();
    source.setHold(["commit"]);
    const running = store.commitOnNewBranch();
    await flush();
    source.setConnected(false);
    await running;
    expect(store.getSnapshot().commitFailure?.text).toBe(
      `The changes are now on add-the-form. ${appFailures.connection_lost}`,
    );
    expect(store.getSnapshot().message).toBe(" Add the form \n");
    store.dispose();
  });

  test("goes on when the page is left, and says on return that the commit failed", async () => {
    const source = createMockGitSource({
      repositories: { s1: repository({ branch: "main" }), s2: repository() },
      commitText: () => "Written",
    });
    const first = gitStoreFor(source, "s1");
    first.attach();
    await first.afterFirstRead();
    await flush();
    source.setHold(["startBranch", "commit"]);
    source.fail({ action: "commit", code: errorCode.gitFailed, message: "The hook refused it." });
    const running = first.commitOnNewBranch();
    await flush();
    gitStoreFor(source, "s2");
    const returned = gitStoreFor(source, "s1");
    returned.attach();
    await returned.afterFirstRead();
    source.pending()[0]!.release();
    await flush();
    expect(returned.getSnapshot()).toMatchObject({ running: "commit", message: "Written" });
    expect(repositoryOf(returned).branch).toBe("written");
    source.pending()[0]!.release();
    await running;
    await flush();
    expect(returned.getSnapshot()).toMatchObject({
      running: null,
      message: "Written",
      notice: {
        failed: true,
        text: "The changes are now on written, but were not committed. The hook refused it.",
      },
    });
  });
});

test("without a suggestion the first line of the message is the title and the rest the description", async () => {
  const { source, store } = await started(
    { files: [files[2]!], suggestedBase: "main", upstream: { name: "origin/a" } },
    {
      commitText: () => "Add it\n\n- Checks it\n- Shows it",
      failures: [{ action: "generate", code: errorCode.unsupported, message: "Too old" }],
    },
  );
  await flush();
  expect(store.getSnapshot().message).toBe("Add it\n\n- Checks it\n- Shows it");
  await store.publishNow();
  expect(callsOf(source, "publish")).toMatchObject([
    { params: { title: "Add it", body: "- Checks it\n- Shows it" } },
  ]);
});

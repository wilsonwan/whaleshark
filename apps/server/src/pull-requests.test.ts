import {
  mkdirSync,
  existsSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { untilWoken, type ParsedParams } from "@whaleshark/protocol";
import { onTestFinished, expect, test, vi } from "vite-plus/test";
import { answer, connection, note } from "./forge-read-test-support.ts";
import { job, path } from "./forge-runs-test-support.ts";
import { state, failedRun, failedStatus, watchIn } from "./watch-test-support.ts";

import { Directory } from "./directory.ts";
import { token } from "./forge-test-support.ts";
import { write } from "./git-test-support.ts";
import type { Call } from "./methods.ts";
import {
  closed,
  commit,
  input,
  none,
  open,
  prepare,
  pull,
  pulls,
} from "./pull-request-test-support.ts";
import { sender } from "./sessions.ts";
import * as logLines from "./forge-log-lines.ts";
import { SessionStore } from "./session-store.ts";
import { memoryDatabase, setupHandlers } from "./test-connection.ts";
import { dataDir, folder, home, root, useSessionServers } from "./test-session-server.ts";
import { testAdapter } from "./test-sessions.ts";

vi.setConfig({ testTimeout: 60_000 });

useSessionServers();
async function setup(installed = true, maxQueued?: number) {
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  const scene = prepare(installed);
  const { gh, env } = scene;
  const directory = new Directory();
  const db = memoryDatabase();
  const logs: string[] = [];
  const failed: unknown[] = [];
  mkdirSync(dataDir, { mode: 0o700 });
  const agent = testAdapter();
  const stops: (() => Promise<void>)[] = [];
  const close = async () => {
    for (const stop of stops.splice(0)) await stop();
  };
  onTestFinished(close);
  let readForge!: () => import("./tools/forge-tools.ts").ForgeTools;
  let readTools!: () => import("./tools/catalogue.ts").ToolSessions;
  const handlers = setupHandlers({
    maxQueued,
    onTools: (options) => {
      readForge = options.forge!;
      readTools = options.sessions;
    },
    db,
    onStop: (stop) => stops.push(stop),
    directory,
    dataDir,
    home,
    sessionClock: gh.clock,
    adapters: [agent.adapter],
    environment: async () => env,
    log: (line) => logs.push(line),
    fail: (error) => failed.push(error),
  });
  const call = {} as Call;
  const project = (await handlers["projects.add"]({ path: folder }, call)).project.id;
  const start = async () =>
    (await handlers["sessions.start"]({ project, agent: "test" }, call)).session.id;
  const session = await start();
  const get = () => handlers["pullRequests.get"]({ session }, call);
  const refresh = (force = false, id = session) =>
    handlers["pullRequests.refresh"]({ session: id, force }, call);
  const publish = (extra: Partial<ParsedParams<"pullRequests.publish">> = {}) =>
    handlers["pullRequests.publish"]({ session, ...input, ...extra }, call);
  const wait = () =>
    vi.waitFor(() => expect(logs.some((line) => line.includes("(publish) ended"))).toBe(true), {
      timeout: 10000,
    });
  return {
    ...scene,
    tools: readTools(),
    watches: readForge().watches!,
    close,
    agent,
    clock: gh.clock,
    db,
    logs,
    failed,
    handlers,
    call,
    session,
    project,
    start,
    get,
    refresh,
    publish,
    wait,
    directory,
  };
}
const address = { forge: "github" as const, owner: "acme", name: "widget" };
async function linked(maxQueued?: number) {
  const h = await setup(true, maxQueued);
  const { answers, gh, refresh, handlers, call, session } = h;
  const responses = { ...answers, [open()]: { json: [pull] } };
  gh.answer(none, responses);
  expect((await refresh()).watch).toBeNull();
  const watch = async (on = true, id = session) =>
    handlers["pullRequests.watch"]({ session: id, on, repository: address, number: 42 }, call);
  const items = async () => (await handlers["timeline.fetch"]({ session }, call)).items;
  return { ...h, responses, watch, items };
}
test("an initial failure wakes with the verified job tail and preserves link and attribution", async () => {
  const { gh, responses, watch, items, session, directory, db, get, failed, logs, refresh } =
    await linked();
  const range = vi.spyOn(logLines, "logRange");
  const endpoint = path + "/actions/jobs/23";
  gh.answer(none, {
    ...responses,
    Watch: state([failedRun]),
    [endpoint]: { json: job },
    [endpoint + "/logs"]: { status: 200, stdout: "first\nlast " + token },
  });
  expect(await watch()).toMatchObject({ watch: { state: "on", by: "person", pending: 1 } });
  await vi.waitFor(() => expect(watchIn(db, session)?.wakes).toBe(1), { timeout: 10000 });
  expect(range.mock.calls[0]?.slice(2, 4)).toEqual([-40, 40]);
  const user = (await items()).find((i) => i.kind === "user");
  expect(user).toMatchObject({
    automatic: "watch",
    automaticId: "42",
    text: expect.stringContaining("> Check failed: build-linux (run 97, job 23)"),
  });
  expect(user).not.toHaveProperty("from");
  expect(JSON.stringify(user)).toContain("> last ***");
  expect(directory.get("session", session)?.data.pullRequest?.watch).toEqual({
    state: "on",
    wakes: 1,
  });
  expect(await get()).toMatchObject({ linkedRepository: address, watch: { wakes: 1, pending: 0 } });
  expect((await refresh()).watch?.wakes).toBe(1);
  expect(gh.api().filter((c) => c.input.includes("query Watch("))).toHaveLength(1);
  expect(logs.join(" ")).not.toContain("build-linux");
  expect(failed).toEqual([]);
  expect(await watch()).toMatchObject({ watch: { wakes: 0, pending: 0 } });
  expect(await watch(false)).toEqual({ watch: null });
  expect(await watch(false)).toEqual({ watch: null });
  expect((await items()).filter((i) => i.kind === "user")).toHaveLength(1);
});
test("a watch puts landing in the directory and takes it out again without another request", async () => {
  const { gh, responses, watch, session, directory, db, clock, refresh } = await linked();
  const summary = () => directory.get("session", session)?.data.pullRequest;
  const items = gh.items().length;
  const off = { autoMergeRequest: null, isInMergeQueue: false };
  gh.answer(none, { ...responses, Watch: state([], { ...off, isInMergeQueue: true }) });
  await watch();
  expect(summary()).toMatchObject({ state: "open", landing: true });
  await refresh();
  gh.answer(none, { ...responses, Watch: state([], off) });
  clock.advance((watchIn(db, session)!.offset || 60) * 1000);
  await vi.waitFor(() => expect(summary()).not.toHaveProperty("landing"), { timeout: 10000 });
  expect(summary()).toMatchObject({ number: 42, state: "open", watch: { state: "on" } });
  expect(gh.api().filter((c) => c.input.includes("query Watch("))).toHaveLength(2);
  expect(gh.items()).toHaveLength(items);
});
test("a working session queues a single wake which only its own turn releases", async () => {
  const { gh, responses, watch, handlers, session, agent, call, db, items } = await linked();
  await handlers["projects.setTrust"](
    { project: new SessionStore(db).session(session)!.project, trust: "trusted" },
    call,
  );
  await handlers["sessions.send"]({ session, text: "working" }, call);
  gh.answer(none, { ...responses, Watch: state([failedStatus]) });
  await watch();
  const queue = async () => (await handlers["sessions.queue"]({ session }, call)).entries;
  const [entry] = await queue();
  expect(entry?.text).toContain("Check failed: publish");
  expect(entry).not.toHaveProperty("from");
  expect(watchIn(db, session)?.last?.entry).toBe(entry?.id);
  agent.report({ type: "turn-ended", outcome: "done" });
  await vi.waitFor(() => expect(watchIn(db, session)?.last?.turn).toBeDefined());
  expect(await queue()).toHaveLength(0);
  expect((await items()).at(-1)).toMatchObject({ automatic: "watch", automaticId: "42" });
  agent.report({ type: "turn-ended", outcome: "done" });
  expect(watchIn(db, session)?.last?.turn).toBeUndefined();
  await handlers["sessions.send"]({ session, text: "try again" }, call);
  expect(watchIn(db, session)?.wakes).toBe(0);
});
test("undoing a parent archive restores its subagent without restarting its watch", async () => {
  const { start, session, db, handlers, call, gh, responses, watch } = await linked();
  const parent = await start();
  db.prepare("UPDATE sessions SET parent_id=?, started_by=? WHERE id=?").run(
    parent,
    parent,
    session,
  );
  gh.answer(none, { ...responses, Watch: state() });
  expect(await watch()).toMatchObject({ watch: { state: "on" } });
  const store = new SessionStore(db);
  for (const archived of [true, false]) {
    await handlers["sessions.archive"]({ session: parent, archived }, call);
    for (const id of [parent, session])
      expect(store.session(id)!.archivedAt !== null).toBe(archived);
    expect(watchIn(db, session)).toBeUndefined();
  }
});
test("watch start checks identity, stops on refresh and refuses a closed pull", async () => {
  const { handlers, call, session, gh, responses, watch, refresh, items } = await linked();
  for (const change of [{ number: 43 }, { repository: { ...address, owner: "wrong" } }]) {
    await expect(
      handlers["pullRequests.watch"](
        { session, repository: address, number: 42, on: true, ...change },
        call,
      ),
    ).rejects.toMatchObject({ code: "forge_conflict" });
  }
  gh.answer(none, {
    ...responses,
    Watch: state(),
    [pulls + "/42"]: { json: { ...pull, state: "closed" } },
  });
  await watch();
  expect((await refresh(true)).watch).toMatchObject({ state: "stopped", reason: "closed" });
  expect((await items()).at(-1)).toMatchObject({ text: "Stopped watching #42: it was closed." });
  await expect(watch()).rejects.toMatchObject({ code: "pull_request_closed" });
  await handlers["sessions.archive"]({ session, archived: true }, call);
  await expect(watch()).rejects.toMatchObject({ code: "session_archived" });
});
test("the 21st concurrent watch is refused until a paused watch is turned off", async () => {
  const { session, start, watch, gh, responses, db } = await linked();
  const store = new SessionStore(db);
  const ids = [session];
  for (let i = 1; i <= 20; i++) {
    const id = await start();
    store.links.savePull(id, store.links.main(session)!, "named");
    ids.push(id);
  }
  gh.answer(none, { ...responses, Watch: { status: 503, json: { message: "busy" } } });
  const running = ids.slice(0, 20).map((id) => watch(true, id));
  await expect(watch(true, ids[20])).rejects.toMatchObject({ code: "limit_reached" });
  const results = await Promise.all(running);
  expect(results.every((r) => r.watch?.state === "paused")).toBe(true);
  expect(new Set(ids.slice(0, 20).map((id) => watchIn(db, id)!.offset)).size).toBe(20);
  await expect(watch(true, ids[20])).rejects.toMatchObject({ code: "limit_reached" });
  await watch(false);
  expect((await watch(true, ids[20])).watch?.state).toBe("paused");
});
test("a review during the first pause wakes the session once across two successful reads", async () => {
  const { watch, gh, clock, db, session, items, responses } = await linked();
  clock.advance(400);
  gh.answer(none, { ...responses, Watch: { status: 503, json: { message: "busy" } } });
  const paused = (await watch()).watch!;
  expect(paused.state).toBe("paused");
  clock.advance(400);
  const review = {
    id: "review",
    author: note.author,
    state: "CHANGES_REQUESTED",
    submittedAt: new Date(clock.now()).toISOString().replace(/\.\d{3}Z$/, "Z"),
    comments: connection(),
  };
  const store = new SessionStore(db);
  for (const title of ["recovered", "again"]) {
    gh.answer(none, {
      ...responses,
      Watch: state([], { title, comments: connection([note]), reviews: connection([review]) }),
      WatchBodies: answer({
        nodes: [{ id: review.id, __typename: "PullRequestReview", body: "Fix the typo" }],
      }),
    });
    if (title === "recovered") clock.advance(paused.until! - clock.now());
    else {
      await vi.waitFor(() => expect(watchIn(db, session)?.wakes).toBe(1));
      clock.advance((watchIn(db, session)!.offset || 60) * 1000);
    }
    await vi.waitFor(() => expect(store.links.main(session)?.pullRequest.title).toBe(title), {
      timeout: 10000,
    });
  }
  expect(watchIn(db, session)).toMatchObject({ wakes: 1, events: [] });
  expect((await items()).filter((i) => i.kind === "user")).toMatchObject([
    { automatic: "watch", text: expect.stringContaining("Fix the typo") },
  ]);
});
test("repeating a watch before its first successful read keeps the original start time", async () => {
  const { watch, gh, clock, responses, watches, session } = await linked();
  gh.answer(none, { ...responses, Watch: { status: 503, json: { message: "busy" } } });
  const paused = (await watch()).watch!;
  expect(paused.state).toBe("paused");
  clock.advance(2000);
  const { repository, number, version } = watches.target(session);
  const retry = await watches.change({ session, repository, number, on: true }, "allowed", version);
  expect(retry.watch).toMatchObject({ state: "paused", since: paused.since });
});
test("switching accounts during the first pause skips the new account's history", async () => {
  const { watch, gh, clock, responses, db, session } = await linked();
  gh.answer(none, { ...responses, Watch: { status: 503, json: { message: "busy" } } });
  const paused = (await watch()).watch!;
  expect(paused.state).toBe("paused");
  expect(watchIn(db, session)?.account).toBe("ada");
  const createdAt = new Date(clock.now() + 1000).toISOString();
  gh.answer(none, {
    ...responses,
    user: { json: { login: "bob" } },
    Watch: state([], { comments: connection([{ ...note, createdAt }]) }),
    WatchBodies: answer({
      nodes: [{ id: note.id, __typename: "IssueComment", body: "Earlier comment" }],
    }),
  });
  clock.advance(paused.until! - clock.now());
  await vi.waitFor(() => expect(watchIn(db, session)?.account).toBe("bob"), { timeout: 10000 });
  expect(watchIn(db, session)).toMatchObject({ wakes: 0, events: [], cursor: { ids: [note.id] } });
  expect(gh.api().some((c) => c.input.includes("query WatchBodies"))).toBe(false);
});
test("a check that passes during the cooldown does not wake the session again", async () => {
  const { watch, gh, clock, db, session, items, responses, agent } = await linked();
  gh.answer(none, { ...responses, Watch: state([failedStatus]) });
  await watch();
  await vi.waitFor(() => expect(agent.opened[0]?.turns).toHaveLength(1));
  agent.report({ type: "turn-ended", outcome: "done" });
  gh.answer(none, { ...responses, Watch: state([failedRun]) });
  clock.advance((watchIn(db, session)!.offset || 60) * 1000);
  await vi.waitFor(() => expect(watchIn(db, session)?.events).toHaveLength(1), { timeout: 10000 });
  const store = new SessionStore(db);
  for (const title of ["passed", "still passing"]) {
    gh.answer(none, {
      ...responses,
      Watch: state(
        [{ ...failedRun, id: "rerun", conclusion: "SUCCESS" }],
        { title },
        {
          checkRunCountsByState: [{ state: "SUCCESS", count: 1 }],
        },
      ),
    });
    if (title === "still passing") clock.jump(300000);
    clock.advance(60000);
    await vi.waitFor(() => expect(store.links.main(session)?.pullRequest.title).toBe(title), {
      timeout: 10000,
    });
  }
  expect(watchIn(db, session)).toMatchObject({ wakes: 1, events: [] });
  expect((await items()).filter((i) => i.kind === "user")).toHaveLength(1);
});
test("a signed-out pause is kept until the retry, then an immediate merged result stops it", async () => {
  const { watch, gh, clock, db, session, items, responses } = await linked();
  gh.answer(none, { ...responses, user: { code: 4 } });
  expect((await watch()).watch).toMatchObject({
    state: "paused",
    reason: "signed-out",
    until: clock.now() + 600000,
  });
  const calls = gh.calls().length;
  clock.advance(599999);
  expect(gh.calls()).toHaveLength(calls);
  gh.answer(none, { ...responses, Watch: state([], { state: "MERGED" }) });
  clock.advance(1);
  await vi.waitFor(() => expect(watchIn(db, session)?.stopped).toBe("merged"), { timeout: 10000 });
  expect((await items()).filter((i) => i.kind === "notice")).toHaveLength(2);
});
test("get reads only Git and storage, including the worktree base when its remote matches", async () => {
  const { gh, get, run, handlers, call, db, project } = await setup();
  expect(await get()).toEqual({
    branch: "topic",
    suggestedBase: null,
    repository: { forge: "github", owner: "acme", name: "widget" },
    upstream: false,
    pullRequest: null,
    linkedRepository: null,
    watch: null,
  });
  run("push", "-u", "origin", "topic");
  run("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  expect(await get()).toMatchObject({ upstream: true, suggestedBase: "main" });
  run("push", "origin", "topic:release");
  const {
    session: { id: session },
  } = await handlers["sessions.start"](
    {
      project,
      agent: "test",
      worktree: {
        branch: "work",
        base: { kind: "remote", remote: "origin", branch: "release", fetch: false },
      },
    },
    call,
  );
  const read = () => handlers["pullRequests.get"]({ session }, call);
  expect((await read()).suggestedBase).toBe("release");
  run("remote", "add", "other", "git@github.com:other/other.git");
  run("config", "branch.work.pushRemote", "other");
  expect(await read()).toMatchObject({ repository: { owner: "other" }, suggestedBase: null });
  run("switch", "--detach");
  expect(await get()).toMatchObject({ branch: null, upstream: false, suggestedBase: "main" });
  for (const state of ["missing", "removed"]) {
    db.prepare("UPDATE worktrees SET state=? WHERE session_id=?").run(state, session);
    for (const action of [
      read,
      () => handlers["pullRequests.refresh"]({ session }, call),
      () => handlers["pullRequests.publish"]({ session, ...input }, call),
    ]) {
      await expect(action()).rejects.toMatchObject({
        code: "worktree_" + state,
        message: expect.not.stringContaining(root),
      });
    }
  }
  expect(gh.calls()).toHaveLength(0);
});
test.each(["closed", "merged"])(
  "refresh finds a new pull on a reused branch after the old one was %s",
  async (state) => {
    const { gh, answers, refresh } = await setup();
    gh.answer(none, { ...answers, [open()]: { json: [pull] } });
    expect((await refresh()).pullRequest?.number).toBe(42);
    const ended = { ...pull, state: "closed", merged_at: state === "merged" ? "today" : null };
    gh.answer(none, { [pulls + "/42"]: { json: ended } });
    expect((await refresh(true)).pullRequest?.state).toBe(state);
    const next = { ...pull, number: 43 };
    gh.answer(none, {
      [pulls + "/42"]: { json: ended },
      [open()]: { json: [next] },
      [pulls + "/43"]: { json: next },
    });
    expect((await refresh(true)).pullRequest?.number).toBe(43);
  },
);

test("an open link follows its original repository until merged on a different branch", async () => {
  const { gh, answers, directory, run, start, refresh, get, clock, db, session } = await setup();
  const other = await start();
  const before = directory.seq;
  gh.answer(none, { ...answers, [open()]: { json: [pull] } });
  const first = await refresh();
  expect(first.pullRequest).toMatchObject({
    number: 42,
    linkedBy: "branch",
    checkedAt: clock.now(),
  });
  expect((await refresh(false, other)).pullRequest).toEqual(first.pullRequest);
  // Each session tells its link and its branch.
  expect(directory.seq).toBe(before + 4);
  run("remote", "set-url", "origin", "git@github.com:different/widget.git");
  clock.advance(15000);
  gh.answer(none, { [pulls + "/42"]: { json: { ...pull, title: "New title" } } });
  expect((await refresh()).pullRequest).toMatchObject({
    title: "New title",
    checkedAt: clock.now(),
  });
  // The title, which search uses.
  expect(directory.seq).toBe(before + 5);
  expect(
    db.prepare("SELECT linked_at FROM session_pull_requests WHERE session_id=?").get(session)
      ?.linked_at,
  ).toBe(first.pullRequest?.checkedAt);
  const ended = { ...pull, state: "closed", merged_at: "today" };
  gh.answer({ json: [] }, { [pulls + "/42"]: { json: ended } });
  const last = await refresh(true);
  expect(last.pullRequest?.state).toBe("merged");
  expect((await refresh(true)).pullRequest).toEqual(last.pullRequest);
  run("remote", "set-url", "origin", "git@github.com:acme/widget.git");
  run("switch", "-c", "next");
  gh.answer({ json: [] }, { [pulls + "/42"]: { json: ended } });
  expect((await refresh(true)).pullRequest).toEqual(last.pullRequest);
  // The end of the pull request and the new branch.
  expect(directory.seq).toBe(before + 7);
  gh.answer(none, {
    [open("next")]: { json: [{ ...pull, number: 43, head: { ...pull.head, ref: "next" } }] },
  });
  expect((await refresh(true)).pullRequest).toMatchObject({ number: 43, linkedBy: "branch" });
  expect(directory.seq).toBe(before + 8);
  run("remote", "remove", "origin");
  expect(await get()).toMatchObject({ repository: null, pullRequest: { number: 43 } });
});
test("a forced burst shares one queued refresh and the interval starts at completion", async () => {
  const { gh, answers, clock, logs, refresh } = await setup();
  gh.answer(none, { ...answers, [open()]: { json: [pull], wait: "file" } });
  const first = refresh();
  await gh.waitFor(1);
  const rest = Array.from({ length: 10 }, (_, i) => refresh(i === 9));
  clock.advance(16000);
  expect(gh.api()).toHaveLength(1);
  gh.release();
  await Promise.all([first, ...rest]);
  expect(logs.filter((line) => line.startsWith("pullRequests.refresh"))).toHaveLength(2);
  const calls = 5;
  expect(gh.api()).toHaveLength(calls);
  clock.advance(14999);
  await refresh();
  expect(gh.api()).toHaveLength(calls);
  clock.advance(1);
  await refresh();
  expect(gh.api()).toHaveLength(calls + 1);
  await refresh(true);
  expect(gh.api()).toHaveLength(calls + 2);
});
test("an absent pull request leaves no link and a missing forge reports its error", async () => {
  const { gh, refresh, get, run } = await setup(false);
  run("switch", "main");
  await expect(refresh()).rejects.toMatchObject({ code: "forge_unavailable" });
  gh.install();
  gh.clock.advance(60000);
  gh.answer({ json: [] });
  expect((await refresh()).pullRequest).toBeNull();
  expect(gh.api()).toHaveLength(2);
  run("remote", "set-url", "origin", "git@other.example:acme/widget.git");
  run("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/release");
  expect(await get()).toMatchObject({ repository: null, suggestedBase: "release" });
  expect(await refresh(true)).toMatchObject({ repository: null, suggestedBase: "release" });
  expect(gh.api()).toHaveLength(2);
});
test("publish refuses each unready checkout before staging or changing either repository", async () => {
  const { run, remote, gh, answers, publish } = await setup(false);
  write(folder, "new");
  const snapshot = () => [
    run("rev-parse", "HEAD"),
    run("ls-files", "--stage"),
    remote("for-each-ref"),
  ];
  const before = snapshot();
  const origin = "git@github.com:acme/widget.git";
  const refusals: [string, () => void, () => void, typeof commit?][] = [
    [
      "forge_unavailable",
      () => {},
      () => {
        gh.install();
        gh.clock.advance(60000);
      },
    ],
    ["no_branch", () => run("switch", "--detach"), () => run("switch", "topic")],
    [
      "operation_in_progress",
      () => write(folder, ".git/MERGE_HEAD", run("rev-parse", "HEAD") + "\n"),
      () => unlinkSync(join(folder, ".git/MERGE_HEAD")),
    ],
    ["nothing_to_commit", () => {}, () => {}, { ...commit, all: false }],
    [
      "no_remote",
      () => run("remote", "remove", "origin"),
      () => run("remote", "add", "origin", origin),
    ],
    [
      "not_on_forge",
      () => run("remote", "set-url", "origin", "git@gitlab.com:a/b.git"),
      () => run("remote", "set-url", "origin", origin),
    ],
    [
      "forge_signed_out",
      () => gh.answer(none, { ...answers, user: { code: 4 } }),
      () => gh.answer(none, answers),
    ],
    ["same_branch", () => run("switch", "main"), () => run("switch", "topic")],
    [
      "invalid_params",
      () => run("switch", "-c", "a/".repeat(128) + "b"),
      () => run("switch", "topic"),
    ],
  ];
  for (const [code, arrange, undo, given = commit] of refusals) {
    arrange();
    await expect(publish({ commit: given })).rejects.toMatchObject({ code });
    expect(snapshot()).toEqual(before);
    undo();
  }
  run("switch", "main");
  await expect(publish({ commit })).rejects.toMatchObject({
    code: "same_branch",
    message:
      "This branch is the base branch. Move the work to a branch of its own before you publish.",
  });
  expect(gh.api().filter((call) => call.input)).toEqual([]);
  const calls = gh.calls().length;
  renameSync(join(folder, ".git"), join(root, "moved"));
  await expect(publish({ commit })).rejects.toMatchObject({ code: "not_a_repository" });
  expect(gh.calls()).toHaveLength(calls);
});
test("publishing stops before commit and push if the staged files changed", async () => {
  const { run, remote, handlers, call, session, publish } = await setup();
  write(folder, "first");
  run("add", "first");
  const status = await handlers["git.status"]({ target: { session } }, call);
  const { root, head, index } = status.repository!;
  const refs = remote("for-each-ref");
  write(folder, "second");
  run("add", "second");
  await expect(
    publish({
      expected: { root, branch: "topic", head, index },
      commit: { ...commit, all: false },
    }),
  ).rejects.toMatchObject({ code: "git_failed" });
  expect(run("rev-parse", "HEAD")).toBe(head);
  expect(remote("for-each-ref")).toBe(refs);
});

test("an existing open draft pull request is reused unchanged", async () => {
  const { run, gh, answers, publish, wait, refresh } = await setup();
  const branch = "test/" + "x".repeat(250);
  run("switch", "-c", branch);
  const match = { ...pull, draft: true, head: { ...pull.head, ref: branch } };
  gh.answer(none, {
    ...answers,
    [open(branch)]: { json: [match] },
    [open(branch) + "&base=main"]: { json: [match] },
    [pulls + "/42"]: { json: match },
  });
  await refresh();
  write(folder, "new");
  run("add", "new");
  write(folder, "other");
  const published = await publish({ commit: { ...commit, all: false } });
  expect(published).toMatchObject({
    created: false,
    pushed: { branch: branch.slice(0, 200) },
    pullRequest: { linkedBy: "published", title: pull.title, head: branch },
  });
  expect(run("status", "--short")).toBe("?? other");
  await wait();
  expect(gh.api().filter((c) => c.input)).toEqual(gh.items());
  expect(gh.items()).toHaveLength(2);
});
test("a pre-commit failure exposes no diagnostic and never pushes or opens", async () => {
  const { publish, logs, remote, gh } = await setup();
  write(folder, "new");
  logs.length = 0;
  writeFileSync(
    join(folder, ".git/hooks/pre-commit"),
    `#!/bin/sh
echo "${input.title} ${folder} ${pull.html_url} ${token}" >&2
exit 1
`,
    { mode: 0o755 },
  );
  await expect(publish({ commit })).rejects.toMatchObject({
    code: "hook_failed",
    message: "A Git hook stopped the action.",
  });
  expect(remote("for-each-ref")).toBe("");
  expect(gh.api().filter((c) => c.input)).toEqual([]);
  for (const secret of [input.title, folder, pull.html_url, token])
    expect(logs.join("").includes(secret)).toBe(false);
});
test("a rejected push reports the commit and still refreshes", async () => {
  const { publish, run, gh, bare, wait } = await setup();
  write(folder, "new");
  writeFileSync(join(bare, "hooks/pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  await expect(publish({ commit })).rejects.toMatchObject({
    code: "rejected",
    message: expect.stringMatching(/^Committed [0-9a-f]{7}\. /),
  });
  await wait();
  expect(run("log", "-1", "--format=%B")).toBe(commit.message);
  expect(gh.api().filter((c) => c.input)).toEqual([]);
});
test("the slot covers the commit and push while the session stays busy until create ends", async () => {
  const { gh, answers, handlers, call, session, start, publish, wait } = await setup();
  const other = await start();
  write(folder, "new");
  for (const hook of ["pre-commit", "pre-push"])
    writeFileSync(
      join(folder, ".git/hooks", hook),
      `#!${process.execPath}
const fs=require("node:fs");
const file="${root}/${hook}";
const watcher=fs.watch("${root}",()=>{if(fs.existsSync(file+".done")) watcher.close()});
fs.writeFileSync(file,"");
`,
      { mode: 0o755 },
    );
  gh.answer(none, { ...answers, [pulls]: { json: pull, wait: "file" } });
  const first = publish({ commit });
  try {
    for (const hook of ["pre-commit", "pre-push"]) {
      await vi.waitFor(() => expect(existsSync(join(root, hook))).toBe(true), { timeout: 10000 });
      await expect(
        handlers["git.commit"]({ target: { session }, message: "other" }, call),
      ).rejects.toMatchObject({ code: "git_busy" });
      await expect(publish({ session: other })).rejects.toMatchObject({ code: "git_busy" });
      write(root, hook + ".done");
    }
    await gh.waitFor(4);
    await expect(publish()).rejects.toMatchObject({ code: "git_busy" });
    await handlers["git.stage"]({ target: { session }, all: true }, call);
  } finally {
    for (const hook of ["pre-commit", "pre-push"]) write(root, hook + ".done");
    gh.release();
  }
  expect((await first).created).toBe(true);
  await wait();
});
test.each([true, false])(
  "publishing keeps a newly staged version with checkout checks %s",
  async (checked) => {
    const { publish, wait, run } = await setup();
    write(folder, "new", "prepared");
    run("add", "new");
    write(folder, "new", "later");
    const expected = {
      root: realpathSync(folder),
      branch: "topic",
      head: run("rev-parse", "HEAD"),
      repository: { forge: "github" as const, owner: "acme", name: "widget" },
    };
    await publish({ commit, ...(checked ? { expected } : {}) });
    expect(run("show", "HEAD:new")).toBe("prepared");
    await wait();
  },
);
test("a commit of all files leaves out what likely holds a secret, and with nothing else there is no commit", async () => {
  const { publish, wait, run } = await setup();
  write(folder, "new");
  write(folder, ".env", "KEY=1");
  await publish({ commit });
  expect(run("show", "--name-only", "--format=", "HEAD")).toBe("new");
  expect(run("status", "--porcelain")).toBe("?? .env");
  const head = run("rev-parse", "HEAD");
  await publish({ commit });
  expect(run("rev-parse", "HEAD")).toBe(head);
  await wait();
});
test("a timed out create is recovered after a commit and push", async () => {
  const { gh, clock, answers, publish, wait, get, run } = await setup();
  write(folder, "new");
  gh.answer(none, { ...answers, [pulls]: { wait: "forever" } });
  const result = publish({ commit });
  await gh.waitFor(4);
  gh.answer(none, { ...answers, [open() + "&base=main"]: { json: [pull] } });
  clock.advance(30000);
  const prefix = "Committed " + run("rev-parse", "HEAD").slice(0, 7) + " and pushed it. ";
  await expect(result).rejects.toMatchObject({
    code: "timed_out",
    message: prefix + "GitHub did not answer within 30 seconds.",
  });
  await wait();
  expect((await get()).pullRequest).toMatchObject({ linkedBy: "branch", number: 42 });
});
test("publish skips an open pull request into another base", async () => {
  const { gh, answers, publish, wait } = await setup();
  const release = { ...pull, number: 43, base: { ref: "release" } };
  gh.answer(none, {
    ...answers,
    [open()]: { json: [pull] },
    [open() + "&base=release"]: { json: [] },
    [pulls]: { json: release },
    [pulls + "/43"]: { json: release },
  });
  expect(await publish({ base: "release" })).toMatchObject({
    created: true,
    pullRequest: { number: 43, base: "release" },
  });
  await wait();
});
test("a closed match is replaced and each publish refreshes sign-in before changing Git", async () => {
  const { gh, answers, publish, wait } = await setup();
  const release = { ...pull, base: { ref: "release" } };
  gh.answer(none, {
    ...answers,
    [open() + "&base=release"]: { json: [] },
    [closed()]: { json: [{ ...release, state: "closed" }] },
    [pulls]: { json: release },
  });
  const result = await publish({ base: "release" });
  expect(result.created).toBe(true);
  expect(result.pullRequest).not.toHaveProperty("existing");
  expect(JSON.parse(gh.api().find((call) => call.input)!.input)).toEqual({
    ...input,
    head: "topic",
    base: "release",
  });
  await wait();
  gh.answer(none, { user: { code: 4 } });
  await expect(publish()).rejects.toMatchObject({ code: "forge_signed_out" });
});
test("a push bypasses the interval and refresh failure keeps the stored link", async () => {
  const { gh, answers, refresh, get, session, call, handlers, logs, directory } = await setup();
  gh.answer(none, { ...answers, [open()]: { json: [pull] } });
  const { pullRequest } = await refresh();
  const before = directory.seq;
  gh.answer({
    code: 1,
    stderr: "gh: " + input.title + " " + input.body + folder + " <token> " + pull.html_url,
  });
  await handlers["git.push"]({ target: { session } }, call);
  await vi.waitFor(
    () =>
      expect(logs.filter((line) => line.includes("(push) ended with forge_failed"))).toHaveLength(
        1,
      ),
    { timeout: 10000 },
  );
  await expect(refresh(true)).rejects.toMatchObject({
    code: "forge_failed",
    message: "The forge could not complete this action.",
  });
  gh.answer({
    code: 1,
    stderr: 'Post "https://api.github.com/graphql": dial tcp: lookup api.github.com: no such host',
  });
  await expect(refresh(true)).rejects.toMatchObject({
    code: "forge_failed",
    message:
      "The computer with the server cannot reach GitHub: no such host. Check its internet connection, then try again.",
  });
  expect((await get()).pullRequest).toEqual(pullRequest);
  expect(directory.seq).toBe(before);
});
test("a hook making another commit stops publication", async () => {
  const { run, remote, gh, publish, wait } = await setup();
  write(folder, "new");
  writeFileSync(
    join(folder, ".git/hooks/post-commit"),
    '#!/bin/sh\nif test "$(git log -1 --format=%s)" != generated; then git commit --allow-empty -m generated; fi\n',
    { mode: 0o755 },
  );
  await expect(publish({ commit })).rejects.toMatchObject({ code: "git_failed" });
  await wait();
  expect(run("log", "-1", "--format=%s")).toBe("generated");
  expect(remote("for-each-ref")).toBe("");
  expect(gh.api().some((call) => call.input)).toBe(false);
});

test.each([true, false])("staging during sign-in stops publication with all=%s", async (all) => {
  const { run, remote, gh, answers, publish, handlers, session, call } = await setup();
  write(folder, "first");
  if (!all) run("add", "first");
  write(folder, "second");
  const { root, head, index } = (await handlers["git.status"]({ target: { session } }, call))
    .repository!;
  gh.answer(none, { ...answers, user: { ...answers.user, wait: "file" } });
  const pending = publish({
    expected: { root, head, index, branch: "topic" },
    commit: { ...commit, all },
  });
  try {
    await gh.waitFor(1);
    run("add", "second");
  } finally {
    gh.release();
  }
  await expect(pending).rejects.toMatchObject({ code: "git_failed" });
  expect(run("rev-parse", "HEAD")).toBe(head);
  expect(remote("for-each-ref")).toBe("");
});

test("a new commit while checking sign-in stops publication without a commit", async () => {
  const { run, remote, gh, answers, publish } = await setup();
  gh.answer(none, { ...answers, user: { ...answers.user, wait: "file" } });
  const pending = publish();
  try {
    await gh.waitFor(1);
    run("commit", "--allow-empty", "-m", "later");
  } finally {
    gh.release();
  }
  await expect(pending).rejects.toMatchObject({ code: "git_failed" });
  expect(remote("for-each-ref")).toBe("");
  expect(gh.api().some((call) => call.input)).toBe(false);
});

test("a post-commit switch to main stops the push and create", async () => {
  const { run, remote, gh, publish, wait } = await setup();
  write(folder, "new");
  writeFileSync(join(folder, ".git/hooks/post-commit"), "#!/bin/sh\ngit switch main\n", {
    mode: 0o755,
  });
  await expect(publish({ commit })).rejects.toMatchObject({
    code: "git_failed",
    message: expect.stringMatching(/^Committed [0-9a-f]{7}\. /),
  });
  await wait();
  expect(run("branch", "--show-current")).toBe("main");
  expect(remote("for-each-ref")).toBe("");
  expect(gh.api().some((call) => call.input)).toBe(false);
});
test("a post-commit second push address stops publication", async () => {
  const { run, remote, publish, wait } = await setup();
  run("remote", "set-url", "--push", "origin", "git@github.com:acme/widget.git");
  write(folder, "new");
  writeFileSync(
    join(folder, ".git/hooks/post-commit"),
    "#!/bin/sh\ngit remote set-url --add --push origin git@github.com:other/project.git\n",
    { mode: 0o755 },
  );
  await expect(publish({ commit })).rejects.toMatchObject({ code: "git_failed" });
  await wait();
  expect(remote("for-each-ref")).toBe("");
});
test("a post-commit change of push address stops the push and create", async () => {
  const { run, remote, gh, publish, wait } = await setup();
  write(folder, "new");
  writeFileSync(
    join(folder, ".git/hooks/post-commit"),
    "#!/bin/sh\ngit remote set-url --push origin git@github.com:other/project.git\n",
    { mode: 0o755 },
  );
  await expect(publish({ commit })).rejects.toMatchObject({
    code: "git_failed",
    message: expect.stringMatching(/^Committed [0-9a-f]{7}\. /),
  });
  await wait();
  expect(run("log", "-1", "--format=%B")).toBe(commit.message);
  expect(remote("for-each-ref")).toBe("");
  expect(gh.api().some((call) => call.input)).toBe(false);
});
function beforeGit(bin: string, command: string, script: string) {
  const git = join(bin, "git");
  const real = realpathSync(git);
  unlinkSync(git);
  writeFileSync(
    git,
    `#!/bin/sh
real="${real}"
case " $* " in
  *" ${command} "*) ${script} ;;
esac
exec "$real" "$@"
`,
    { mode: 0o755 },
  );
}
test("publish gives git push its own 120000 ms deadline", async () => {
  const { env, clock, publish, wait, logs, remote } = await setup();
  const limit = 120_000;
  const started = join(root, "started");
  const release = join(root, "release");
  beforeGit(
    env.PATH,
    "push",
    `"${process.execPath}" -e '
      const fs = require("node:fs");
      const watcher = fs.watch("${root}", () => {
        if (fs.existsSync("${release}")) watcher.close();
      });
      fs.writeFileSync("${started}", "");
    '`,
  );
  for (const late of [false, true]) {
    write(folder, "new", String(late));
    const pending = publish({ commit });
    try {
      await vi.waitFor(() => expect(existsSync(started)).toBe(true), { timeout: 10000 });
      clock.advance(late ? limit : limit - 1);
    } finally {
      write(root, "release");
    }
    if (late) {
      await expect(pending).rejects.toMatchObject({ code: "timed_out" });
      await wait();
    } else {
      expect((await pending).commit).toBe(remote("rev-parse", "topic"));
      await wait();
      logs.length = 0;
      renameSync(started, started + ".first");
      renameSync(release, release + ".first");
    }
  }
});
type Linked = Awaited<ReturnType<typeof linked>>;
function restart({ db, clock, env }: Linked) {
  const stops: (() => Promise<void>)[] = [];
  const agent = testAdapter();
  const handlers = setupHandlers({
    db,
    sessionClock: clock,
    environment: async () => env,
    home,
    dataDir,
    adapters: [agent.adapter],
    onStop: (stop) => stops.push(stop),
  });
  onTestFinished(async () => {
    for (const stop of stops) await stop();
  });
  return { handlers, agent };
}
async function working(h: Linked) {
  await h.handlers["projects.setTrust"]({ project: h.project, trust: "trusted" }, h.call);
  await h.handlers["sessions.send"]({ session: h.session, text: "begin" }, h.call);
}
async function give({ session, tools, directory, handlers, call }: Linked, value: string) {
  const pending = tools.askForSecret(
    session,
    { label: "test", reason: null },
    new AbortController().signal,
  );
  const request = directory.get("session", session)!.data.request!.id;
  await handlers["sessions.answer"]({ session, request, answer: { kind: "secret", value } }, call);
  await pending;
}
test("a job tail with a multiline given value is scrubbed as one log", async () => {
  const h = await linked();
  await working(h);
  const { gh, responses, watch, session, db, handlers, call } = h;
  const value = "sample-start\nsample-end";
  await give(h, value);
  const endpoint = path + "/actions/jobs/23";
  gh.answer(none, {
    ...responses,
    Watch: state([failedRun]),
    [endpoint]: { json: job },
    [endpoint + "/logs"]: { status: 200, stdout: "before\n" + value + "\nafter" },
  });
  await watch();
  await vi.waitFor(() => expect(watchIn(db, session)?.wakes).toBe(1), { timeout: 10000 });
  const text = (await handlers["sessions.queue"]({ session }, call)).entries[0]!.text;
  expect(text.includes("sample-")).toBe(false);
  expect(text).toContain("> before\n> [secret]\n> [secret]\n> after");
});
test("an approval belongs to one watch version and only an approved stop adds a notice", async () => {
  const { watch, watches, session, gh, responses, items } = await linked();
  gh.answer(none, { ...responses, Watch: state() });
  const stop = { session, repository: address, number: 42, on: false };
  const stale = watches.target(session);
  await watch();
  await expect(watches.change(stop, "old", stale.version)).rejects.toMatchObject({
    code: "forge_conflict",
  });
  await watch(false);
  const notices = async () => (await items()).filter((i) => i.kind === "notice");
  expect(await notices()).toHaveLength(0);
  await watch();
  await watches.change(stop, "allowed", watches.target(session).version);
  expect(await notices()).toMatchObject([{ text: "Stopped watching #42 at the agent's request." }]);
});
test("the watch timer skips slow and missed checks, realigns after jumps and clears on shutdown", async () => {
  const { watch, gh, clock, responses, db, session, close, handlers, call } = await linked();
  const store = new SessionStore(db);
  await handlers["settings.update"]({ checkAgentUpdates: false }, call);
  const before = clock.pending;
  gh.answer(none, { ...responses, Watch: state() });
  await watch();
  const offset = watchIn(db, session)!.offset;
  const due = (offset || 60) * 1000;
  const reads = () => gh.api().filter((c) => c.input.includes("query Watch(")).length;
  const title = () => store.links.main(session)?.pullRequest.title;
  const wait = { timeout: 10000 };
  gh.answer(none, { ...responses, Watch: { ...state([], { title: "slow" }), wait: "file" } });
  clock.advance(due - 1);
  expect(reads()).toBe(1);
  clock.advance(1);
  await vi.waitFor(() => expect(reads()).toBe(2), wait);
  clock.jump(183000);
  gh.release();
  await vi.waitFor(() => expect(title()).toBe("slow"), wait);
  expect(reads()).toBe(2);
  gh.answer(none, { ...responses, Watch: state([], { title: "back" }) });
  clock.jump(-120000);
  clock.advance(57000);
  expect(clock.pending).toBe(before + 1);
  clock.advance(59999);
  expect(reads()).toBe(2);
  clock.advance(1);
  await vi.waitFor(() => expect(title()).toBe("back"), wait);
  gh.answer(none, { ...responses, Watch: state([], { title: "forward" }) });
  clock.jump(305000);
  clock.advance(60000);
  await vi.waitFor(() => expect(title()).toBe("forward"), wait);
  expect(reads()).toBe(4);
  await close();
  expect(clock.pending).toBe(0);
  clock.advance(600000);
  expect(reads()).toBe(4);
});
test.each([false, true])(
  "sending a queued wake now allows another comment to wake the agent, restart %s",
  async (again) => {
    const h = await linked();
    await working(h);
    const { handlers, session, db, gh, responses, clock, watch, call, agent } = h;
    gh.answer(none, { ...responses, Watch: state([failedStatus]) });
    await watch();
    const entry = watchIn(db, session)!.last!.entry!;
    await handlers["sessions.sendQueued"]({ session, entry }, call);
    agent.report({ type: "message-taken", key: entry });
    expect(new SessionStore(db).queue(session)).toHaveLength(0);
    expect(watchIn(db, session)?.last?.turn).toBeDefined();
    agent.report({ type: "turn-ended", outcome: "done" });
    if (again) await h.close();
    const next = again ? restart(h).agent : agent;
    gh.answer(none, {
      ...responses,
      Watch: state([failedStatus], {
        comments: connection([{ ...note, createdAt: new Date(clock.now() + 1000).toISOString() }]),
      }),
      WatchBodies: answer({
        nodes: [{ id: note.id, __typename: "IssueComment", body: "another comment" }],
      }),
    });
    clock.jump(300000);
    clock.advance((watchIn(db, session)!.offset || 60) * 1000);
    await vi.waitFor(() => expect(next.opened.at(-1)?.turns.at(-1)).toContain("another comment"), {
      timeout: 10000,
    });
  },
);
test("restart releases a watch whose queued message was already removed", async () => {
  const h = await linked();
  await working(h);
  const { db, session, gh, responses } = h;
  gh.answer(none, { ...responses, Watch: state([failedStatus]) });
  await h.watch();
  const entry = watchIn(db, session)!.last!.entry!;
  await h.close();
  new SessionStore(db).removeEntry(session, entry);
  restart(h);
  expect(watchIn(db, session)!.last!.entry).toBeUndefined();
});
test.each([false, true])(
  "a queued wake survives a restart, waits for success and drains once in the new mode (manual %s)",
  async (manual) => {
    const h = await linked();
    await working(h);
    const { handlers, session, db, gh, responses, clock, watch, call, close } = h;
    await handlers["sessions.markUnread"]({ session }, call);
    await handlers["sessions.snooze"](
      { session, until: manual ? untilWoken : clock.now() + 90000 },
      call,
    );
    const store = new SessionStore(db);
    expect(store.session(session)?.snoozedUntil).not.toBeNull();
    gh.answer(none, { ...responses, Watch: state([failedStatus]) });
    await watch();
    expect(store.session(session)).toMatchObject({ unread: { by: "user" }, snoozedUntil: null });
    const entry = watchIn(db, session)!.last!.entry!;
    expect(store.queue(session)).toMatchObject([{ id: entry, watch: "42" }]);
    expect(store.queue(session)[0]).not.toHaveProperty("origin");
    await close();
    const { handlers: after, agent } = restart(h);
    expect((await after["sessions.queue"]({ session }, call)).entries).toMatchObject([
      { id: entry },
    ]);
    expect(agent.opened).toHaveLength(0);
    expect(watchIn(db, session)?.last?.entry).toBe(entry);
    await after["sessions.setMode"]({ session, mode: "accept-edits" }, call);
    await after["sessions.send"]({ session, text: "resume" }, call);
    await vi.waitFor(() =>
      expect(agent.opened[0]?.turns).toEqual([
        expect.stringMatching(/^\[From Whaleshark.*\n\nresume$/s),
      ]),
    );
    agent.report({ type: "turn-ended", outcome: "done" });
    await vi.waitFor(() => expect(agent.opened[0]?.turns).toHaveLength(2));
    expect(agent.opened[0]!.options.mode).toBe("accept-edits");
    expect(store.queue(session)).toHaveLength(0);
    expect(watchIn(db, session)?.last?.turn).toBeDefined();
    const users = (await after["timeline.fetch"]({ session }, call)).items.filter(
      (i) => i.kind === "user" && i.automatic === "watch",
    );
    expect(users).toHaveLength(1);
    expect(users[0]).not.toHaveProperty("from");
  },
);
test("a child wake respects a lowered parent ceiling and preserves the incoming hop count", async () => {
  const {
    handlers,
    session: parent,
    project,
    agent,
    watch,
    refresh,
    gh,
    responses,
    call,
    db,
  } = await linked();
  await handlers["projects.setTrust"]({ project, trust: "trusted" }, call);
  await handlers["sessions.setMode"]({ session: parent, mode: "full-access" }, call);
  const signal = new AbortController().signal;
  const start = {
    project,
    agent: "test",
    mode: "full-access" as const,
    [sender]: { session: parent, signal, childStart: { parent } },
  };
  const session = (await handlers["sessions.start"](start, call)).session.id;
  await refresh(true, session);
  const send = { session, text: "from parent", [sender]: { session: parent, signal } };
  await handlers["sessions.send"](send, call);
  await vi.waitFor(() => expect(agent.opened[0]?.turns).toHaveLength(1));
  gh.answer(none, { ...responses, Watch: state([failedStatus]) });
  await watch(true, session);
  const store = new SessionStore(db);
  expect(store.queue(session)[0]?.origin).toBeUndefined();
  await handlers["sessions.setMode"]({ session: parent, mode: "ask" }, call);
  expect(store.session(session)?.mode).toBe("ask");
  agent.report({ type: "turn-ended", outcome: "done" });
  await vi.waitFor(() => expect(agent.opened[0]?.turns).toHaveLength(2));
  expect(agent.opened[0]!.switches).toEqual(["ask"]);
  expect(store.session(session)?.mode).toBe("ask");
  await expect(
    handlers["sessions.setMode"]({ session, mode: "full-access" }, call),
  ).rejects.toMatchObject({ code: "invalid_params" });
  const outgoing = {
    session: parent,
    text: "from child",
    delivery: "queue" as const,
    [sender]: { session, signal },
  };
  await handlers["sessions.send"](outgoing, call);
  expect(store.queue(parent).at(-1)?.origin).toEqual({ session, ceiling: "ask", hops: 2 });
});
test("a turn checks upstream eligibility before calling the forge", async () => {
  const { run, gh, handlers, call, session, project, agent, logs, clock, get } = await setup();
  await handlers["projects.setTrust"]({ project, trust: "trusted" }, call);
  run("config", "branch.topic.pushRemote", "origin");
  const turns = () => logs.filter((line) => line.includes("(turn) ended with "));
  const upstreams: [string, () => void, boolean, string][] = [
    ["none", () => run("config", "branch.topic.remote", "origin"), false, "ok"],
    ["local", () => run("branch", "--set-upstream-to=main", "topic"), true, "ok"],
    [
      "unsupported",
      () => {
        run("remote", "add", "source", "git@elsewhere.example:other/widget.git");
        run("config", "branch.topic.remote", "source");
        run("config", "branch.topic.merge", "refs/heads/topic");
        run("update-ref", "refs/remotes/source/topic", "HEAD");
      },
      true,
      "not_on_forge",
    ],
    [
      "supported",
      () => run("remote", "set-url", "source", "git@github.com:other/widget.git"),
      true,
      "ok",
    ],
  ];
  for (const [kind, configure, upstream, outcome] of upstreams) {
    configure();
    expect((await get()).upstream, kind).toBe(upstream);
    clock.advance(60000);
    const ended = turns().length;
    await handlers["sessions.send"]({ session, text: "silent" }, call);
    await vi.waitFor(() => expect(agent.opened[0]?.turns.length).toBeGreaterThan(ended));
    agent.report({ type: "turn-ended", outcome: "done" });
    await vi.waitFor(() => expect(turns()).toHaveLength(ended + 1), { timeout: 10000 });
    expect(turns().at(-1), kind).toContain("(turn) ended with " + outcome);
    if (kind === "supported") expect(gh.api()[0]?.args[1]).toBe(open());
    else expect(gh.calls(), kind).toEqual([]);
  }
});

test("without a client a closed pull waits for an open child pull to merge", async () => {
  const { session, start, db, gh, clock, answers, refresh, handlers, call, failed } = await setup();
  const child = await start();
  db.prepare("UPDATE sessions SET parent_id=? WHERE id=?").run(session, child);
  gh.answer(none, { ...answers, [open()]: { json: [pull] } });
  await refresh();
  const other = { ...pull, number: 43, html_url: pull.html_url.replace("/42", "/43") };
  gh.answer(none, { ...answers, [open()]: { json: [other] }, [pulls + "/43"]: { json: other } });
  await refresh(false, child);
  const initial = clock.now();
  await handlers["settings.update"]({ archiveOnClose: true }, call);
  const ended = { ...pull, state: "closed", merged_at: null };
  gh.answer(none, {
    ...answers,
    [pulls + "/42"]: { json: ended },
    [pulls + "/43"]: { json: other },
  });
  clock.advance(300000);
  const states = () =>
    db
      .prepare("SELECT state FROM session_pull_requests WHERE checked_at>? ORDER BY number")
      .all(initial);
  await vi.waitFor(() => expect(states()).toEqual([{ state: "closed" }, { state: "open" }]), {
    timeout: 10000,
  });
  clock.advance(0);
  const count = () =>
    db.prepare("SELECT count(*) AS n FROM sessions WHERE archived_at IS NOT NULL").get()?.n;
  expect(count()).toBe(0);
  gh.answer(none, {
    ...answers,
    [pulls + "/42"]: { json: ended },
    [pulls + "/43"]: { json: { ...other, state: "closed", merged_at: "today" } },
  });
  clock.advance(300000);
  await vi.waitFor(
    () => {
      clock.advance(0);
      expect(count()).toBe(2);
    },
    { timeout: 10000 },
  );
  expect(failed).toEqual([]);
});

test("polling a tree finds both merges and archives without a client", async () => {
  const { session, start, db, gh, clock, answers, refresh, handlers, call, failed } = await setup();
  const child = await start();
  db.prepare("UPDATE sessions SET parent_id=? WHERE id=?").run(session, child);
  gh.answer(none, { ...answers, [open()]: { json: [pull] } });
  await refresh();
  await refresh(false, child);
  expect(db.prepare("SELECT state FROM session_pull_requests").all()).toEqual([
    { state: "open" },
    { state: "open" },
  ]);
  await handlers["settings.update"]({ archiveAfterMerge: "now" }, call);
  gh.answer(none, {
    ...answers,
    [pulls + "/42"]: { json: { ...pull, state: "closed", merged_at: "today" } },
  });
  clock.advance(300000);
  await vi.waitFor(
    () => {
      clock.advance(0);
      expect(db.prepare("SELECT state FROM session_pull_requests").all()).toEqual([
        { state: "merged" },
        { state: "merged" },
      ]);
      expect(
        db.prepare("SELECT count(*) AS n FROM sessions WHERE archived_at IS NOT NULL").get()?.n,
      ).toBe(2);
    },
    { timeout: 10000 },
  );
  expect(failed).toEqual([]);
});

test.each(["branch", "head", "destination"])(
  "publishing refuses a changed %s before staging",
  async (change) => {
    const { run, publish } = await setup();
    const head = run("rev-parse", "HEAD");
    const expected = {
      root: realpathSync(folder),
      branch: "topic",
      head,
      repository: { forge: "github" as const, owner: "acme", name: "widget" },
    };
    if (change === "branch") run("switch", "-c", "other");
    if (change === "head") run("commit", "--allow-empty", "-m", "Later");
    if (change === "destination")
      run("remote", "set-url", "origin", "git@github.com:other/widget.git");
    write(folder, "later", "other work");
    const before = run("rev-parse", "HEAD");
    await expect(publish({ expected, commit })).rejects.toMatchObject({ code: "git_failed" });
    expect(run("rev-parse", "HEAD")).toBe(before);
    expect(run("diff", "--cached")).toBe("");
  },
);

test.each(["git.unstage", "git.stage"] as const)(
  "a changed publish destination blocks %s",
  async (method) => {
    const { run, handlers, session, call } = await setup();
    write(folder, "a", "prepared");
    run("add", "a");
    write(folder, "a", "later");
    const expected = {
      root: realpathSync(folder),
      head: run("rev-parse", "HEAD"),
      branch: "topic",
      repository: { forge: "github" as const, owner: "acme", name: "widget" },
    };
    run("remote", "set-url", "origin", "git@github.com:other/widget.git");
    await expect(
      handlers[method]({ target: { session }, all: true, expected }, call),
    ).rejects.toMatchObject({ code: "git_failed" });
    expect(run("show", ":a")).toBe("prepared");
  },
);

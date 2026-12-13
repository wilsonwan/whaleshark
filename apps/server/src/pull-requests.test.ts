import {
  mkdirSync,
  existsSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { ParsedParams } from "@whaleshark/protocol";
import { onTestFinished, expect, test, vi } from "vite-plus/test";
import { job, path } from "./forge-runs-test-support.ts";
import { state, failedRun, failedStatus } from "./watch-test-support.ts";
import { getWatch } from "./watch-state.ts";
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
import { Sessions, sender } from "./sessions.ts";
import { GitHub } from "./forge-github.ts";
import { GitHubReads } from "./forge-github-reads.ts";
import { ForgeCache } from "./forge-cache.ts";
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
  mkdirSync(dataDir, { mode: 0o700 });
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
  await vi.waitFor(() => expect(getWatch(db, session)?.wakes).toBe(1), { timeout: 10000 });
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
  expect(getWatch(db, session)?.last?.entry).toBe(entry?.id);
  agent.report({ type: "turn-ended", outcome: "done" });
  await vi.waitFor(() => expect(getWatch(db, session)?.last?.turn).toBeDefined());
  expect(await queue()).toHaveLength(0);
  expect((await items()).at(-1)).toMatchObject({ automatic: "watch", automaticId: "42" });
  agent.report({ type: "turn-ended", outcome: "done" });
  expect(getWatch(db, session)?.last?.turn).toBeUndefined();
  await handlers["sessions.send"]({ session, text: "try again" }, call);
  expect(getWatch(db, session)?.wakes).toBe(0);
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
test("an off during the immediate read takes effect before it returns", async () => {
  const { gh, responses, watch, db, session } = await linked();
  gh.answer(none, { ...responses, Watch: { ...state([failedStatus]), wait: "file" } });
  const starting = watch();
  await vi.waitFor(
    () => expect(gh.api().some((c) => c.input.includes("query Watch("))).toBe(true),
    { timeout: 10000 },
  );
  await watch(false);
  gh.release();
  expect(await starting).toEqual({ watch: null });
  expect(getWatch(db, session)).toBeUndefined();
});
test("the 21st concurrent watch is refused until a paused watch is turned off", async () => {
  const { session, start, watch, gh, responses, db } = await linked();
  const store = new SessionStore(db);
  const ids = [session];
  for (let i = 1; i <= 20; i++) {
    const id = await start();
    store.link(id, store.pullRequest(session)!);
    ids.push(id);
  }
  gh.answer(none, { ...responses, Watch: { status: 503, json: { message: "busy" } } });
  const running = ids.slice(0, 20).map((id) => watch(true, id));
  await expect(watch(true, ids[20])).rejects.toMatchObject({ code: "limit_reached" });
  const results = await Promise.all(running);
  expect(results.every((r) => r.watch?.state === "paused")).toBe(true);
  expect(new Set(ids.slice(0, 20).map((id) => getWatch(db, id)!.offset)).size).toBe(20);
  await expect(watch(true, ids[20])).rejects.toMatchObject({ code: "limit_reached" });
  await watch(false);
  expect((await watch(true, ids[20])).watch?.state).toBe("paused");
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
  await vi.waitFor(() => expect(getWatch(db, session)?.stopped).toBe("merged"), { timeout: 10000 });
  expect((await items()).filter((i) => i.kind === "notice")).toHaveLength(2);
});
test("unqueue releases the exact wake and a refused archive leaves the watch running", async () => {
  const { watch, gh, responses, handlers, session, call, db, items } = await linked();
  await handlers["sessions.send"]({ session, text: "working" }, call);
  gh.answer(none, { ...responses, Watch: state([failedStatus]) });
  await watch();
  const entry = getWatch(db, session)!.last!.entry!;
  await expect(
    handlers["sessions.archive"]({ session, archived: true }, call),
  ).rejects.toMatchObject({ code: "session_busy" });
  await handlers["sessions.unqueue"]({ session, entry }, call);
  expect(getWatch(db, session)?.last?.entry).toBeUndefined();
  await watch();
  expect((await handlers["sessions.queue"]({ session }, call)).entries).toEqual([]);
  expect((await items()).some((i) => i.kind === "request")).toBe(true);
});
test("a failed acceptance rolls back and restart delivers the pending event exactly once", async () => {
  const { watch, gh, responses, db, session, failed, close, env, clock, call } = await linked();
  gh.answer(none, { ...responses, Watch: state([failedStatus]) });
  db.exec(
    "CREATE TRIGGER fail_send BEFORE INSERT ON timeline_items WHEN json_extract(NEW.body,'$.automatic')='watch' BEGIN SELECT RAISE(ABORT,'rollback wake'); END;",
  );
  await watch();
  await vi.waitFor(() => expect(String(failed[0])).toContain("rollback wake"));
  expect(getWatch(db, session)).toMatchObject({ wakes: 0, events: [{ id: "status" }] });
  db.exec("DROP TRIGGER fail_send");
  await close();
  for (let i = 0; i < 2; i++) {
    const stops: (() => Promise<void>)[] = [];
    const h = setupHandlers({
      sessionClock: clock,
      db,
      dataDir,
      home,
      adapters: [testAdapter().adapter],
      environment: async () => env,
      onStop: (stop) => stops.push(stop),
    });
    const before = gh.api().length;
    const w = getWatch(db, session)!;
    clock.advance(60000 - ((clock.now() - w.offset * 1000 + 60000) % 60000));
    await vi.waitFor(() => expect(gh.api().length).toBeGreaterThanOrEqual(before + 2), {
      timeout: 10000,
    });
    await vi.waitFor(() => expect(getWatch(db, session)?.wakes).toBe(1), { timeout: 10000 });
    const items = (await h["timeline.fetch"]({ session }, call)).items;
    expect(items.filter((item) => item.kind === "user")).toHaveLength(1);
    for (const stop of stops) await stop();
  }
});
test("a signed-out state read pauses once and explicit enable retries with the current account", async () => {
  const { watch, gh, responses, items } = await linked();
  gh.answer(none, { ...responses, Watch: { code: 4 } });
  expect((await watch()).watch?.reason).toBe("signed-out");
  expect((await watch()).watch?.reason).toBe("signed-out");
  expect((await items()).filter((i) => i.kind === "notice")).toHaveLength(1);
  gh.answer(none, { ...responses, Watch: state() });
  expect((await watch()).watch?.state).toBe("on");
});
test("the rate block prevents calls across restarts of watching until its deadline and offset", async () => {
  const { watch, gh, responses, clock, session, db } = await linked();
  gh.answer(none, {
    ...responses,
    Watch: {
      status: 403,
      headers: { "x-ratelimit-remaining": "0" },
      json: { message: "rate limit exceeded" },
    },
  });
  const result = await watch();
  expect(result.watch?.reason).toBe("rate-limited");
  const count = gh.calls().length;
  await watch();
  expect(gh.calls()).toHaveLength(count);
  gh.answer(none, { ...responses, Watch: state() });
  clock.advance(result.watch!.until! - clock.now() - 1);
  expect(gh.calls()).toHaveLength(count);
  clock.advance(1);
  await vi.waitFor(() => expect(getWatch(db, session)?.pause).toBeUndefined(), { timeout: 10000 });
});
test("a full queue defers a wake without reading logs on a different push repository", async () => {
  const { watch, run, gh, responses, db, session, handlers, call } = await linked();
  await handlers["sessions.send"]({ session, text: "working" }, call);
  for (let i = 0; i < 20; i++)
    await handlers["sessions.send"]({ session, text: "later", delivery: "queue" }, call);
  run("remote", "set-url", "origin", "git@github.com:other/widget.git");
  gh.answer(none, { ...responses, Watch: state([failedRun]) });
  await watch();
  await vi.waitFor(() => expect(gh.api().some((c) => c.input.includes("query Watch("))).toBe(true));
  const entries = (await handlers["sessions.queue"]({ session }, call)).entries;
  expect(entries).toHaveLength(20);
  expect(getWatch(db, session)?.events).toHaveLength(1);
  await handlers["sessions.unqueue"]({ session, entry: entries[0]!.id }, call);
  await watch();
  await vi.waitFor(() => expect(getWatch(db, session)?.wakes).toBe(1), { timeout: 10000 });
  expect((await handlers["sessions.queue"]({ session }, call)).entries.at(-1)?.text).toContain(
    "Its log could not be read.",
  );
  expect(gh.api().every((c) => !c.args.join(" ").includes("/actions/jobs/"))).toBe(true);
});
test("a forced refresh cancels a stale check and archive clears the retained watch", async () => {
  const { watch, session, handlers, call, refresh, gh, responses, db, items } = await linked();
  gh.answer(none, { ...responses, Watch: { ...state([failedStatus]), wait: "file" } });
  const reading = watch();
  await vi.waitFor(
    () => expect(gh.api().some((c) => c.input.includes("query Watch("))).toBe(true),
    { timeout: 10000 },
  );
  await refresh(true);
  gh.release();
  await reading;
  expect((await items()).some((i) => i.kind === "user")).toBe(false);
  await handlers["sessions.archive"]({ session, archived: true }, call);
  await handlers["sessions.archive"]({ session, archived: false }, call);
  expect(getWatch(db, session)).toBeUndefined();
  expect((await items()).some((i) => i.kind === "notice")).toBe(false);
});
test("a hold retains new events without prefetching the log and releases them on the next check", async () => {
  const { session, watch, clock, db, gh, responses, tools } = await linked();
  const ready = vi.spyOn(Sessions.prototype, "watchReady");
  const delivery = vi.spyOn(Sessions.prototype, "reportWatch");
  tools.setHold(session, { reason: "test", until: clock.now() + 60000 });
  gh.answer(none, { ...responses, Watch: state([failedRun]) });
  expect((await watch()).watch?.pending).toBe(1);
  expect(ready.mock.results).toMatchObject([{ value: false }]);
  expect(delivery).not.toHaveBeenCalled();
  expect(gh.api().some((c) => c.args[1]?.includes("/actions/jobs/"))).toBe(false);
  tools.setHold(session, undefined);
  const w = getWatch(db, session)!;
  clock.advance((w.offset || 60) * 1000);
  await vi.waitFor(() => expect(getWatch(db, session)?.wakes).toBe(1), { timeout: 10000 });
  expect(gh.api().some((c) => c.args[1]?.includes("/actions/jobs/"))).toBe(true);
});
test("publish to another repository with the same number clears the old watch and its pending work", async () => {
  const { watch, session, tools, run, gh, responses, publish, items, db, get, clock } =
    await linked();
  tools.setHold(session, { reason: "pending", until: clock.now() + 60000 });
  gh.answer(none, { ...responses, Watch: state([failedStatus]) });
  await watch();
  expect(getWatch(db, session)?.events).toHaveLength(1);
  tools.setHold(session, undefined);
  run("remote", "set-url", "origin", "git@github.com:new/widget.git");
  const other = Object.fromEntries(
    Object.entries(responses).map(([key, value]) => [
      key.replace("acme/widget", "new/widget").replace("acme%3A", "new%3A"),
      value,
    ]),
  );
  gh.answer(none, {
    ...other,
    [open().replace("acme/widget", "new/widget").replace("acme%3A", "new%3A")]: { json: [] },
  });
  await publish();
  expect(getWatch(db, session)).toBeUndefined();
  expect(await get()).toMatchObject({ linkedRepository: { owner: "new" }, watch: null });
  expect((await items()).at(-1)).toMatchObject({
    text: expect.stringContaining("a different repository"),
  });
});
test("the watch table participates in the link transaction and rejects a failed update", async () => {
  const { db, session, gh, responses, watch } = await linked();
  gh.answer(none, { ...responses, Watch: state() });
  db.exec(
    "CREATE TRIGGER reject_watch BEFORE INSERT ON pull_request_watches WHEN json_extract(NEW.data,'$.head') IS NOT NULL BEGIN SELECT RAISE(ABORT,'failed watch'); END;",
  );
  await expect(watch()).rejects.toThrow("failed watch");
  expect(getWatch(db, session)?.cursor).toBeNull();
  expect(new SessionStore(db).pullRequest(session)?.pullRequest.title).toBe(pull.title);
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
  "an open link follows its original repository until %s on a different branch",
  async (state) => {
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
    expect(directory.seq).toBe(before + 2);
    run("remote", "set-url", "origin", "git@github.com:different/widget.git");
    clock.advance(15000);
    gh.answer(none, { [pulls + "/42"]: { json: { ...pull, title: "New title" } } });
    expect((await refresh()).pullRequest).toMatchObject({
      title: "New title",
      checkedAt: clock.now(),
    });
    expect(directory.seq).toBe(before + 2);
    expect(
      db.prepare("SELECT linked_at FROM session_pull_requests WHERE session_id=?").get(session)
        ?.linked_at,
    ).toBe(first.pullRequest?.checkedAt);
    const ended = { ...pull, state: "closed", merged_at: state === "merged" ? "today" : null };
    gh.answer(none, { [pulls + "/42"]: { json: ended } });
    const last = await refresh(true);
    expect(last.pullRequest?.state).toBe(state);
    expect((await refresh(true)).pullRequest).toEqual(last.pullRequest);
    run("remote", "set-url", "origin", "git@github.com:acme/widget.git");
    run("switch", "-c", "next");
    gh.answer({ json: [] });
    expect((await refresh(true)).pullRequest).toEqual(last.pullRequest);
    expect(directory.seq).toBe(before + 3);
    gh.answer(none, {
      [open("next")]: { json: [{ ...pull, number: 43, head: { ...pull.head, ref: "next" } }] },
    });
    expect((await refresh(true)).pullRequest).toMatchObject({ number: 43, linkedBy: "branch" });
    expect(directory.seq).toBe(before + 4);
    run("remote", "remove", "origin");
    expect(await get()).toMatchObject({ repository: null, pullRequest: { number: 43 } });
  },
);

test.each([false, true])(
  "a burst shares one queued refresh, with force %s, and the interval starts at completion",
  async (force) => {
    const { gh, answers, clock, logs, refresh } = await setup();
    gh.answer(none, { ...answers, [open()]: { json: [pull], wait: "file" } });
    const first = refresh();
    await gh.waitFor(1);
    const rest = Array.from({ length: 10 }, (_, i) => refresh(force && i === 9));
    clock.advance(16000);
    expect(gh.api()).toHaveLength(1);
    gh.release();
    await Promise.all([first, ...rest]);
    expect(logs.filter((line) => line.startsWith("pullRequests.refresh"))).toHaveLength(2);
    const calls = force ? 6 : 3;
    expect(gh.api()).toHaveLength(calls);
    clock.advance(14999);
    await refresh();
    expect(gh.api()).toHaveLength(calls);
    clock.advance(1);
    await refresh();
    expect(gh.api()).toHaveLength(calls + 3);
    await refresh(true);
    expect(gh.api()).toHaveLength(calls + 6);
  },
);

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

test("a rejected database transaction leaves the directory unchanged and escalates in a background refresh", async () => {
  const { gh, answers, directory, handlers, session, call, refresh, db, failed } = await setup();
  const before = directory.seq;
  gh.answer(none, { ...answers, [open()]: { json: [pull] } });
  db.exec(
    "CREATE TRIGGER refuse BEFORE INSERT ON session_pull_requests BEGIN SELECT RAISE(ABORT,'link failed'); END;",
  );
  await expect(refresh()).rejects.toThrow("link failed");
  await handlers["git.push"]({ target: { session } }, call);
  await vi.waitFor(() => expect(String(failed[0])).toContain("link failed"), { timeout: 10000 });
  expect(directory.seq).toBe(before);
  expect(db.prepare("SELECT * FROM session_pull_requests").all()).toEqual([]);
});

test("the summary alone caps counts and deleting the session deletes its link", async () => {
  const { gh, answers, db, session, get, refresh } = await setup();
  gh.answer(none, { ...answers, [open()]: { json: [pull] } });
  await refresh();
  const store = new SessionStore(db);
  const link = store.pullRequest(session)!;
  link.pullRequest.checks.counts.failed = 100001;
  link.pullRequest.checks.counts.pending = 100002;
  link.pullRequest.linkedBy = "new-kind";
  expect(store.link(session, link)).toMatchObject({ failed: 99999, pending: 99999 });
  expect((await get()).pullRequest).toMatchObject({
    linkedBy: "new-kind",
    checks: { counts: { failed: 100001, pending: 100002 } },
  });
  db.prepare("DELETE FROM sessions WHERE id=?").run(session);
  expect(store.pullRequest(session)).toBeUndefined();
});

test.each([
  "no_branch",
  "operation_in_progress",
  "nothing_to_commit",
  "no_remote",
  "not_on_forge",
  "forge_signed_out",
  "forge_unavailable",
  "same_branch",
  "invalid_params",
])("publish refuses %s before staging or changing either repository", async (code) => {
  const { run, remote, gh, answers, publish } = await setup(code !== "forge_unavailable");
  write(folder, "new");
  switch (code) {
    case "no_branch":
      run("switch", "--detach");
      break;
    case "operation_in_progress":
      write(folder, ".git/MERGE_HEAD", run("rev-parse", "HEAD") + "\n");
      break;
    case "no_remote":
      run("remote", "remove", "origin");
      break;
    case "not_on_forge":
      run("remote", "set-url", "origin", "git@gitlab.com:a/b.git");
      break;
    case "forge_signed_out":
      gh.answer(none, { ...answers, user: { code: 4 } });
      break;
    case "same_branch":
      run("switch", "main");
      break;
    case "invalid_params":
      run("switch", "-c", "a/".repeat(128) + "b");
      break;
  }
  const snapshot = () => [
    run("rev-parse", "HEAD"),
    run("ls-files", "--stage"),
    remote("for-each-ref"),
  ];
  const before = snapshot();
  await expect(
    publish({ commit: { ...commit, all: code !== "nothing_to_commit" } }),
  ).rejects.toMatchObject({
    code,
    ...(code === "same_branch"
      ? {
          message:
            "This branch is the base branch. Move the work to a branch of its own before you publish.",
        }
      : {}),
  });
  expect(snapshot()).toEqual(before);
  expect(gh.api().filter((call) => call.input)).toEqual([]);
});

test("a non-repository and an empty all commit fail before forge access", async () => {
  const { gh, publish } = await setup();
  await expect(publish({ commit })).rejects.toMatchObject({ code: "nothing_to_commit" });
  renameSync(join(folder, ".git"), join(root, "moved"));
  await expect(publish({ commit })).rejects.toMatchObject({ code: "not_a_repository" });
  expect(gh.calls()).toEqual([]);
});

test.each([true, false])(
  "an existing open pull request is reused unchanged, draft %s",
  async (draft) => {
    const { run, gh, answers, publish, wait, refresh } = await setup();
    const branch = "test/" + "x".repeat(250);
    run("switch", "-c", branch);
    const match = { ...pull, draft, head: { ...pull.head, ref: branch } };
    gh.answer(none, {
      ...answers,
      [open(branch)]: { json: [match] },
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
    expect(gh.api().filter((c) => c.input)).toEqual([]);
    expect(gh.api().filter((c) => c.args[1] === pulls + "/42")).toHaveLength(1);
  },
);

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
    await gh.waitFor(5);
    await expect(publish()).rejects.toMatchObject({ code: "git_busy" });
    await handlers["git.stage"]({ target: { session }, all: true }, call);
  } finally {
    for (const hook of ["pre-commit", "pre-push"]) write(root, hook + ".done");
    gh.release();
  }
  expect((await first).created).toBe(true);
  await wait();
});

test.each([false, true])(
  "a timed out create is recovered after a push, with commit %s",
  async (withCommit) => {
    const { gh, clock, answers, publish, wait, get, run } = await setup();
    write(folder, "new");
    gh.answer(none, { ...answers, [pulls]: { wait: "forever" } });
    const result = publish(withCommit ? { commit } : {});
    await gh.waitFor(5);
    gh.answer(none, { ...answers, [open()]: { json: [pull] } });
    clock.advance(30000);
    const prefix = withCommit
      ? "Committed " + run("rev-parse", "HEAD").slice(0, 7) + " and pushed it. "
      : "Pushed. ";
    await expect(result).rejects.toMatchObject({
      code: "timed_out",
      message: prefix + "GitHub did not answer within 30 seconds.",
    });
    await wait();
    expect((await get()).pullRequest).toMatchObject({ linkedBy: "branch", number: 42 });
  },
);

test("a closed match is replaced and each publish refreshes sign-in before changing Git", async () => {
  const { gh, answers, publish, wait } = await setup();
  gh.answer(none, { ...answers, [closed()]: { json: [{ ...pull, state: "closed" }] } });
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

test.each([true, false])(
  "a delayed branch lookup (match %s) returns the newer publication",
  async (match) => {
    const { gh, answers, refresh, publish, get, wait } = await setup();
    gh.answer(none, { [open()]: { json: match ? [{ ...pull, number: 1 }] : [], wait: "file" } });
    const pending = refresh();
    await gh.waitFor(1);
    gh.answer(none, answers);
    try {
      expect((await publish()).pullRequest.number).toBe(42);
    } finally {
      gh.release();
    }
    expect((await pending).pullRequest).toMatchObject({ number: 42, linkedBy: "published" });
    await wait();
    expect((await get()).pullRequest).toMatchObject({ number: 42, linkedBy: "published" });
  },
);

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
  expect((await get()).pullRequest).toEqual(pullRequest);
  expect(directory.seq).toBe(before);
});

test("publish sends the full branch and local default, even when push abbreviates its reply", async () => {
  const { gh, run, answers, publish, wait } = await setup();
  const branch = "other/" + "y".repeat(249);
  run("switch", "-c", branch);
  run("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/release");
  const created = { ...pull, head: { ...pull.head, ref: branch }, base: { ref: "release" } };
  gh.answer(none, {
    ...answers,
    [open(branch)]: { json: [] },
    [closed(branch)]: { json: [] },
    [pulls]: { json: created },
    [pulls + "/42"]: { json: created },
  });
  const result = await publish();
  expect(result.pushed.branch).toBe(branch.slice(0, 200));
  expect(JSON.parse(gh.api().find((c) => c.input)!.input)).toEqual({
    ...input,
    base: "release",
    head: branch,
  });
  expect(gh.api().some((c) => c.args[1] === "repos/acme/widget")).toBe(false);
  await wait();
});

test.each(["checkout", "push address"])(
  "a changed %s during sign-in stops publish before any write",
  async (change) => {
    const { gh, answers, run, remote, publish } = await setup();
    write(folder, "new");
    const snapshot = () => [
      run("for-each-ref"),
      run("ls-files", "--stage"),
      remote("for-each-ref"),
    ];
    const before = snapshot();
    gh.answer(none, { ...answers, user: { ...answers.user, wait: "file" } });
    const pending = publish({ commit });
    try {
      await gh.waitFor(1);
      if (change === "checkout") run("switch", "main");
      else run("remote", "set-url", "--push", "origin", "git@github.com:other/project.git");
    } finally {
      gh.release();
    }
    await expect(pending).rejects.toMatchObject({ code: "git_failed" });
    expect(snapshot()).toEqual(before);
    expect(gh.api().some((call) => call.input)).toBe(false);
  },
);

test("a post-commit checkout still reports the new commit on the pushed branch", async () => {
  const { run, remote, publish, wait } = await setup();
  write(folder, "new");
  writeFileSync(join(folder, ".git/hooks/post-commit"), "#!/bin/sh\ngit switch main\n", {
    mode: 0o755,
  });
  const result = await publish({ commit });
  await wait();
  expect(run("branch", "--show-current")).toBe("main");
  expect(result.commit).toBe(remote("rev-parse", "topic"));
  expect(result.commit).toBe(run("rev-parse", "topic"));
  expect(result.commit).not.toBe(run("rev-parse", "main"));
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

test.each(["open", "merged"])(
  "a timed out create recovers on the published branch despite a previous %s link",
  async (state) => {
    const { run, gh, clock, refresh, get, publish, wait, answers } = await setup();
    if (state === "open") run("switch", "main");
    const previous =
      state === "open"
        ? { ...pull, head: { ...pull.head, ref: "main" } }
        : { ...pull, state: "closed", merged_at: "today" };
    gh.answer(none, {
      ...answers,
      [state === "open" ? open("main") : closed()]: { json: [previous] },
    });
    expect((await refresh()).pullRequest).toMatchObject({ number: 42, state });
    if (state === "open") run("switch", "topic");
    gh.answer(none, { ...answers, [pulls]: { wait: "forever" } });
    const pending = publish();
    await vi.waitFor(() => expect(gh.api().some((c) => c.input)).toBe(true), { timeout: 10000 });
    run("remote", "set-url", "origin", "git@github.com:other/project.git");
    gh.answer(none, { ...answers, [open()]: { json: [{ ...pull, number: 43 }] } });
    clock.advance(30000);
    await expect(pending).rejects.toMatchObject({ code: "timed_out" });
    await wait();
    expect((await get()).pullRequest).toMatchObject({ number: 43, linkedBy: "branch" });
    expect(gh.api().some((c) => c.args[1] === pulls + "/42")).toBe(false);
  },
);

test("a branch lookup cannot install a link after the checkout changes", async () => {
  const { run, gh, refresh, get } = await setup();
  gh.answer(none, { [open()]: { json: [pull], wait: "file" } });
  const pending = refresh();
  try {
    await gh.waitFor(1);
    run("switch", "main");
    gh.answer(none, { [open("main")]: { json: [] }, [closed("main")]: { json: [] } });
  } finally {
    gh.release();
  }
  expect((await pending).pullRequest).toBeNull();
  expect((await get()).pullRequest).toBeNull();
  expect((await refresh(true)).pullRequest).toBeNull();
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

test.each(["destination", "tip"])(
  "if the %s changes as Git pushes, publish stops before creating a pull request",
  async (change) => {
    const { env, gh, publish, wait } = await setup();
    write(folder, "new");
    beforeGit(
      env.PATH,
      "push",
      change === "destination"
        ? '"$real" remote set-url --push origin git@github.com:other/project.git'
        : '"$real" update-ref refs/heads/topic refs/heads/main',
    );
    await expect(publish({ commit })).rejects.toMatchObject({
      code: "git_failed",
      message: expect.stringMatching(/^Committed [0-9a-f]{7} and pushed it\. /),
    });
    await wait();
    expect(gh.api().some((c) => c.input)).toBe(false);
  },
);

test.each([
  ["add", 60_000],
  ["commit", 300_000],
  ["push", 120_000],
] as const)("publish gives git %s its own %i ms deadline", async (command, limit) => {
  const { env, clock, publish, wait, logs, remote } = await setup();
  const started = join(root, "started");
  const release = join(root, "release");
  beforeGit(
    env.PATH,
    command,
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
      if (command === "push") await wait();
    } else {
      expect((await pending).commit).toBe(remote("rev-parse", "topic"));
      await wait();
      logs.length = 0;
      renameSync(started, started + ".first");
      renameSync(release, release + ".first");
    }
  }
});

test.each([true, false])(
  "a queued recovery replaces the old link only for a new open match (%s)",
  async (found) => {
    const { gh, clock, answers, run, refresh, get, publish, wait } = await setup();
    gh.answer(none, { [open()]: { json: [pull] } });
    const original = (await refresh()).pullRequest;
    run("switch", "-c", "next");
    gh.answer(none, {
      ...answers,
      [open("next")]: { json: [] },
      [closed("next")]: { json: [] },
      [pulls]: { wait: "forever" },
      [pulls + "/42"]: { json: pull, wait: "file" },
    });
    const pending = publish();
    await vi.waitFor(() => expect(gh.api().some((c) => c.input)).toBe(true), { timeout: 10000 });
    clock.advance(1000);
    const running = refresh(true);
    await vi.waitFor(() => expect(gh.api().at(-1)?.args[1]).toBe(pulls + "/42"), {
      timeout: 10000,
    });
    const queued = refresh();
    const other = { ...pull, number: 43, head: { ...pull.head, ref: "next" } };
    gh.answer(none, {
      [open("next")]: { json: found ? [other] : [] },
      [closed("next")]: { json: [{ ...other, state: "closed" }] },
    });
    run("switch", "main");
    clock.advance(29000);
    try {
      await expect(pending).rejects.toMatchObject({ code: "timed_out" });
    } finally {
      gh.release();
    }
    expect((await running).pullRequest?.number).toBe(original?.number);
    const result = (await queued).pullRequest;
    await wait();
    expect(result?.number).toBe(found ? 43 : 42);
    expect((await get()).pullRequest).toEqual(result);
  },
);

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
test("turn-on behind a forced refresh commits the baseline before replying", async () => {
  const { gh, responses, watch, db, session, refresh, directory } = await linked();
  gh.answer(none, { ...responses, [pulls + "/42"]: { json: pull, wait: "file" }, Watch: state() });
  const pending = refresh(true);
  await vi.waitFor(() => expect(gh.api().some((c) => c.args[1] === pulls + "/42")).toBe(true), {
    timeout: 10000,
  });
  const starting = watch();
  expect(directory.get("session", session)?.data.pullRequest?.watch?.state).toBe("on");
  gh.release();
  await pending;
  expect((await starting).watch?.state).toBe("on");
  expect(getWatch(db, session)?.cursor).toEqual({ at: -1, ids: [] });
});
test.each([true, false])(
  "refresh clears prior-head failure keys and events with hold %s",
  async (held) => {
    const { gh, responses, watch, db, session, refresh, tools, clock } = await linked();
    if (held) tools.setHold(session, { reason: "wait", until: clock.now() + 600000 });
    gh.answer(none, { ...responses, Watch: state([failedStatus]) });
    await watch();
    expect(getWatch(db, session)?.failed).toEqual(["status"]);
    gh.answer(none, {
      ...responses,
      [pulls + "/42"]: { json: { ...pull, head: { ...pull.head, sha: "b".repeat(40) } } },
    });
    await refresh(true);
    expect(getWatch(db, session)).toMatchObject({ events: [], failed: [], head: "b".repeat(40) });
    gh.answer(none, { ...responses, Watch: state([failedStatus]) });
    await refresh(true);
    expect((await watch()).watch?.pending).toBe(1);
  },
);
test("changing login reacquires a pending failure with the new reading", async () => {
  const { gh, responses, watch, session, tools, clock, handlers, call, db } = await linked();
  tools.setHold(session, { reason: "hold", until: clock.now() + 600000 });
  gh.answer(none, { ...responses, Watch: state([failedStatus]) });
  await watch();
  gh.answer(none, {
    ...responses,
    user: { json: { login: "bob" } },
    Watch: state([{ ...failedStatus, context: "updated" }]),
  });
  await handlers["forge.account"]({ forge: "github", refresh: true }, call);
  await watch();
  expect(getWatch(db, session)).toMatchObject({ account: "bob", events: [{ name: "updated" }] });
});
test("a rate pause survives handler restart and explicit enable without a forge call", async () => {
  const h = await linked();
  const { gh, responses, watch, session, call, close } = h;
  const other = await h.start();
  await h.refresh(true, other);
  gh.answer(none, {
    ...responses,
    Watch: { status: 429, json: { message: "rate limit exceeded" } },
  });
  const paused = (await watch()).watch!;
  expect(paused.reason).toBe("rate-limited");
  await close();
  const count = gh.calls().length;
  const { handlers } = restart(h);
  const result = await handlers["pullRequests.watch"](
    { session, repository: address, number: 42, on: true },
    call,
  );
  expect(gh.calls()).toHaveLength(count);
  expect(result.watch?.until).toBe(paused.until);
  const second = await handlers["pullRequests.watch"](
    { session: other, repository: address, number: 42, on: true },
    call,
  );
  expect(second.watch?.reason).toBe("rate-limited");
  expect(gh.calls()).toHaveLength(count);
});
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
  await vi.waitFor(() => expect(getWatch(db, session)?.wakes).toBe(1), { timeout: 10000 });
  const text = (await handlers["sessions.queue"]({ session }, call)).entries[0]!.text;
  expect(text.includes("sample-")).toBe(false);
  expect(text).toContain("> before\n> [secret]\n> [secret]\n> after");
});
test("a queued watch message is scrubbed again when its turn starts", async () => {
  const h = await linked();
  await working(h);
  const { gh, responses, watch, agent, items } = h;
  gh.answer(none, { ...responses, Watch: state([failedStatus]) });
  await watch();
  await give(h, failedStatus.context);
  agent.report({ type: "turn-ended", outcome: "done" });
  await vi.waitFor(() => expect(agent.opened[0]?.turns).toHaveLength(2));
  expect(agent.opened[0]!.turns[1]!.includes(failedStatus.context)).toBe(false);
  expect((await items()).at(-1)).toMatchObject({
    text: expect.stringContaining("Check failed: [secret]"),
  });
});

test("a newer refresh or enable cancels an in-flight watch read before it can publish", async () => {
  const { watch, refresh, gh, responses, db, session } = await linked();
  const reads = vi.spyOn(GitHubReads.prototype, "watchState");
  gh.answer(none, { ...responses, Watch: { ...state([failedStatus]), wait: "file" } });
  const first = watch();
  await vi.waitFor(
    () => expect(gh.api().some((c) => c.input.includes("query Watch("))).toBe(true),
    { timeout: 10000 },
  );
  const next = watch();
  expect(reads.mock.calls[0]![3].signal.aborted).toBe(true);
  await first;
  await vi.waitFor(
    () => expect(gh.api().filter((c) => c.input.includes("query Watch("))).toHaveLength(2),
    { timeout: 10000 },
  );
  gh.answer(none, { ...responses, [pulls + "/42"]: { json: pull, wait: "probe" } });
  const refreshing = refresh(true);
  await vi.waitFor(() => expect(gh.api().at(-1)?.args[1]).toBe(pulls + "/42"), { timeout: 10000 });
  expect(reads.mock.calls[1]![3].signal.aborted).toBe(true);
  gh.releaseProbe();
  gh.release();
  await Promise.all([next, refreshing]);
  expect(getWatch(db, session)?.failed).toEqual([]);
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
test("archive logs the stop once without a notice", async () => {
  const { session, handlers, watch, gh, responses, logs, call, items } = await linked();
  gh.answer(none, { ...responses, Watch: state() });
  await watch();
  await handlers["sessions.archive"]({ session, archived: true }, call);
  await handlers["sessions.archive"]({ session, archived: false }, call);
  expect(
    logs.filter(
      (s) => s.includes("Watch session") && s.includes(session) && s.includes("archived"),
    ),
  ).toHaveLength(1);
  expect((await items()).some((i) => i.kind === "notice")).toBe(false);
});
test.each(["read", "delivery"])("a different login at %s prevents stale work", async (stage) => {
  const { gh, responses, watch, session, db, items } = await linked();
  gh.answer(none, { ...responses, Watch: state([failedStatus]) });
  const change = () => vi.spyOn(ForgeCache.prototype, "login", "get").mockReturnValue("other");
  if (stage === "read") {
    vi.spyOn(GitHub.prototype, "watchState").mockImplementationOnce(async function (
      this: GitHubReads,
      ...args
    ) {
      const result = await GitHubReads.prototype.watchState.apply(this, args);
      change();
      return result;
    });
  } else {
    vi.spyOn(Sessions.prototype, "watchReady").mockImplementationOnce(() => {
      change();
      return true;
    });
  }
  await watch();
  expect(getWatch(db, session)).toMatchObject({
    wakes: 0,
    failed: stage === "read" ? [] : ["status"],
  });
  expect((await items()).some((i) => i.kind === "user")).toBe(false);
});
test("watch readiness is checked before delivery and once more inside acceptance", async () => {
  const { watch, db, session, gh, responses, tools, clock } = await linked();
  gh.answer(none, { ...responses, Watch: state([failedStatus]) });
  const ready = vi.spyOn(Sessions.prototype, "watchReady");
  const report = vi.spyOn(Sessions.prototype, "reportWatch").mockResolvedValueOnce();
  await watch();
  expect(ready).toHaveBeenCalledTimes(3);
  const delivery = report.mock.calls[0]![2];
  tools.setHold(session, { reason: "late hold", until: clock.now() + 60000 });
  expect(() => delivery.accepted("stale")).toThrow();
  expect(getWatch(db, session)).toMatchObject({ wakes: 0, events: [{ id: "status" }] });
});
test("the watch timer skips slow and missed checks, realigns after jumps and clears on shutdown", async () => {
  const { watch, gh, clock, responses, db, session, close } = await linked();
  const store = new SessionStore(db);
  const before = clock.pending;
  gh.answer(none, { ...responses, Watch: state() });
  await watch();
  const offset = getWatch(db, session)!.offset;
  const due = (offset || 60) * 1000;
  const reads = () => gh.api().filter((c) => c.input.includes("query Watch(")).length;
  const title = () => store.pullRequest(session)?.pullRequest.title;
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
test("a long pause arms at most one minute ahead and notices a jump past the deadline", async () => {
  const { clock, watch, gh, responses, db, session } = await linked();
  gh.answer(none, { ...responses, Watch: { code: 4 } });
  expect((await watch()).watch?.reason).toBe("signed-out");
  gh.answer(none, { ...responses, Watch: state() });
  clock.jump(600000);
  clock.advance(60000);
  await vi.waitFor(() => expect(getWatch(db, session)?.pause).toBeUndefined(), { timeout: 10000 });
});
test("a full machine queue retains events until another session frees a place", async () => {
  const h = await linked(1);
  const { watch, session, gh, responses, db, handlers, call, start } = h;
  await working(h);
  const other = await start();
  await handlers["sessions.send"]({ session: other, text: "working" }, call);
  await handlers["sessions.send"]({ session: other, text: "queued", delivery: "queue" }, call);
  const report = vi.spyOn(Sessions.prototype, "reportWatch");
  gh.answer(none, { ...responses, Watch: state([failedStatus]) });
  await watch();
  await expect(report.mock.results[0]!.value).rejects.toMatchObject({ code: "queue_full" });
  expect(getWatch(db, session)?.events).toHaveLength(1);
  const entry = (await handlers["sessions.queue"]({ session: other }, call)).entries[0]!;
  await handlers["sessions.unqueue"]({ session: other, entry: entry.id }, call);
  await watch();
  expect(getWatch(db, session)?.last?.entry).toBeDefined();
});

test("a queued wake survives a restart, waits for success and drains once in the new mode", async () => {
  const h = await linked();
  await working(h);
  const { handlers, session, db, gh, responses, clock, watch, call, close } = h;
  await handlers["sessions.markUnread"]({ session }, call);
  await handlers["sessions.snooze"]({ session, until: clock.now() + 90000 }, call);
  const store = new SessionStore(db);
  expect(store.session(session)?.snoozedUntil).not.toBeNull();
  gh.answer(none, { ...responses, Watch: state([failedStatus]) });
  await watch();
  expect(store.session(session)).toMatchObject({ unread: { by: "user" }, snoozedUntil: null });
  const entry = getWatch(db, session)!.last!.entry!;
  expect(store.queue(session)).toMatchObject([{ id: entry, watch: "42" }]);
  expect(store.queue(session)[0]).not.toHaveProperty("origin");
  await close();
  const { handlers: after, agent } = restart(h);
  expect((await after["sessions.queue"]({ session }, call)).entries).toMatchObject([{ id: entry }]);
  expect(agent.opened).toHaveLength(0);
  expect(getWatch(db, session)?.last?.entry).toBe(entry);
  await after["sessions.setMode"]({ session, mode: "accept-edits" }, call);
  await after["sessions.send"]({ session, text: "resume" }, call);
  await vi.waitFor(() => expect(agent.opened[0]?.turns).toEqual(["resume"]));
  agent.report({ type: "turn-ended", outcome: "done" });
  await vi.waitFor(() => expect(agent.opened[0]?.turns).toHaveLength(2));
  expect(agent.opened[0]!.options.mode).toBe("accept-edits");
  expect(store.queue(session)).toHaveLength(0);
  expect(getWatch(db, session)?.last?.turn).toBeDefined();
  const users = (await after["timeline.fetch"]({ session }, call)).items.filter(
    (i) => i.kind === "user" && i.automatic === "watch",
  );
  expect(users).toHaveLength(1);
  expect(users[0]).not.toHaveProperty("from");
});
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

test("a read overtaken after the forge returns cannot replace the next baseline", async () => {
  const { gh, responses, watch, session, db } = await linked();

  let resultReady = false;
  let release!: () => void;
  const resume = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.spyOn(GitHub.prototype, "watchState").mockImplementationOnce(async function (
    this: GitHubReads,
    ...args
  ) {
    const data = await GitHubReads.prototype.watchState.apply(this, args);
    resultReady = true;
    await resume;
    return data;
  });
  gh.answer(none, { ...responses, Watch: state([failedStatus]) });
  const stale = watch();
  await vi.waitFor(() => expect(resultReady).toBe(true), { timeout: 10000 });
  gh.answer(none, { ...responses, Watch: state() });
  await watch();
  release();
  await stale;
  expect(getWatch(db, session)).toMatchObject({ failed: [], events: [], wakes: 0 });
});

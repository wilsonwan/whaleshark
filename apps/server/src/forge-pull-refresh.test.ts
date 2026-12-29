import { expect, test, vi } from "vite-plus/test";
import { Directory } from "./directory.ts";
import { date } from "./forge-read-test-support.ts";
import { answers, changed, head, path } from "./forge-pull-write-test-support.ts";
import { login, repository } from "./forge-write-test-support.ts";
import type { Call } from "./methods.ts";
import { none, open, prepare, pull } from "./pull-request-test-support.ts";
import { memoryDatabase, setupHandlers } from "./test-connection.ts";
import { dataDir, folder, home, useSessionServers } from "./test-session-server.ts";
import { testAdapter } from "./test-sessions.ts";

useSessionServers();
vi.setConfig({ testTimeout: 60000 });

async function setup() {
  const { gh, env, answers: base } = prepare();
  const db = memoryDatabase();
  const directory = new Directory();
  const logs: string[] = [];
  const handlers = setupHandlers({
    db,
    directory,
    dataDir,
    home,
    sessionClock: gh.clock,
    adapters: [testAdapter().adapter],
    environment: async () => env,
    log: (line) => logs.push(line),
  });
  const call = {} as Call;
  const project = (await handlers["projects.add"]({ path: folder }, call)).project.id;
  const start = async () =>
    (await handlers["sessions.start"]({ agent: "test", project }, call)).session.id;
  const params = { target: { project }, repository, login, number: 42 };
  const script = { ...base, ...answers, [open()]: { json: [pull] } };
  gh.answer(none, script);
  return { gh, db, directory, logs, handlers, call, start, params, script };
}

test("close and reopen bypass the interval, coalesce behind a draft refresh and keep links on failure", async () => {
  const { gh, db, handlers, call, start, params, script, logs } = await setup();
  const session = await start();
  const refresh = () => handlers["pullRequests.refresh"]({ session }, call);
  const waitFor = (count: number) =>
    vi.waitFor(
      () =>
        expect(
          logs.filter(
            (line) => line.startsWith("pullRequests.refresh") && line.includes("(change)"),
          ),
        ).toHaveLength(count),
      { timeout: 10000 },
    );
  const reads = () => gh.items();
  const state = async () =>
    (await handlers["pullRequests.get"]({ session }, call)).pullRequest?.state;
  const close = () => handlers["forge.setPullRequestState"]({ ...params, state: "closed" }, call);
  const reopen = () => handlers["forge.setPullRequestState"]({ ...params, state: "open" }, call);
  const closed = changed("updatePullRequest", { state: "CLOSED" });
  const opened = changed("updatePullRequest", { state: "OPEN" });
  try {
    await refresh();
    gh.clock.advance(14999);
    await refresh();
    expect(reads()).toHaveLength(1);
    gh.answer(none, {
      ...script,
      UpdatePullRequest: [closed, opened, closed, opened, closed],
      [path]: [
        { json: { ...pull, state: "closed" } },
        { json: pull },
        { json: { ...pull, draft: true }, wait: "file" },
        { json: pull },
        { status: 502 },
      ],
    });
    await close();
    await waitFor(1);
    expect(await state()).toBe("closed");
    await reopen();
    await waitFor(2);
    expect(await state()).toBe("open");
    const draft = await handlers["forge.setDraft"]({ ...params, draft: true }, call);
    expect(draft.pullRequest.state).toBe("draft");
    await vi.waitFor(() => expect(reads()).toHaveLength(4), { timeout: 10000 });
    await close();
    await reopen();
    expect(reads()).toHaveLength(4);
    gh.release();
    await waitFor(4);
    expect(reads()).toHaveLength(5);
    expect(await state()).toBe("open");
    const success = await close();
    expect(success.pullRequest.state).toBe("closed");
    await waitFor(5);
    expect(logs.some((line) => line.includes("(change) ended with forge_failed"))).toBe(true);
    expect(await state()).toBe("open");
  } finally {
    gh.release();
    db.close();
  }
});

test("turning automatic merging on or off reads every linked session again inside the interval", async () => {
  const { gh, db, directory, handlers, call, start, params, script, logs } = await setup();
  const sessions = [await start(), await start()];
  const changes: string[] = [];
  const reads = () => gh.items().length;
  const finished = () => logs.filter((line) => line.includes("(change) ended")).length;
  const landing = () =>
    sessions.map((id) => directory.get("session", id)?.data.pullRequest?.landing);
  const auto = (graph: object) => ({ [path]: { json: { ...pull, graph } } });
  const on = auto({ autoMergeRequest: { enabledAt: date } });
  const enable = () =>
    handlers["forge.setAutoMerge"]({ ...params, ...head, enabled: true, method: "squash" }, call);
  const disable = () => handlers["forge.setAutoMerge"]({ ...params, enabled: false }, call);
  try {
    for (const session of sessions) await handlers["pullRequests.refresh"]({ session }, call);
    directory.subscribe(undefined, ({ entities }) =>
      changes.push(...entities.filter(({ kind }) => kind === "session").map(({ id }) => id)),
    );
    expect(landing()).toEqual([undefined, undefined]);
    const before = reads();

    gh.answer(none, { ...script, ...on });
    expect(await enable()).toEqual({ autoMerge: { enabled: true, method: "squash" } });
    await vi.waitFor(() => expect(finished()).toBe(2), { timeout: 10000 });
    expect(landing()).toEqual([true, true]);
    expect(changes.splice(0).toSorted()).toEqual(sessions.toSorted());
    expect(reads()).toBe(before + 2);

    await enable();
    await vi.waitFor(() => expect(finished()).toBe(4), { timeout: 10000 });
    expect(changes).toEqual([]);

    gh.answer(none, { ...script, [path]: { status: 502 } });
    expect(await disable()).toEqual({ autoMerge: { enabled: false, method: null } });
    await vi.waitFor(() => expect(finished()).toBe(6), { timeout: 10000 });
    expect(landing()).toEqual([true, true]);
    expect(changes).toEqual([]);

    gh.answer(none, script);
    await disable();
    await vi.waitFor(() => expect(finished()).toBe(8), { timeout: 10000 });
    for (const session of sessions)
      expect(directory.get("session", session)?.data.pullRequest).not.toHaveProperty("landing");
    expect(changes.splice(0).toSorted()).toEqual(sessions.toSorted());

    const settled = reads();
    gh.answer(none, {
      ...script,
      ...on,
      EnablePullRequestAutoMerge: {
        status: 200,
        code: 1,
        json: { errors: [{ type: "UNPROCESSABLE", message: "Not allowed" }] },
      },
    });
    await expect(enable()).rejects.toMatchObject({ code: expect.any(String) });
    for (const session of sessions) await handlers["pullRequests.refresh"]({ session }, call);
    expect(reads()).toBe(settled);
    expect(logs.filter((line) => line.includes("(change)"))).toHaveLength(8);
    expect(changes).toEqual([]);
  } finally {
    db.close();
  }
});

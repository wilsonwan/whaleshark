import { expect, test, vi } from "vite-plus/test";
import { answers, changed, path } from "./forge-pull-write-test-support.ts";
import { login, repository } from "./forge-write-test-support.ts";
import type { Call } from "./methods.ts";
import { none, open, prepare, pull, sha } from "./pull-request-test-support.ts";
import { PullRequests } from "./pull-requests.ts";
import { memoryDatabase, setupHandlers } from "./test-connection.ts";
import { dataDir, folder, home, useSessionServers } from "./test-session-server.ts";
import { testAdapter } from "./test-sessions.ts";

useSessionServers();
vi.setConfig({ testTimeout: 60000 });

async function setup() {
  const { gh, env, answers: base } = prepare();
  const db = memoryDatabase();
  const logs: string[] = [];
  const handlers = setupHandlers({
    db,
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
  return { gh, db, logs, handlers, call, start, params, script };
}

test("force a refresh for every matching link in batches of four even if the first fails", async () => {
  const { gh, db, handlers, call, start, params, script } = await setup();
  const refresh = vi.spyOn(PullRequests.prototype, "refresh");
  try {
    const insert = db.prepare(`INSERT INTO session_pull_requests
    (session_id,forge,host,owner,name,number,title,state,head,base,head_commit,checks,linked_by,linked_at,checked_at)
    VALUES (?,?,?,?,?,?,'Title','open','topic','main',?,'{}','branch',?,0)`);
    const ids: string[] = [];
    for (let i = 0; i < 16; i++) {
      const session = await start();
      insert.run(
        session,
        i === 11 ? "other" : "github",
        i === 12 ? "other" : "github.com",
        i === 13 ? "other" : "ACME",
        i === 14 ? "other" : "WIDGET",
        i === 15 ? 7 : 42,
        sha,
        20 - i,
      );
      if (i < 11) ids.push(session);
    }
    const release: Array<() => void> = [];
    refresh.mockImplementation(
      () => new Promise((_resolve, reject) => release.push(() => reject(Error("failed")))),
    );
    gh.answer(none, {
      ...script,
      UpdatePullRequest: changed("updatePullRequest", { state: "CLOSED" }),
    });
    const closed = await handlers["forge.setPullRequestState"](
      { ...params, state: "closed" },
      call,
    );
    expect(closed.pullRequest.sessions).toEqual(ids.slice(0, 10));
    for (const count of [4, 8, 11]) {
      await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(count), { timeout: 10000 });
      for (const finish of release.splice(0)) finish();
    }
    expect(refresh.mock.calls).toEqual(ids.map((session) => [{ session, force: true }]));
  } finally {
    refresh.mockRestore();
    db.close();
  }
});

test("close and reopen bypass the interval, coalesce behind a draft refresh and keep links on failure", async () => {
  const { gh, db, handlers, call, start, params, script, logs } = await setup();
  const session = await start();
  const refresh = () => handlers["pullRequests.refresh"]({ session }, call);
  const waitFor = (count: number) =>
    vi.waitFor(
      () =>
        expect(
          logs.filter(
            (line) => line.startsWith("pullRequests.refresh") && line.includes("(force)"),
          ),
        ).toHaveLength(count),
      { timeout: 10000 },
    );
  const reads = () => gh.api().filter((c) => c.args[1] === path);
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
    expect(reads()).toHaveLength(0);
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
    await vi.waitFor(() => expect(reads()).toHaveLength(3), { timeout: 10000 });
    await close();
    await reopen();
    expect(reads()).toHaveLength(3);
    gh.release();
    await waitFor(4);
    expect(reads()).toHaveLength(4);
    expect(await state()).toBe("open");
    const success = await close();
    expect(success.pullRequest.state).toBe("closed");
    await waitFor(5);
    expect(logs.some((line) => line.includes("(force) ended with forge_failed"))).toBe(true);
    expect(await state()).toBe("open");
  } finally {
    gh.release();
    db.close();
  }
});

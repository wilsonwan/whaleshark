import { join } from "node:path";
import { readdirSync, readFileSync } from "node:fs";
import { expect, test, vi } from "vite-plus/test";
import {
  account,
  answer,
  choices,
  comment,
  connection,
  date,
  detail,
  issue,
  note,
  pull,
  repo,
  search,
  threads,
} from "./forge-read-test-support.ts";
import { openDatabase } from "./database.ts";
import { token } from "./forge-test-support.ts";
import { input, none, open, prepare, pull as existing, sha } from "./pull-request-test-support.ts";
import {
  addProject,
  connect,
  dataDir,
  refusal,
  start,
  startSession,
  stop,
  useSessionServers,
} from "./test-session-server.ts";

useSessionServers();
vi.setConfig({ testTimeout: 60000 });

test("a worktree and a project share all seven browser reads and get today's links on cache hits", async () => {
  const { gh, env, run } = prepare();
  gh.answer(none, {
    user: account,
    Search: [search([issue], "remote-page"), search([pull])],
    Issue: detail(issue),
    Pull: repo({
      issueOrPullRequest: { ...pull, isCrossRepository: false },
      defaultBranchRef: { name: "main" },
      recent: connection([
        {
          ...pull,
          number: 43,
          title: "Follow up",
          headRefName: "next",
          baseRefName: pull.headRefName,
          isCrossRepository: false,
        },
      ]),
    }),
    Threads: threads(),
    Comments: detail(issue),
    Comment: answer({ node: comment }),
    Bodies: answer({ nodes: [comment] }),
    Choices: choices,
  });
  const server = await start("sessions", env);
  const peer = await connect();
  const { client } = peer;
  const project = await addProject(peer);
  const target = { project };
  const { session } = await client.call("sessions.start", {
    project,
    agent: "fake",
    worktree: { base: { kind: "current" }, hint: "Review" },
  });
  const sessionTarget = { session: session.id };
  for (const query of ["two\nlines", "nil\0"]) {
    expect(await refusal(client.call("forge.issues", { target, filter: { query } }))).toMatchObject(
      { code: "invalid_params" },
    );
  }
  expect(gh.calls()).toEqual([]);
  const ids = [session.id];
  for (let i = 0; i < 11; i++)
    ids.push((await client.call("sessions.start", { project, agent: "fake" })).session.id);
  const first = await client.call("forge.issues", { target, filter: { query: "-test" } });
  expect(first.repository).toEqual({ forge: "github", owner: "acme", name: "widget" });
  expect(first.items[0]!.title).toBe("Fix\u202e***");
  expect(first.next).toBeTruthy();
  expect(first.next).not.toBe("remote-page");
  const opened = await client.call("forge.issue", { target, number: 42 });
  expect(opened.issue.commentPage.next).toBeTruthy();
  expect(
    (
      await client.call("forge.comments", {
        target,
        number: 42,
        cursor: opened.issue.commentPage.next!,
      })
    ).items,
  ).toEqual(opened.issue.commentPage.items);
  expect((await client.call("forge.comment", { target, id: note.id })).comment.body).toBe(
    comment.body,
  );
  expect((await client.call("forge.choices", { target })).labels.items[0]!.name).toBe("bug");
  expect((await client.call("forge.pullRequests", { target })).items[0]!.sessions).toEqual([]);
  expect(
    (await client.call("forge.pullRequest", { target, number: 42 })).pullRequest.sessions,
  ).toEqual([]);
  const db = openDatabase(join(dataDir, "server.db"));
  try {
    const insert = db.prepare(`INSERT INTO session_pull_requests
      (session_id,forge,host,owner,name,number,url,title,state,head,base,head_commit,checks,linked_by,linked_at,checked_at)
      VALUES (?,'github','github.com','ACME',?,42,NULL,'Title','open','topic','main',?,'{}','branch',?,0)`);
    for (const [i, id] of ids.entries())
      insert.run(id, i === 11 ? "other" : "WIDGET", sha, i === 0 ? 2 : 1);
  } finally {
    db.close();
  }
  const calls = gh.calls().length;
  const expected = [session.id, ...ids.slice(1, 11).sort().slice(0, 9)];
  const list = await client.call("forge.pullRequests", { target: sessionTarget });
  const full = await client.call("forge.pullRequest", { target: sessionTarget, number: 42 });
  expect(list.items[0]!.sessions).toEqual(expected);
  expect(full.pullRequest.sessions).toEqual(expected);
  expect(full.pullRequest.chain).toEqual([
    { number: 42, title: full.pullRequest.title, state: "open" },
    { number: 43, title: "Follow up", state: "open" },
  ]);
  expect(gh.api().some(({ input }) => input.includes("query Chain("))).toBe(false);
  expect(gh.calls()).toHaveLength(calls);
  run("switch", "--detach");
  expect(await client.call("forge.issues", { target, filter: { query: "-test" } })).toEqual(first);
  expect(gh.calls()).toHaveLength(calls);
  await stop(server);
  expect(
    JSON.stringify([
      first,
      opened,
      full,
      list,
      server.stdout(),
      server.stderr(),
      gh.calls(),
    ]).includes(token),
  ).toBe(false);
  for (const file of readdirSync(dataDir, { recursive: true, withFileTypes: true })) {
    expect(file.name.includes(token)).toBe(false);
    if (file.isFile())
      expect(readFileSync(join(file.parentPath, file.name)).includes(token)).toBe(false);
  }
});

test("a held list is read again for the account another client refreshed to", async () => {
  const { gh, env } = prepare();
  gh.answer(
    {},
    {
      user: [account, { json: { login: "brook" } }],
      Search: [{ ...search([issue]), wait: "file" }, search([])],
    },
  );
  await start("sessions", env);
  const peer = await connect();
  const second = await connect();
  const target = { project: await addProject(peer) };
  const pending = peer.client.call("forge.issues", { target });
  await gh.waitFor(2);
  const result = await second.client.call("forge.account", { forge: "github", refresh: true });
  expect(result).toEqual({ state: "signed-in", login: "brook" });
  gh.release();
  expect((await pending).items).toEqual([]);
  expect(gh.api()).toHaveLength(4);
});

test("an item lists the sessions started from it, a pull request from this repository those on its branch, and unread is shared by every client", async () => {
  const { gh, env } = prepare();
  const own = { ...pull, isCrossRepository: false };
  const fork = { ...pull, isCrossRepository: true };
  gh.answer(none, {
    user: account,
    Search: [search([issue]), search([own]), search([fork])],
    Issue: detail(issue),
    Pull: detail(own),
    Threads: threads(),
    Comments: detail(issue),
    Bodies: answer({ nodes: [comment] }),
  });
  await start("sessions", env);
  const peer = await connect();
  const { client } = peer;
  const project = await addProject(peer);
  const target = { project };
  const started = async (from?: { kind: "issue" | "pullRequest"; number: number }) =>
    (await client.call("sessions.start", { project, agent: "fake", ...(from && { from }) })).session
      .id;
  const fromIssue = await started({ kind: "issue", number: 42 });
  const fromPull = await started({ kind: "pullRequest", number: 42 });
  await started({ kind: "issue", number: 7 });
  await started();
  const { session } = await client.call("sessions.start", {
    project,
    agent: "fake",
    worktree: { base: { kind: "current" }, hint: "Work" },
  });
  const db = openDatabase(join(dataDir, "server.db"));
  try {
    db.prepare("UPDATE worktrees SET branch = 'topic' WHERE session_id = ?").run(session.id);
  } finally {
    db.close();
  }
  const issues = await client.call("forge.issues", { target });
  expect(issues.items[0]!.startedSessions).toEqual([fromIssue]);
  expect((await client.call("forge.issue", { target, number: 42 })).issue.startedSessions).toEqual([
    fromIssue,
  ]);
  const pulls = await client.call("forge.pullRequests", { target });
  expect(pulls.items[0]!.fromFork).toBe(false);
  expect(pulls.items[0]!.sessions).toEqual([fromPull, session.id]);
  expect(
    (await client.call("forge.pullRequest", { target, number: 42 })).pullRequest.sessions,
  ).toEqual([fromPull, session.id]);
  const forked = await client.call("forge.pullRequests", { target, refresh: true });
  expect(forked.items[0]!.fromFork).toBe(true);
  expect(forked.items[0]!.sessions).toEqual([fromPull]);
  const other = await connect();
  const unread = async (reader = client) =>
    (await reader.call("forge.pullRequests", { target })).items[0]!.unread;
  expect(await unread()).toBe(false);
  const changed = Date.parse(date);
  const calls = gh.calls().length;
  await client.call("forge.markSeen", { target, number: 42, updatedAt: changed - 1 });
  expect(await unread()).toBe(true);
  expect(await unread(other.client)).toBe(true);
  expect(
    (await other.client.call("forge.pullRequest", { target, number: 42 })).pullRequest.unread,
  ).toBe(true);
  expect(gh.calls()).toHaveLength(calls);
  await other.client.call("forge.markSeen", { target, number: 42, updatedAt: changed });
  expect(await unread()).toBe(false);
  await client.call("forge.markSeen", { target, number: 42, updatedAt: 0 });
  expect(await unread(other.client)).toBe(false);
  expect(
    (await refusal(client.call("forge.markSeen", { target, number: 0, updatedAt: 1 }))).code,
  ).toBe("invalid_params");
});

test("publishing to an existing pull request refreshes the cached head alongside its session", async () => {
  const { gh, env, answers, run } = prepare();
  const head = run("rev-parse", "HEAD");
  const updated = { ...existing, head: { ...existing.head, sha: head } };
  gh.answer(none, {
    ...answers,
    Search: [search([pull]), search([{ ...pull, headRefOid: head }])],
    [open() + "&base=main"]: { json: [updated] },
  });
  await start("sessions", env);
  const peer = await connect();
  const session = await startSession(peer);
  const list = () => peer.client.call("forge.pullRequests", { target: { session } });
  expect((await list()).items[0]!.headCommit).toBe(sha);
  expect(await peer.client.call("pullRequests.publish", { session, ...input })).toMatchObject({
    created: false,
    pullRequest: { headCommit: head },
  });
  expect((await list()).items[0]).toMatchObject({ headCommit: head, sessions: [session] });
});

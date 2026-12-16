import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { readdirSync, readFileSync } from "node:fs";
import { expect, test, vi } from "vite-plus/test";
import {
  account,
  answer,
  choices,
  comment,
  date,
  detail,
  issue,
  note,
  pull,
  search,
  threads,
} from "./forge-read-test-support.ts";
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
    Pull: detail(pull),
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
  const db = new DatabaseSync(join(dataDir, "server.db"));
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

test.each(["signed-out", "signed-in"])(
  "a held list follows the account refreshed by another client (%s)",
  async (state) => {
    const { gh, env } = prepare();
    gh.answer(
      {},
      {
        user: [account, state === "signed-out" ? { code: 4 } : { json: { login: "brook" } }],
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
    expect(result.state).toBe(state);
    gh.release();
    if (state === "signed-out") {
      expect(await refusal(pending)).toMatchObject({ code: "forge_signed_out" });
      expect(gh.api()).toHaveLength(3);
    } else {
      expect((await pending).items).toEqual([]);
      expect(gh.api()).toHaveLength(4);
    }
  },
);

test("publishing to an existing pull request refreshes the cached head alongside its session", async () => {
  const { gh, env, answers, run } = prepare();
  const head = run("rev-parse", "HEAD");
  const updated = { ...existing, head: { ...existing.head, sha: head } };
  gh.answer(none, {
    ...answers,
    Search: [search([pull]), search([{ ...pull, headRefOid: head }])],
    [open()]: { json: [updated] },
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

test("every read rejects another host before requesting an account", async () => {
  const { gh, env, run } = prepare();
  run("remote", "set-url", "origin", "git@elsewhere.example:acme/widget.git");
  await start("sessions", env);
  const peer = await connect();
  const target = { project: await addProject(peer) };
  const { client } = peer;
  for (const call of [
    () => client.call("forge.issues", { target }),
    () => client.call("forge.issue", { target, number: 2 }),
    () => client.call("forge.pullRequests", { target }),
    () => client.call("forge.pullRequest", { target, number: 2 }),
    () => client.call("forge.comments", { target, number: 2 }),
    () => client.call("forge.comment", { target, id: "a" }),
    () => client.call("forge.changedFiles", { target, number: 2 }),
    () => client.call("forge.fileDiff", { target, number: 2, path: "file" }),
    () => client.call("forge.startText", { target, number: 2, kind: "issue" }),
    () => client.call("forge.choices", { target }),
    () => client.call("forge.runs", { target }),
    () => client.call("forge.run", { target, run: "1" }),
  ])
    expect(await refusal(call())).toMatchObject({ code: "not_on_forge" });
  expect(gh.calls()).toEqual([]);
});

test("concurrent clients share a read, refresh bypasses the cache and a limit blocks even cache hits", async () => {
  const { gh, env } = prepare();
  gh.answer({}, { user: account, Search: { ...search([issue]), wait: "file" } });
  await start("sessions", env);
  const peer = await connect();
  const second = await connect();
  const target = { project: await addProject(peer) };
  const read = (refresh = false) => peer.client.call("forge.issues", { target, refresh });
  const first = read();
  const other = second.client.call("forge.issues", { target });
  await gh.waitFor(2);
  gh.release();
  expect(await first).toEqual(await other);
  expect(gh.calls()).toHaveLength(3);
  gh.answer({}, { user: account, Search: search([]) });
  expect((await read()).items).toHaveLength(1);
  expect((await read(true)).items).toEqual([]);
  gh.answer({ status: 403, headers: { "X-RateLimit-Remaining": "0" }, code: 1 });
  expect((await refusal(peer.client.call("forge.issue", { target, number: 42 }))).code).toBe(
    "forge_rate_limited",
  );
  const before = gh.calls().length;
  for (const refresh of [false, true])
    expect((await refusal(read(refresh))).code).toBe("forge_rate_limited");
  expect(gh.calls()).toHaveLength(before);
});

test.each([true, false])(
  "the account message is preserved when gh is installed=%s",
  async (installed) => {
    const { gh, env } = prepare(installed);
    gh.answer({ code: 4 });
    await start("sessions", env);
    const peer = await connect();
    const target = { project: await addProject(peer) };
    const result = await peer.client.call("forge.account", { forge: "github" });
    if (result.state === "signed-in") throw Error("unexpected login");
    expect(await refusal(peer.client.call("forge.choices", { target }))).toEqual({
      code: installed ? "forge_signed_out" : "forge_unavailable",
      message: result.message,
    });
  },
);

test("fifty pull requests with full labels and escaped text cross the socket in one reply", async () => {
  const { gh, env } = prepare();
  const points = (n: number) => "🌊".repeat(n);
  const author = { login: points(39) };
  const row = {
    ...pull,
    title: points(300),
    url: "https://a/" + points(1990),
    author,
    headRefName: '"'.repeat(255),
    baseRefName: "\\".repeat(255),
    labels: {
      totalCount: 21,
      nodes: Array(20).fill({ name: points(100), description: points(200), color: "aaaaaa" }),
    },
    assignees: { totalCount: 11, nodes: Array(10).fill(author) },
    milestone: { ...pull.milestone, title: points(255) },
  };
  gh.answer(
    {},
    {
      user: account,
      Search: search(
        Array.from({ length: 50 }, (_, i) => ({ ...row, number: i + 1 })),
        "more",
        1001,
      ),
    },
  );
  await start("sessions", env);
  const peer = await connect();
  const target = { project: await addProject(peer) };
  const page = await peer.client.call("forge.pullRequests", { target, limit: 50 });
  expect(page.items).toHaveLength(50);
  expect(page.items[49]!.labels[19]!.description).toBe(points(200));
  expect(page.next).toBeTruthy();
  expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(4 * 1024 * 1024);
});

test("an item lists the sessions started from it, and a pull request from this repository those on its branch", async () => {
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
  const db = new DatabaseSync(join(dataDir, "server.db"));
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
});

test("a pull request is unread when it changed after it was last seen, the same for every client", async () => {
  const { gh, env } = prepare();
  gh.answer(none, {
    user: account,
    Search: search([pull]),
    Pull: detail(pull),
    Threads: threads(),
    Bodies: answer({ nodes: [comment] }),
  });
  await start("sessions", env);
  const peer = await connect();
  const other = await connect();
  const target = { project: await addProject(peer) };
  const unread = async (client = peer.client) =>
    (await client.call("forge.pullRequests", { target })).items[0]!.unread;
  expect(await unread()).toBe(false);
  const changed = Date.parse(date);
  const calls = gh.calls().length;
  await peer.client.call("forge.markSeen", { target, number: 42, updatedAt: changed - 1 });
  expect(gh.calls()).toHaveLength(calls);
  expect(await unread()).toBe(true);
  expect(await unread(other.client)).toBe(true);
  expect(
    (await other.client.call("forge.pullRequest", { target, number: 42 })).pullRequest.unread,
  ).toBe(true);
  await other.client.call("forge.markSeen", { target, number: 42, updatedAt: changed });
  expect(await unread()).toBe(false);
  await peer.client.call("forge.markSeen", { target, number: 42, updatedAt: 0 });
  expect(await unread(other.client)).toBe(false);
  expect(
    (await refusal(peer.client.call("forge.markSeen", { target, number: 0, updatedAt: 1 }))).code,
  ).toBe("invalid_params");
});

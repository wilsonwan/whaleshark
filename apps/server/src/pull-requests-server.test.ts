import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test, vi } from "vite-plus/test";
import { token } from "./forge-test-support.ts";
import { write } from "./git-test-support.ts";
import { migrations } from "./migrations.ts";
import {
  prepare,
  commit,
  input,
  none,
  open,
  pull,
  pulls,
  sha,
} from "./pull-request-test-support.ts";
import { openStorage } from "./storage.ts";
import {
  connect,
  dataDir,
  folder,
  start,
  startSession,
  stop,
  useSessionServers,
  waitForState,
} from "./test-session-server.ts";

vi.setConfig({ testTimeout: 60_000 });

useSessionServers();

test("publish commits every change, pushes, links once and restores the summary on restart", async () => {
  const { gh, env, run, remote, answers } = prepare();
  const created = { ...pull, draft: true, title: input.title };
  gh.answer(none, { ...answers, [pulls]: { json: created }, [pulls + "/42"]: { json: created } });
  const server = await start("sessions", env);
  const peer = await connect();
  const session = await startSession(peer);
  for (const path of ["a", "b", "c", "new"]) write(folder, path, "second");
  const published = await peer.client.call("pullRequests.publish", {
    session,
    ...input,
    title: " " + input.title + " ",
    commit,
  });
  const head = run("rev-parse", "HEAD");
  expect(published).toMatchObject({
    created: true,
    commit: head,
    pushed: { branch: "topic", remote: "origin" },
    pullRequest: { number: 42, linkedBy: "published", title: input.title },
  });
  expect(remote("rev-parse", "topic")).toBe(head);
  expect(run("log", "-1", "--format=%B")).toBe(commit.message);
  expect(run("diff", "--name-only", "HEAD^", "HEAD").split("\n")).toEqual(["a", "b", "c", "new"]);
  const creates = gh.api().filter((call) => call.input);
  expect(creates).toHaveLength(1);
  expect(JSON.parse(creates[0]!.input)).toEqual({ ...input, head: "topic", base: "main" });
  await server.waitForLog(/pullRequests.refresh .*\(publish\) ended with ok/);
  const summary = {
    number: 42,
    state: "draft",
    checks: "none",
    pending: 0,
    failed: 0,
    watch: null,
  };
  expect(
    peer.events.flatMap((event) =>
      event.name === "directory.changed"
        ? event.data.entities.flatMap((entity) =>
            entity.kind === "session" && entity.data.pullRequest ? [entity.data.pullRequest] : [],
          )
        : [],
    ),
  ).toEqual([summary]);
  const reading = await peer.client.call("pullRequests.get", { session });
  expect(reading).toMatchObject({
    upstream: true,
    pullRequest: { linkedBy: "published", title: input.title },
  });
  await stop(server);
  const logs = server.stderr() + server.stdout();
  for (const secret of [input.title, input.body.trim(), pull.html_url, token, "widget", "topic"])
    expect(logs.includes(secret)).toBe(false);
  for (const file of readdirSync(dataDir, { recursive: true, withFileTypes: true })) {
    expect(file.name.includes(token)).toBe(false);
    if (file.isFile())
      expect(readFileSync(join(file.parentPath, file.name)).includes(token)).toBe(false);
  }
  const count = gh.calls().length;
  await start("sessions", env);
  const { client } = await connect();
  expect(
    (await client.call("sessions.get", { sessions: [session] })).sessions[0]?.data.pullRequest,
  ).toEqual(summary);
  expect(await client.call("pullRequests.get", { session })).toEqual(reading);
  expect(gh.calls()).toHaveLength(count);
});

test.each(["turn", "push"])(
  "the session's %s discovers a pull request with 250 checks without a client refresh",
  async (reason) => {
    const { gh, env, run, answers } = prepare();
    if (reason === "turn") run("push", "-u", "origin", "topic");
    const server = await start("sessions", env);
    const peer = await connect();
    const session = await startSession(peer);
    if (reason === "push")
      expect((await peer.client.call("pullRequests.refresh", { session })).pullRequest).toBeNull();
    const page = (n: number) => ({
      json: {
        total_count: 250,
        check_runs: Array(n).fill({ name: "Hidden check", status: "in_progress" }),
      },
    });
    const runs = "repos/acme/widget/commits/" + sha + "/check-runs?per_page=100&page=";
    gh.answer(none, {
      ...answers,
      [open()]: { json: [pull] },
      [runs + 1]: page(100),
      [runs + 2]: page(100),
      [runs + 3]: page(50),
    });
    if (reason === "turn") {
      await peer.client.call("sessions.send", { session, text: "silent" });
      await waitForState(peer, session, "done");
    } else {
      await peer.client.call("git.push", { target: { session } });
    }
    await server.waitForLog(new RegExp("pullRequests.refresh .*" + reason + ".* ended with ok"));
    await vi.waitFor(
      () => {
        const changes = peer.events.flatMap((event) =>
          event.name === "directory.changed" ? event.data.entities : [],
        );
        expect(changes.at(-1)).toMatchObject({
          id: session,
          data: { pullRequest: { number: 42, checks: "pending", pending: 250 } },
        });
      },
      { timeout: 10000 },
    );
    const { pullRequest } = await peer.client.call("pullRequests.get", { session });
    expect(pullRequest?.checks.items).toHaveLength(100);
    expect(pullRequest?.checks.truncated).toBe(true);
    expect(server.stderr()).not.toContain("Hidden check");
  },
);

test("a turn without an upstream never runs gh, and a missing gh only logs the failure", async () => {
  const { env, run, gh } = prepare(false);
  const server = await start("sessions", env);
  const peer = await connect();
  const session = await startSession(peer);
  const send = () => peer.client.call("sessions.send", { session, text: "silent" });
  await send();
  await server.waitForLog(/pullRequests.refresh .*\(turn\) ended with ok/);
  run("push", "-u", "origin", "topic");
  await send();
  await server.waitForLog(/pullRequests.refresh .*\(turn\) ended with forge_unavailable/);
  expect(
    (await peer.client.call("sessions.get", { sessions: [session] })).sessions[0]?.data,
  ).toMatchObject({ state: "done", pullRequest: null });
  expect(gh.calls()).toEqual([]);
});

test("migration 28 backs up existing links and starts them with no watch", async () => {
  const { env } = prepare();
  mkdirSync(dataDir, { mode: 0o700 });
  const old = await openStorage({
    dataDir,
    uid: process.getuid!(),
    stopRequested: () => false,
    migrations: migrations.slice(0, 27),
  });
  old.db.prepare("INSERT INTO projects(id,name,path) VALUES('p','project',?)").run(folder);
  old.db.exec(`
 INSERT INTO sessions (id,project_id,agent,title,state,created,last_activity,seq) VALUES ('s','p','fake','','idle',1,1,0);
 INSERT INTO session_pull_requests(session_id,forge,host,owner,name,number,title,state,head,base,head_commit,checks,linked_by,linked_at,checked_at)
 VALUES ('s','github','github.com','acme','widget',42,'Title','open','topic','main','${sha}','{"summary":"none","counts":{"failed":0,"pending":0,"passed":0,"skipped":0},"items":[],"truncated":false}','branch',1,1);
 `);
  old.db.close();
  await start("sessions", env);
  const { client } = await connect();
  expect(await client.call("pullRequests.get", { session: "s" })).toMatchObject({
    watch: null,
    pullRequest: { number: 42 },
    linkedRepository: { owner: "acme" },
  });
  const files = readdirSync(old.backupsFolder);
  expect(files).toEqual([expect.stringContaining("server-v27-")]);
  const backup = new DatabaseSync(join(old.backupsFolder, files[0]!), { readOnly: true });
  try {
    expect(backup.prepare("SELECT number FROM session_pull_requests").get()?.number).toBe(42);
    expect(() => backup.prepare("SELECT * FROM pull_request_watches")).toThrow();
  } finally {
    backup.close();
  }
});
const linkVersion = migrations.find((m) => m.name === "link sessions to pull requests")!.number;

test(`migration ${linkVersion} backs up version ${linkVersion - 1}, keeps both word lists and leaves sessions unlinked`, async () => {
  const { env } = prepare();
  mkdirSync(dataDir, { mode: 0o700 });
  const old = await openStorage({
    dataDir,
    uid: process.getuid!(),
    stopRequested: () => false,
    migrations: migrations.slice(0, linkVersion - 1),
  });
  old.db.prepare("INSERT INTO projects (id,name,path) VALUES ('p','project',?)").run(folder);
  old.db.exec(`
    INSERT INTO word_list_terms (id,project_id,term,term_key,heard_as,updated) VALUES
      ('one',NULL,'Whaleshark','whaleshark','["well shark"]',1),
      ('two','p','Whaleshark','whaleshark','["whale shark"]',2)
  `);
  for (const id of ["s", "t"])
    old.db
      .prepare(
        "INSERT INTO sessions (id,project_id,agent,title,state,created,last_activity,seq) VALUES (?,'p','fake','','idle',1,1,0)",
      )
      .run(id);
  old.db.close();
  const server = await start("sessions", env);
  expect(server.stderr()).toContain(
    `Running migration ${linkVersion}: link sessions to pull requests`,
  );
  const { client } = await connect();
  expect((await client.call("dictation.wordList", { project: null })).terms).toEqual([
    { id: "one", term: "Whaleshark", heardAs: ["well shark"], updated: 1 },
  ]);
  expect((await client.call("dictation.wordList", { project: "p" })).terms).toEqual([
    { id: "two", term: "Whaleshark", heardAs: ["whale shark"], updated: 2 },
  ]);
  for (const session of ["s", "t"])
    expect((await client.call("pullRequests.get", { session })).pullRequest).toBeNull();
  const files = readdirSync(old.backupsFolder);
  expect(files).toHaveLength(1);
  const backup = new DatabaseSync(join(old.backupsFolder, files[0]!), { readOnly: true });
  expect(backup.prepare("PRAGMA user_version").get()?.user_version).toBe(linkVersion - 1);
  expect(backup.prepare("SELECT count(*) AS n FROM word_list_terms").get()?.n).toBe(2);
  expect(() => backup.prepare("SELECT * FROM session_pull_requests")).toThrow();
  backup.close();
});

test("shutdown aborts a background forge read", async () => {
  const { gh, env } = prepare();
  gh.answer({ wait: "forever" });
  const server = await start("sessions", env);
  const peer = await connect();
  const session = await startSession(peer);
  await peer.client.call("git.push", { target: { session } });
  await gh.waitFor(1);
  await stop(server);
  await vi.waitFor(() => expect(existsSync("/proc/" + gh.api()[0]!.pid)).toBe(false));
});

test("a refresh after shutdown between create and storage finds the pull request", async () => {
  const { gh, env, answers } = prepare();
  const checks = "repos/acme/widget/commits/" + sha + "/check-runs?per_page=100&page=1";
  gh.answer(none, { ...answers, [checks]: { wait: "forever" } });
  const server = await start("sessions", env);
  const peer = await connect();
  const session = await startSession(peer);
  const publishing = peer.client
    .call("pullRequests.publish", { session, ...input })
    .catch(() => null);
  await gh.waitFor(6);
  expect(gh.api().at(-1)?.args[1]).toBe(checks);
  expect(gh.api().filter((c) => c.input)).toHaveLength(1);
  await stop(server);
  expect(await publishing).toBeNull();
  gh.answer(none, { ...answers, [open()]: { json: [pull] } });
  await start("sessions", env);
  const { client } = await connect();
  expect((await client.call("pullRequests.get", { session })).pullRequest).toBeNull();
  expect((await client.call("pullRequests.refresh", { session })).pullRequest).toMatchObject({
    number: 42,
    linkedBy: "branch",
  });
});

test.each(["none", "local", "unsupported", "supported"])(
  "a turn checks upstream eligibility before calling the forge (%s)",
  async (kind) => {
    const { gh, env, run } = prepare();
    run("config", "branch.topic.pushRemote", "origin");
    if (kind === "none") run("config", "branch.topic.remote", "origin");
    else if (kind === "local") run("branch", "--set-upstream-to=main", "topic");
    else {
      run(
        "remote",
        "add",
        "source",
        kind === "supported"
          ? "git@github.com:other/widget.git"
          : "git@elsewhere.example:other/widget.git",
      );
      run("config", "branch.topic.remote", "source");
      run("config", "branch.topic.merge", "refs/heads/topic");
      run("update-ref", "refs/remotes/source/topic", "HEAD");
    }
    const server = await start("sessions", env);
    const peer = await connect();
    const session = await startSession(peer);
    expect((await peer.client.call("pullRequests.get", { session })).upstream).toBe(
      kind !== "none",
    );
    await peer.client.call("sessions.send", { session, text: "silent" });
    await server.waitForLog(/pullRequests.refresh .*\(turn\) ended with /);
    if (kind === "supported") expect(gh.api()[0]?.args[1]).toBe(open());
    else expect(gh.calls()).toEqual([]);
    expect(server.stderr()).toContain(
      "(turn) ended with " + (kind === "unsupported" ? "not_on_forge" : "ok"),
    );
  },
);

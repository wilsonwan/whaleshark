import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vite-plus/test";
import { migrations, latestVersion } from "../migrations.ts";
import { openStorage } from "../storage.ts";
import { sinkVariable } from "../fake-tool-scripts.ts";
import { commitAll, initRepository, testGitEnvironment, write } from "../git-test-support.ts";
import {
  connect,
  dataDir,
  entityData,
  folder,
  home,
  isRunning,
  root,
  start,
  startSession,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForAgentItem,
  waitForOpenRequests,
  waitForState,
  waitUntilGone,
} from "../test-session-server.ts";
import { withTimeout, type ServerProcess } from "../test-support.ts";
import { FakeSink } from "./test-sink.ts";

vi.setConfig({ testTimeout: 60_000 });

let sink: FakeSink;

function serve() {
  return start("sessions", {
    [sinkVariable]: sink.path,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
    WHALESHARK_TERMINAL_HOST: "detached",
  });
}

async function killAgents() {
  for (const pid of new Set(sink.toolsMessages().map((message) => message.pid))) {
    if (isRunning(pid)) process.kill(pid, "SIGKILL");
    await waitUntilGone(pid);
  }
}

function outcome(name: string) {
  const answer = sink.ended(name).at(-1)?.outcome;
  expect(answer).toMatch(/^result: /);
  return JSON.parse(answer!.slice("result: ".length)) as unknown;
}

function launched() {
  const { session, sent } = outcome("session_start") as { session: { id: string }; sent: boolean };
  expect(sent).toBe(true);
  return session.id;
}

describe("on one server", () => {
  useSessionServers("all");

  let server: ServerProcess;
  beforeAll(async () => {
    sink = await FakeSink.open(join(root, "sink.sock"));
    server = await serve();
  });
  beforeEach(() => {
    sink.messages.length = 0;
  });
  afterAll(() => sink.close());

  async function repository(name: string, file: string, content: string) {
    const folder = join(root, name);
    mkdirSync(folder);
    const env = testGitEnvironment(root);
    initRepository(env, folder);
    write(folder, file, content);
    commitAll(env, folder);
    const client = await connect();
    const { id: project } = (await client.client.call("projects.add", { path: folder })).project;
    await client.client.call("projects.setTrust", { project, trust: "trusted" });
    return { client, folder, project };
  }

  test("a delegated agent can start only where the destination folder allows it", async () => {
    const local = await repository("restricted", "tracked", "here");
    const away = await repository("allowed", "tracked", "there");
    await local.client.client.call("projects.setChoices", {
      project: local.project,
      agentOverride: { agent: "commander", enabled: false },
    });
    for (const { client, project } of [local, away]) {
      const caller = await startSession(client, "fake", project, "full-access");
      expect(await turn(client, caller, "tools-launch-commander")).toBe("done");
      if (project === local.project)
        expect(sink.ended("session_start").at(-1)?.outcome).toContain("agent_unavailable");
      else expect((await entityData(client, "session", launched())).project).toBe(project);
    }
  });

  test("the fake requests its own move, checks the notice, then opens in the new folder", async () => {
    const { client, folder, project } = await repository("move", "tracked", "before");
    write(folder, "tracked", "after");
    const session = await startSession(client, "fake", project);
    await client.client.call("sessions.send", { session, text: "tools-launch-move-stop" });
    await waitForAgentItem(client, session);
    await client.client.call("sessions.stop", { session });
    await waitForState(client, session, "stopped");
    expect((await timeline(client, session)).at(-1)).toMatchObject({
      kind: "notice",
      text: expect.stringContaining("did not finish"),
    });
    expect(await turn(client, session, "tools-launch-move")).toBe("done");
    expect(outcome("worktree_list")).toEqual({ worktrees: [], next: null });
    expect(outcome("session_move_to_worktree")).toEqual({ pending: true });
    await vi.waitFor(
      async () =>
        expect((await timeline(client, session)).at(-1)).toMatchObject({
          kind: "notice",
          text: expect.stringContaining("whaleshark/moved"),
        }),
      { timeout: 30000 },
    );
    const { sessionFolder } = await client.client.call("sessions.worktree", { session });
    expect(await turn(client, session, "folder")).toBe("done");
    expect(await timeline(client, session)).toContainEqual(
      expect.objectContaining({ kind: "agent", text: "Working in " + sessionFolder }),
    );
  });

  test("a new worktree honours the project's base, branch hint and default without sharing the launcher's folder", async () => {
    const { client, folder, project } = await repository("worktrees", "file", "original");
    await client.client.call("projects.setWorktreeSettings", {
      project,
      worktreeByDefault: true,
      defaultBase: { kind: "local", branch: "main" },
    });
    const caller = await startSession(client, "fake", project);
    expect(await turn(client, caller, "tools-launch-worktree")).toBe("done");
    const first = launched();
    const details = await client.client.call("sessions.worktree", { session: first });
    expect(details).toMatchObject({
      branch: "whaleshark/check-login",
      base: { given: { kind: "local", branch: "main" } },
    });
    expect(outcome("session_wait")).toMatchObject({
      sessions: [{ id: first, lastMessage: { text: "Working in " + details.sessionFolder } }],
    });
    expect(await turn(client, first, "tools-launch")).toBe("done");
    const second = launched();
    const made = await client.client.call("sessions.worktree", { session: second });
    expect(made.branch).toBe("whaleshark/folder");
    expect(made.sessionFolder).not.toBe(details.sessionFolder);
    expect(await turn(client, second, "tools-launch-folder")).toBe("done");
    expect(outcome("session_wait")).toMatchObject({
      sessions: [{ lastMessage: { text: "Working in " + folder } }],
    });
  });

  test("a given secret stays out of the tool results, log and data folder", async () => {
    const client = await connect();
    const session = await startSession(client);
    const value = randomUUID();
    await client.client.call("sessions.send", { session, text: "tools-launch-secret" });
    const [request] = await waitForOpenRequests(client, session);
    await client.client.call("sessions.answer", {
      session,
      request: request!.request,
      answer: { kind: "secret", value },
    });
    await waitForState(client, session, "done");
    expect(sink.ended("settings_update").map((call) => call.outcome)).toEqual([
      expect.stringMatching(/^tool error: not_allowed:/),
      expect.stringMatching(/^tool error: not_allowed:/),
    ]);
    expect(JSON.stringify(sink.messages).includes(value)).toBe(false);
    const id = launched();
    expect(await entityData(client, "session", id)).toMatchObject({ title: "Check [secret]" });
    expect((await timeline(client, id))[0]).toMatchObject({ text: "folder [secret]" });
    await stop(server);
    expect(server.stderr().includes(value)).toBe(false);
    for (const entry of readdirSync(dataDir, { recursive: true, withFileTypes: true })) {
      expect(entry.name.includes(value)).toBe(false);
      if (entry.isFile())
        expect(readFileSync(join(entry.parentPath, entry.name)).includes(value)).toBe(false);
    }
  });
});

describe("on a server of its own", () => {
  useSessionServers();

  beforeEach(async () => {
    sink = await FakeSink.open(join(root, "sink.sock"));
  });
  afterEach(async () => {
    await sink.close();
  });

  test("a crash after the first stop interrupts only unfinished turns and never resumes the parent", async () => {
    const server = await serve();
    const client = await connect();
    const parent = await startSession(client);
    expect(await turn(client, parent, "tools-slow-subagent")).toBe("done");
    const {
      session: { id: child },
    } = outcome("subagent_start") as { session: { id: string } };
    await waitForAgentItem(client, child);
    await client.client.call("sessions.send", { session: parent, text: "deaf" });
    await waitForAgentItem(client, parent);
    const stopping = client.client
      .call("sessions.stop", { session: parent })
      .catch(() => undefined);
    await waitForState(client, child, "stopped");
    server.child.kill("SIGKILL");
    await withTimeout(server.exited, 10_000, "the server to exit");
    await stopping;
    await killAgents();
    await serve();
    const next = await connect();
    expect((await timeline(next, child)).at(-1)).toMatchObject({
      kind: "turn-end",
      outcome: "stopped",
    });
    const items = await timeline(next, parent);
    expect(items.at(-1)).toMatchObject({ kind: "turn-end", outcome: "interrupted" });
    expect(items.filter((i) => i.kind === "user")).toMatchObject([
      { text: "tools-slow-subagent" },
      { text: "deaf" },
    ]);
    expect(await next.client.call("sessions.queue", { session: parent })).toMatchObject({
      entries: [],
    });
  });

  test("a fake agent starts a session, waits for its answer and leaves the user both sessions after restart", async () => {
    const server = await serve();
    const client = await connect();
    const caller = await startSession(client, "fake", undefined, "ask");
    expect(await turn(client, caller, "tools-launch")).toBe("done");
    const id = launched();
    expect(await entityData(client, "session", id)).toMatchObject({
      startedBy: caller,
      mode: "ask",
      state: "done",
    });
    const items = await timeline(client, id);
    expect(items).toMatchObject([
      { kind: "user", text: "folder", from: { session: caller } },
      { kind: "agent", text: "Working in " + folder },
    ]);
    expect(outcome("session_wait")).toEqual({
      outcome: "changed",
      sessions: [
        { id, state: "done", lastMessage: { seq: items[1]!.seq, text: "Working in " + folder } },
      ],
    });
    await waitForState(client, caller, "done");
    expect(
      (await timeline(client, caller)).filter((item) => item.kind === "user" && item.from),
    ).toMatchObject([
      { from: { session: id }, text: expect.stringContaining("Working in " + folder) },
    ]);
    await stop(server);
    await serve();
    const again = await connect();
    expect(await entityData(again, "session", id)).toMatchObject({ startedBy: caller });
    expect(await entityData(again, "session", caller)).toMatchObject({ startedBy: null });
    expect(await timeline(again, id)).toEqual(items);
  });

  const originVersion = migrations.find(
    ({ name }) => name === "record which session started a session",
  )!.number;
  const previousVersion = originVersion - 1;

  test(`migration ${originVersion} backs up version ${previousVersion} and keeps earlier session data`, async () => {
    mkdirSync(dataDir, { mode: 0o700 });
    const { db } = await openStorage({
      dataDir,
      uid: process.getuid!(),
      stopRequested: () => false,
      migrations: migrations.slice(0, previousVersion),
    });
    db.prepare("INSERT INTO projects (id,name,path) VALUES ('p','API',?)").run(folder);
    db.exec(`INSERT INTO sessions (id,project_id,agent,title,state,created,last_activity,seq,archived_at)
    VALUES ('a','p','fake','','idle',1,1,0,NULL), ('b','p','fake','','done',1,1,0,2);
    INSERT INTO word_list_terms (id,project_id,term,term_key,heard_as,updated)
      VALUES ('x','p','Whaleshark','whaleshark','[]',1);
    INSERT INTO session_pull_requests
      (session_id,forge,host,owner,name,number,title,state,head,base,head_commit,checks,linked_by,linked_at,checked_at)
      VALUES ('a','github','example.invalid','test','api',43,'Docs','closed','docs','main','abc',
        '{"summary":"none","counts":{"failed":0,"passed":0,"pending":0,"skipped":0},"items":[],"truncated":false}','user',1,2)`);
    db.prepare(`INSERT INTO usage (session_id,project_id,agent,turn_seq,at,input,output,cache_read,cache_write)
    VALUES ('b','p','fake',1,?,17,23,0,0)`).run(Date.now());
    const usage = db.prepare("SELECT * FROM usage").all();
    const links = db.prepare("SELECT * FROM session_pull_requests").all();
    const terms = db.prepare("SELECT * FROM word_list_terms").all();
    db.close();
    await serve();
    const backups = readdirSync(join(dataDir, "backups"));
    expect(backups).toEqual([expect.stringContaining(`server-v${previousVersion}-`)]);
    const old = new DatabaseSync(join(dataDir, "backups", backups[0]!), { readOnly: true });
    const current = new DatabaseSync(join(dataDir, "server.db"), { readOnly: true });
    try {
      expect(old.prepare("PRAGMA user_version").get()?.user_version).toBe(previousVersion);
      expect(current.prepare("PRAGMA user_version").get()?.user_version).toBe(
        latestVersion(migrations),
      );
      expect(() => old.prepare("SELECT started_by FROM sessions")).toThrow();
      for (const copy of [old, current]) {
        expect(copy.prepare("SELECT count(*) AS n FROM sessions").get()?.n).toBe(2);
        expect(copy.prepare("SELECT * FROM usage").all()).toMatchObject(usage);
        expect(copy.prepare("SELECT * FROM session_pull_requests").all()).toMatchObject(links);
        expect(copy.prepare("SELECT * FROM word_list_terms").all()).toEqual(terms);
      }
    } finally {
      old.close();
      current.close();
    }
    const client = await connect();
    const { sessions } = await client.client.call("sessions.get", { sessions: ["a", "b"] });
    expect(sessions.map((row) => row.data.startedBy)).toEqual([null, null]);
    expect(sessions[0]?.data.pullRequest).toMatchObject({ number: 43, state: "closed" });
  });

  test("migration 22 backs up version 21 and keeps existing sessions top-level", async () => {
    mkdirSync(dataDir, { mode: 0o700 });
    const { db } = await openStorage({
      dataDir,
      uid: process.getuid!(),
      stopRequested: () => false,
      migrations: migrations.slice(0, 21),
    });
    db.prepare("INSERT INTO projects (id,name,path) VALUES ('p','API',?)").run(folder);
    db.exec(`INSERT INTO sessions (id,project_id,agent,title,state,created,last_activity,seq,started_by,archived_at)
    VALUES ('a','p','fake','','idle',1,1,0,NULL,NULL),('b','p','fake','','done',1,1,0,'a',2)`);
    db.close();
    await serve();
    const backups = readdirSync(join(dataDir, "backups"));
    expect(backups).toEqual([expect.stringContaining("server-v21-")]);
    const old = new DatabaseSync(join(dataDir, "backups", backups[0]!), { readOnly: true });
    try {
      expect(old.prepare("PRAGMA user_version").get()?.user_version).toBe(21);
      expect(() => old.prepare("SELECT parent_id FROM sessions")).toThrow();
    } finally {
      old.close();
    }
    const client = await connect();
    const { sessions } = await client.client.call("sessions.get", { sessions: ["a", "b"] });
    expect(sessions.map(({ data }) => [data.startedBy, data.parent])).toEqual([
      [null, null],
      ["a", null],
    ]);
  });

  test("recovery cancels a settings decision after a crash", async () => {
    const server = await serve();
    const client = await connect();
    const session = await startSession(client);
    await client.client.call("sessions.send", { session, text: "tools-settings" });
    const [request] = await waitForOpenRequests(client, session);
    server.child.kill("SIGKILL");
    await withTimeout(server.exited, 10000, "the server to exit");
    await killAgents();
    await serve();
    const next = await connect();
    expect(await entityData(next, "settings", "machine")).toMatchObject({
      worktreeFolder: null,
      projectsFolder: null,
      branchPrefix: "whaleshark/",
    });
    expect(await timeline(next, session)).toContainEqual(
      expect.objectContaining({
        id: request!.id,
        kind: "request",
        outcome: "cancelled",
      }),
    );
  });
});

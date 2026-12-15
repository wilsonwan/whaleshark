import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { migrations, latestVersion } from "../migrations.ts";
import { openStorage } from "../storage.ts";
import { attachmentLines, answeredText } from "../fake-scripts.ts";
import { sinkVariable } from "../fake-tool-scripts.ts";
import { commitAll, initRepository, testGitEnvironment, write } from "../git-test-support.ts";
import {
  addProject,
  connect,
  dataDir,
  entityData,
  folder,
  home,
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
import { withTimeout } from "../test-support.ts";
import { FakeSink } from "./test-sink.ts";

vi.setConfig({ testTimeout: 60_000 });
useSessionServers();

let sink: FakeSink;
beforeEach(async () => {
  sink = await FakeSink.open(join(root, "sink.sock"));
});
afterEach(async () => {
  await sink.close();
});

function serve() {
  return start("sessions", {
    [sinkVariable]: sink.path,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
    WHALESHARK_TERMINAL_HOST: "detached",
  });
}

function outcome(name: string) {
  const answer = sink.ended(name).at(-1)?.outcome;
  expect(answer).toMatch(/^result: /);
  return JSON.parse(answer!.slice("result: ".length)) as unknown;
}

test("a fake subagent returns its report as the next message without a wait", async () => {
  await serve();
  const client = await connect();
  const caller = await startSession(client);
  await client.client.call("sessions.send", { session: caller, text: "tools-subagent" });
  await waitForAgentItem(client, caller);
  const {
    session: { id },
  } = outcome("subagent_start") as { session: { id: string } };
  expect(await entityData(client, "session", id)).toMatchObject({
    parent: caller,
    startedBy: caller,
    state: "done",
  });
  expect((await timeline(client, caller)).slice(0, 3)).toMatchObject([
    { kind: "user", text: "tools-subagent" },
    { kind: "subagent", status: "done", result: "Working in " + folder },
    { kind: "user", from: { session: id }, text: expect.stringContaining("Working in " + folder) },
  ]);
  expect(sink.ended("session_wait")).toHaveLength(0);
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
  const stopping = client.client.call("sessions.stop", { session: parent }).catch(() => undefined);
  await waitForState(client, child, "stopped");
  server.child.kill("SIGKILL");
  await withTimeout(server.exited, 10_000, "the server to exit");
  await stopping;
  await Promise.all(sink.toolsMessages().map(({ pid }) => waitUntilGone(pid)));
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

test("the launcher waits for its child, reads and answers its questions and sees the turn finish", async () => {
  await serve();
  const client = await connect();
  const caller = await startSession(client);
  expect(await turn(client, caller, "tools-launch-question")).toBe("done");
  const session = launched();
  expect(outcome("session_answer")).toEqual({ outcome: "answered" });
  const answers = [
    { chosen: ["pnpm"], written: null },
    { chosen: ["Lint"], written: null },
  ];
  expect(await timeline(client, session)).toMatchObject([
    { kind: "user", from: { session: caller } },
    { kind: "request", outcome: "answered", answeredBy: { session: caller }, answers },
    { kind: "agent", text: answeredText(answers) },
  ]);
  expect(outcome("session_wait")).toMatchObject({ sessions: [{ id: session, state: "done" }] });
});

test("start and send give the fake stored files with the original bytes, order and sender", async () => {
  await serve();
  const client = await connect();
  const caller = await startSession(client);
  const files = [
    { name: "image.png", kind: "image", bytes: Buffer.from("89504e470d0a1a0a", "hex") },
    { name: "file.txt", kind: "file", bytes: Buffer.from("Notes 🐋") },
  ].map(({ name, kind, bytes }) => {
    const path = join(folder, name);
    writeFileSync(path, bytes);
    return { name, kind, path, size: bytes.length };
  });
  expect(await turn(client, caller, "tools-launch-files")).toBe("done");
  const session = launched();
  const items = await timeline(client, session);
  for (const [i, tool] of ["session_start", "session_send"].entries()) {
    const { attachments } = outcome(tool) as { attachments: { id: string; name: string }[] };
    const ordered = i === 0 ? files : files.toReversed();
    expect(attachments).toEqual(
      ordered.map(({ name, kind, size }) => ({ name, kind, size, id: expect.any(String) })),
    );
    expect(items[2 * i]).toMatchObject({ kind: "user", from: { session: caller }, attachments });
    expect(items[2 * i + 1]).toMatchObject({ kind: "agent", text: attachmentLines(ordered) });
    for (const [index, { id, name }] of attachments.entries()) {
      expect(readFileSync(join(dataDir, "attachments", id, name))).toEqual(
        readFileSync(ordered[index]!.path),
      );
    }
  }
  expect(JSON.stringify(sink.messages)).not.toContain(folder);
});

function launched() {
  const { session, sent } = outcome("session_start") as { session: { id: string }; sent: boolean };
  expect(sent).toBe(true);
  return session.id;
}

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
  expect(await timeline(client, caller)).toHaveLength(1);
  await stop(server);
  await serve();
  const again = await connect();
  expect(await entityData(again, "session", id)).toMatchObject({ startedBy: caller });
  expect(await entityData(again, "session", caller)).toMatchObject({ startedBy: null });
  expect(await timeline(again, id)).toEqual(items);
});

test("a new worktree honours the project's base, branch hint and default without sharing the launcher's folder", async () => {
  const env = testGitEnvironment(root);
  initRepository(env, folder);
  write(folder, "file", "original");
  commitAll(env, folder);
  await serve();
  const client = await connect();
  const project = await addProject(client);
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
    branch: "ws/check-login",
    base: { given: { kind: "local", branch: "main" } },
  });
  expect(outcome("session_wait")).toMatchObject({
    sessions: [{ id: first, lastMessage: { text: "Working in " + details.sessionFolder } }],
  });
  expect(await turn(client, first, "tools-launch")).toBe("done");
  const second = launched();
  const made = await client.client.call("sessions.worktree", { session: second });
  expect(made.branch).toBe("ws/folder");
  expect(made.sessionFolder).not.toBe(details.sessionFolder);
  expect(await turn(client, second, "tools-launch-folder")).toBe("done");
  expect(outcome("session_wait")).toMatchObject({
    sessions: [{ lastMessage: { text: "Working in " + folder } }],
  });
});

test("a subagent can own a separate worktree", async () => {
  const env = testGitEnvironment(root);
  initRepository(env, folder);
  write(folder, "tracked", "initial");
  commitAll(env, folder);
  await serve();
  const client = await connect();
  const session = await startSession(client);
  await client.client.call("sessions.send", { session, text: "tools-own-subagent" });
  await waitForAgentItem(client, session);
  const {
    session: { id },
  } = outcome("subagent_start") as { session: { id: string } };
  const { sessionFolder } = await client.client.call("sessions.worktree", { session: id });
  expect(sessionFolder).not.toBe(folder);
  expect((await timeline(client, id))[1]).toMatchObject({ text: "Working in " + sessionFolder });
});

test("a worktree start outside a repository leaves no session", async () => {
  await serve();
  const client = await connect();
  const caller = await startSession(client);
  expect(await turn(client, caller, "tools-launch-worktree")).toBe("done");
  expect(sink.ended("session_start")[0]?.outcome).toMatch(/^tool error: not_a_repository: /);
  const { entities } = await client.client.call("directory.subscribe", {});
  expect(entities.filter((row) => row.kind === "session").map((row) => row.id)).toEqual([caller]);
});

test("a given secret stays out of the tool results, log and data folder", async () => {
  const server = await serve();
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
      expect(copy.prepare("SELECT * FROM usage").all()).toEqual(usage);
      expect(copy.prepare("SELECT * FROM session_pull_requests").all()).toEqual(links);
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

test("the fake requests its own move, checks the notice, then opens in the new folder", async () => {
  const env = testGitEnvironment(root);
  initRepository(env, folder);
  write(folder, "tracked", "before");
  commitAll(env, folder);
  write(folder, "tracked", "after");
  await serve();
  const client = await connect();
  const session = await startSession(client);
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
        text: expect.stringContaining("ws/moved"),
      }),
    { timeout: 30000 },
  );
  const { sessionFolder } = await client.client.call("sessions.worktree", { session });
  expect(await turn(client, session, "folder")).toBe("done");
  expect(await timeline(client, session)).toContainEqual(
    expect.objectContaining({ kind: "agent", text: "Working in " + sessionFolder }),
  );
});

test("a granted fake discovers both settings tools and only a person can allow its proposal", async () => {
  await serve();
  const client = await connect();
  const session = await startSession(client);
  await client.client.call("sessions.send", { session, text: "tools-settings" });
  const [request] = await waitForOpenRequests(client, session);
  const found = sink.ended("find_tools")[0]!.outcome;
  expect(found).toContain("settings_read");
  expect(found).toContain("settings_update");
  expect(outcome("settings_read")).toEqual({
    entries: [{ name: "branchPrefix", value: "ws/", change: "direct" }],
    next: null,
  });
  expect(sink.ended("settings_update")[0]!.outcome).toMatch(/^tool error: not_allowed:/);
  expect(request!.details).toMatchObject({
    kind: "approval",
    title: "Change this connection's settings?",
  });
  await client.client.call("sessions.answer", {
    session,
    request: request!.id,
    answer: { kind: "approval", choice: "allow" },
  });
  await waitForState(client, session, "done");
  expect(outcome("settings_update")).toEqual({ updated: ["worktreeFolder", "branchPrefix"] });
  const reader = new DatabaseSync(join(dataDir, "server.db"), { readOnly: true });
  try {
    expect(reader.prepare("SELECT name, value FROM settings ORDER BY name").all()).toEqual([
      { name: "branchPrefix", value: '"example/"' },
      { name: "worktreeFolder", value: '"/example"' },
    ]);
  } finally {
    reader.close();
  }
  expect(await entityData(client, "settings", "machine")).toMatchObject({
    agentSettingsAccess: "default",
    worktreeFolder: "/example",
    branchPrefix: "example/",
  });
});

test.each(["shutdown", "crash"])("recovery cancels a settings decision after %s", async (how) => {
  const server = await serve();
  const client = await connect();
  const session = await startSession(client);
  await client.client.call("sessions.send", { session, text: "tools-settings" });
  const [request] = await waitForOpenRequests(client, session);
  if (how === "shutdown") await stop(server);
  else {
    server.child.kill("SIGKILL");
    await withTimeout(server.exited, 10000, "the server to exit");
    await Promise.all(sink.toolsMessages().map(({ pid }) => waitUntilGone(pid)));
  }
  await serve();
  const next = await connect();
  expect(await entityData(next, "settings", "machine")).toMatchObject({
    worktreeFolder: null,
    branchPrefix: "ws/",
  });
  expect(await timeline(next, session)).toContainEqual(
    expect.objectContaining({
      id: request!.id,
      kind: "request",
      outcome: "cancelled",
    }),
  );
});

test("archive revokes the token but reopening keeps the session's hourly count", async () => {
  await serve();
  const client = await connect();
  const session = await startSession(client);
  expect(await turn(client, session, "tools-stale")).toBe("done");
  expect(await turn(client, session, "tools-change-settings")).toBe("done");
  expect(
    sink.ended("settings_update").filter((call) => call.outcome.startsWith("result: ")),
  ).toHaveLength(10);
  await client.client.call("sessions.archive", { session, archived: true });
  await client.client.call("sessions.archive", { session, archived: false });
  expect(await turn(client, session, "tools-stale")).toBe("done");
  expect(await timeline(client, session)).toContainEqual(
    expect.objectContaining({ kind: "agent", text: "The kept token was refused with 401." }),
  );
  expect(await turn(client, session, "tools-change-settings")).toBe("done");
  expect(sink.ended("settings_update")[10]!.outcome).toMatch(/^tool error: limit_reached:/);
  expect((await timeline(client, session)).filter((item) => item.kind === "notice")).toHaveLength(
    10,
  );
});

test("a fake discovers automations and continues itself after deleting the automation", async () => {
  await serve();
  const client = await connect();
  const session = await startSession(client);
  await client.client.call("sessions.send", { session, text: "tools-schedules" });
  await waitForAgentItem(client, session);
  const { id } = outcome("schedule_create") as { id: string };
  for (const name of ["schedule_create", "schedule_list", "schedule_run_now", "schedule_delete"])
    expect(sink.ended("find_tools")[0]!.outcome).toContain(name);
  expect(outcome("schedule_list")).toMatchObject({
    schedules: [{ id, madeByThisSession: true }],
    next: null,
  });
  expect(outcome("schedule_run_now")).toMatchObject({ outcome: "sent" });
  expect(outcome("schedule_delete")).toEqual({ deleted: true });
  expect((await timeline(client, session)).slice(1, 5)).toMatchObject([
    ...["Set", "Ran", "Deleted"].map((action) => ({
      kind: "notice",
      text: expect.stringContaining(action + ' the automation "Morning review"'),
    })),
    { kind: "user", text: "folder", automatic: "schedule", automaticId: id, from: { session } },
  ]);
});

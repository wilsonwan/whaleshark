import { copyFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, onTestFinished, test } from "vite-plus/test";
import { serverIdSchema } from "@whaleshark/protocol";
import { migrations } from "./migrations.ts";
import { SessionStore } from "./session-store.ts";
import { openStorage } from "./storage.ts";
import { temporaryFolder } from "./test-support.ts";

function databaseAt(version: number): DatabaseSync {
  const db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: true });
  upgrade(db, 0, version);
  return db;
}

function upgrade(db: DatabaseSync, from: number, to = migrations.length): void {
  db.exec("PRAGMA foreign_keys = OFF");
  for (const migration of migrations.slice(from, to)) migration.run(db);
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  db.exec("PRAGMA foreign_keys = ON");
}

describe("migration 6", () => {
  const sixth = migrations[5];

  test("every existing project is not yet decided, and every existing session ran in full access", () => {
    const db = databaseAt(5);
    db.prepare("INSERT INTO projects (id, name, path) VALUES ('p1', 'api', '/srv/api')").run();
    db.prepare(
      "INSERT INTO sessions (id, project_id, agent, title, state, created, last_activity, seq) VALUES ('s1', 'p1', 'fake', '', 'idle', 1, 1, 0)",
    ).run();
    sixth?.run(db);
    expect(db.prepare("SELECT trust FROM projects").all()).toEqual([{ trust: "ask" }]);
    expect(db.prepare("SELECT mode FROM sessions").all()).toEqual([{ mode: "full-access" }]);
  });

  test("a setting is stored once, by its name", () => {
    const db = databaseAt(6);
    db.prepare(
      "INSERT INTO settings (name, value) VALUES ('defaultProjectTrust', '\"ask\"')",
    ).run();
    expect(() =>
      db
        .prepare("INSERT INTO settings (name, value) VALUES ('defaultProjectTrust', '\"ask\"')")
        .run(),
    ).toThrow();
  });

  test("a new project and a new session take the column defaults", () => {
    const db = databaseAt(6);
    db.prepare("INSERT INTO projects (id, name, path) VALUES ('p1', 'api', '/srv/api')").run();
    db.prepare(
      "INSERT INTO sessions (id, project_id, agent, title, state, created, last_activity, seq) VALUES ('s1', 'p1', 'fake', '', 'idle', 1, 1, 0)",
    ).run();
    expect(db.prepare("SELECT trust FROM projects").get()).toEqual({ trust: "ask" });
    expect(db.prepare("SELECT mode FROM sessions").get()).toEqual({ mode: "full-access" });
  });
});

describe("migration 20", () => {
  function sessions(db: DatabaseSync) {
    db.exec(`
      INSERT INTO projects (id, name, path) VALUES ('p', 'api', '/project');
      INSERT INTO sessions (id, project_id, agent, title, state, created, last_activity, seq)
        VALUES ('s', 'p', 'fake', '', 'idle', 1, 1, 0), ('sender', 'p', 'fake', '', 'idle', 1, 1, 0);
    `);
  }

  test("the backup keeps the old queue and its entries migrate without a sender", async () => {
    const folder = await temporaryFolder();
    onTestFinished(folder.remove);
    const options = { dataDir: folder.path, uid: process.getuid!(), stopRequested: () => false };
    const previous = await openStorage({ ...options, migrations: migrations.slice(0, 19) });
    sessions(previous.db);
    const entries = ["follow-up", "steer", "pending", "held"].map((kind, index) => {
      previous.db
        .prepare("INSERT INTO queue_entries VALUES ('s', ?, ?, ?, ?, ?)")
        .run(kind, index, kind, kind, index);
      return { id: kind, kind, text: kind, at: index };
    });
    previous.db.close();

    const { db, backupsFolder } = await openStorage({
      ...options,
      migrations: migrations.slice(0, 20),
    });
    onTestFinished(() => db.close());
    expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(20);
    const backups = readdirSync(backupsFolder);
    expect(backups).toHaveLength(1);
    const backup = new DatabaseSync(join(backupsFolder, backups[0]), { readOnly: true });
    onTestFinished(() => backup.close());
    expect(backup.prepare("PRAGMA user_version").get()?.user_version).toBe(19);
    expect(
      backup.prepare("SELECT id, kind, text, at FROM queue_entries ORDER BY position").all(),
    ).toEqual(entries);
    upgrade(db, 20);
    const store = new SessionStore(db);
    expect(store.queueWithTexts("s")).toStrictEqual(entries);
    expect(store.queue("s")).toStrictEqual(entries.map(({ id, kind, at }) => ({ id, kind, at })));
  });

  test("holding and returning entries keep each sender, ceiling and hop count", () => {
    const db = databaseAt(20);
    onTestFinished(() => db.close());
    sessions(db);
    upgrade(db, 20);
    const store = new SessionStore(db);
    const entries = (["follow-up", "steer", "steer"] as const).map((kind, i) => ({
      id: String(i),
      kind,
      text: `message ${i}`,
      at: i,
      origin: { session: "sender", ceiling: "accept-edits" as const, hops: i + 1 },
    }));
    for (const entry of entries) store.appendEntry("s", entry);
    store.holdEntry("s", "0");
    expect(store.session("s")?.queueVersion).toBe(4);
    store.setSteerPending("s", "2", true);
    expect(store.steersToFront("s")).toEqual(["1", "2"]);
    const reordered = [
      { ...entries[1], kind: "follow-up" },
      { ...entries[2], kind: "held" },
      { ...entries[0], kind: "held" },
    ];
    expect(store.queueWithTexts("s")).toEqual(reordered);
    expect(store.queue("s")).toEqual(
      reordered.map(({ id, kind, at, origin }) => ({ id, kind, at, origin })),
    );
  });
});

test("the handover migration backs up existing sessions and indexes their first message", async () => {
  const folder = await temporaryFolder();
  onTestFinished(folder.remove);
  const options = { dataDir: folder.path, uid: process.getuid!(), stopRequested: () => false };
  const version = migrations.findIndex(
    (m) => m.name === "keep a pending handover and index the first user message",
  );
  const previous = await openStorage({ ...options, migrations: migrations.slice(0, version) });
  previous.db.exec(
    "INSERT INTO projects(id,name,path) VALUES('p','api','/project'); INSERT INTO sessions(id,project_id,agent,title,state,created,last_activity,seq,agent_reference) VALUES('s','p','fake','title','done',1,1,1,'resume')",
  );
  previous.db
    .prepare("INSERT INTO timeline_items(session_id,id,seq,rev,open,body) VALUES('s','i',1,1,0,?)")
    .run(JSON.stringify({ id: "i", seq: 1, rev: 1, time: 1, kind: "user", text: "first" }));
  previous.db.close();
  const { db, backupsFolder } = await openStorage({ ...options, migrations });
  onTestFinished(() => db.close());
  const backup = new DatabaseSync(join(backupsFolder, readdirSync(backupsFolder)[0]!), {
    readOnly: true,
  });
  onTestFinished(() => backup.close());
  expect(backup.prepare("PRAGMA user_version").get()?.user_version).toBe(version);
  expect(db.prepare("SELECT agent_reference,pending_handover FROM sessions").get()).toEqual({
    agent_reference: "resume",
    pending_handover: null,
  });
  expect(new SessionStore(db).firstMessage("s")?.text).toBe("first");
  expect(
    db
      .prepare(
        "EXPLAIN QUERY PLAN SELECT body FROM timeline_items WHERE session_id = ? AND json_extract(body,'$.kind') = 'user' ORDER BY seq LIMIT 1",
      )
      .get("s")?.detail,
  ).toContain("first_user_message");
});

test("the move migration keeps a backup at the preceding version", async () => {
  const folder = await temporaryFolder();
  onTestFinished(folder.remove);
  const options = { dataDir: folder.path, uid: process.getuid!(), stopRequested: () => false };
  const version = migrations.findIndex((m) => m.name === "save unfinished moves into worktrees");
  expect(version).toBeGreaterThan(0);
  const previous = await openStorage({ ...options, migrations: migrations.slice(0, version) });
  previous.db.exec(`
    INSERT INTO schedules (id,definition,enabled,updated_at) VALUES ('review','{}',1,1);
    INSERT INTO schedule_claims (schedule,due_at) VALUES ('review',100);
  `);
  previous.db.close();
  const { db, backupsFolder } = await openStorage({ ...options, migrations });
  onTestFinished(() => db.close());
  expect(readdirSync(backupsFolder)).toEqual([expect.stringContaining("server-v" + version + "-")]);
  const backup = new DatabaseSync(join(backupsFolder, readdirSync(backupsFolder)[0]!), {
    readOnly: true,
  });
  onTestFinished(() => backup.close());
  expect(backup.prepare("PRAGMA user_version").get()?.user_version).toBe(version);
  expect(backup.prepare("PRAGMA table_info(worktree_moves)").all()).toEqual([]);
  expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(migrations.length);
  for (const storage of [backup, db])
    expect(storage.prepare("SELECT schedule,due_at FROM schedule_claims").all()).toEqual([
      { schedule: "review", due_at: 100 },
    ]);
  expect(db.prepare("SELECT phase, saved FROM worktree_moves").all()).toEqual([]);
});

test("back up the preceding schema before retaining terminal jobs", async () => {
  const folder = await temporaryFolder();
  onTestFinished(folder.remove);
  const options = { dataDir: folder.path, uid: process.getuid!(), stopRequested: () => false };
  const version = migrations.findIndex(
    (m) => m.name === "retain terminal jobs and queued job reports",
  );
  const previous = await openStorage({ ...options, migrations: migrations.slice(0, version) });
  previous.db.exec(`
    INSERT INTO projects(id,name,path) VALUES('p','api','/project');
    INSERT INTO sessions(id,project_id,agent,title,state,created,last_activity,seq)
      VALUES('s','p','fake','title','done',1,1,1),('caller','p','fake','title','done',1,1,1);
    INSERT INTO queue_entries(session_id,id,position,kind,text,at,sender,ceiling,hops,schedule_id)
      VALUES('s','a',1,'held','first',1,'caller','ask',3,NULL),
            ('s','b',2,'follow-up','second',2,NULL,NULL,NULL,'review');
  `);
  previous.db.close();
  const { db, backupsFolder } = await openStorage({ ...options, migrations });
  onTestFinished(() => db.close());
  const backup = new DatabaseSync(join(backupsFolder, readdirSync(backupsFolder)[0]!), {
    readOnly: true,
  });
  onTestFinished(() => backup.close());
  expect(backup.prepare("PRAGMA user_version").get()?.user_version).toBe(version);
  for (const storage of [backup, db])
    expect(
      storage
        .prepare(
          "SELECT kind,text,sender,ceiling,hops,schedule_id FROM queue_entries ORDER BY position",
        )
        .all(),
    ).toEqual([
      { kind: "held", text: "first", sender: "caller", ceiling: "ask", hops: 3, schedule_id: null },
      {
        kind: "follow-up",
        text: "second",
        sender: null,
        ceiling: null,
        hops: null,
        schedule_id: "review",
      },
    ]);
  expect(backup.prepare("PRAGMA table_info(terminal_jobs)").all()).toHaveLength(0);
  expect(db.prepare("SELECT * FROM terminal_jobs").all()).toEqual([]);
  expect(db.prepare("SELECT job_id FROM queue_entries").all()).toEqual([
    { job_id: null },
    { job_id: null },
  ]);
});

test("migration 38 names the last three agents each session had before its present one", () => {
  const db = databaseAt(37);
  db.exec(`
    INSERT INTO projects (id, name, path) VALUES ('p', 'api', '/project');
    INSERT INTO sessions (id, project_id, agent, title, state, created, last_activity, seq)
      VALUES ('s', 'p', 'now', '', 'idle', 1, 1, 0), ('plain', 'p', 'now', '', 'idle', 1, 1, 0);
  `);
  const add = db.prepare(
    "INSERT INTO timeline_items (session_id, seq, id, rev, open, body) VALUES ('s', ?, ?, ?, 0, ?)",
  );
  for (const [index, id] of ["a", "b", "now", "c", "a", "d"].entries()) {
    const body = { kind: "agent-switch", from: { id, name: id.toUpperCase() } };
    add.run(index + 1, `i${index}`, index + 1, JSON.stringify(body));
  }
  upgrade(db, 37);
  onTestFinished(() => db.close());
  const store = new SessionStore(db);
  expect(store.session("s")?.earlierAgents).toEqual([
    { id: "d", name: "D" },
    { id: "a", name: "A" },
    { id: "c", name: "C" },
  ]);
  expect(store.session("plain")).not.toHaveProperty("earlierAgents");
});

test("migration 39 makes what each page holds its first version", () => {
  const db = databaseAt(38);
  db.exec(`
    INSERT INTO projects (id, name, path) VALUES ('p', 'api', '/project');
    INSERT INTO sessions (id, project_id, agent, title, state, created, last_activity, seq)
      VALUES ('s', 'p', 'fake', '', 'idle', 1, 1, 0);
    INSERT INTO pages (id, session_id, title, size, file, created_at, updated_at, removed)
      VALUES ('g', 's', 'Chart', 5, 'f', 1, 2, 0);
  `);
  upgrade(db, 38);
  onTestFinished(() => db.close());
  expect({ ...db.prepare("SELECT * FROM pages").get() }).toMatchObject({
    id: "g",
    file: "f",
    version: 1,
    restored_as: null,
  });
  expect(db.prepare("SELECT * FROM page_versions").all()).toEqual([]);
});

describe("migration 34", () => {
  function before() {
    const db = databaseAt(33);
    db.exec(`
      INSERT INTO projects (id, name, path) VALUES ('p', 'api', '/project');
      INSERT INTO sessions (id, project_id, agent, title, state, created, last_activity, seq)
        VALUES ('s', 'p', 'fake', '', 'idle', 1, 1, 0);
      INSERT INTO usage (session_id, project_id, agent, turn_seq, at, model, input, output,
        cache_read, cache_write) VALUES ('s', 'p', 'fake', 1, 5, 'm', 10, 20, 0, 0);
    `);
    upgrade(db, 33);
    onTestFinished(() => db.close());
    return db;
  }

  test("projects and usage keep their rows, and usage outlives its session", () => {
    const db = before();
    expect(db.prepare("SELECT id, path, removed_at FROM projects").all()).toEqual([
      { id: "p", path: "/project", removed_at: null },
    ]);
    db.exec("DELETE FROM sessions");
    expect(db.prepare("SELECT session_id, input FROM usage").all()).toEqual([
      { session_id: "s", input: 10 },
    ]);
  });

  test("a folder is unique among projects not removed, so a removed one can be added again", () => {
    const db = before();
    const add = db.prepare("INSERT INTO projects (id, name, path) VALUES (?, 'api', '/project')");
    expect(() => add.run("again")).toThrow();
    db.exec("UPDATE projects SET removed_at = 1 WHERE id = 'p'");
    add.run("again");
    expect(() => add.run("third")).toThrow();
  });
});

describe("migration 37", () => {
  const idOf = (db: DatabaseSync) => db.prepare("SELECT id FROM server").all();

  test("each server gets one id of its own", () => {
    const [one, other] = [databaseAt(37), databaseAt(37)];
    expect(idOf(one)).toEqual([{ id: expect.any(String) }]);
    expect(serverIdSchema.safeParse(idOf(one)[0]?.id).success).toBe(true);
    expect(idOf(one)).not.toEqual(idOf(other));
  });

  test("the id is in a backup, so a server brought back from one keeps it", async () => {
    const folder = await temporaryFolder();
    onTestFinished(folder.remove);
    const options = { dataDir: folder.path, uid: process.getuid!(), stopRequested: () => false };
    const { db } = await openStorage({ ...options, migrations });
    const id = idOf(db);
    db.close();
    const later = { number: migrations.length + 1, name: "a later one", run: () => undefined };
    const updated = await openStorage({ ...options, migrations: [...migrations, later] });
    expect(idOf(updated.db)).toEqual(id);
    updated.db.close();
    const [backup] = readdirSync(updated.backupsFolder);
    copyFileSync(join(updated.backupsFolder, backup!), updated.path);
    const restored = await openStorage({ ...options, migrations });
    onTestFinished(() => restored.db.close());
    expect(idOf(restored.db)).toEqual(id);
  });
});

test("a link of a guest keeps its address, and one that a browser opened with a cookie ends", async () => {
  const folder = await temporaryFolder();
  onTestFinished(folder.remove);
  const options = { dataDir: folder.path, uid: process.getuid!(), stopRequested: () => false };
  const version = migrations.findIndex(
    (m) => m.name === "bind the links of guests to their address",
  );
  const previous = await openStorage({ ...options, migrations: migrations.slice(0, version) });
  previous.db.exec(`
    INSERT INTO guests (only, active, port) VALUES (1, 1, 4100);
    INSERT INTO guest_links
      (id, session, name, scope, after, lasts, suggest, made, until, secret, cookie)
      VALUES ('new', 's', 'Kim', 'all', 0, 'day', 0, 1, 2, 'secret', NULL),
             ('opened', 's', 'Lee', 'all', 0, 'day', 1, 1, 2, 'secret', 'cookie');
    INSERT INTO guest_suggestions (id, link, at, text) VALUES ('a', 'opened', 1, 'Turn left');`);
  previous.db.close();
  const { db } = await openStorage({ ...options, migrations });
  onTestFinished(() => db.close());
  expect(db.prepare("SELECT id, key, origin FROM guest_links").all()).toEqual([
    { id: "new", key: null, origin: "http://127.0.0.1:4100" },
  ]);
  expect(db.prepare("SELECT id FROM guest_suggestions").all()).toEqual([]);
});

test("a project from before follows its computer", () => {
  const db = databaseAt(49);
  db.prepare("INSERT INTO projects (id, name, path) VALUES ('p', 'api', '/srv/api')").run();
  migrations[49]!.run(db);
  const choices = () => db.prepare("SELECT start_agent, start_mode, icon FROM projects").get();
  expect(choices()).toEqual({ start_agent: null, start_mode: null, icon: null });
});

test("a session of an automation from before is not among the person's own", () => {
  const db = databaseAt(54);
  db.exec(`
    INSERT INTO projects (id, name, path) VALUES ('p', 'api', '/srv/api');
    INSERT INTO sessions (id, project_id, agent, title, state, created, last_activity, seq, mode, schedule_id)
      VALUES ('s', 'p', 'test', '', 'idle', 1, 1, 0, 'ask', 'a');`);
  migrations[54]!.run(db);
  expect(db.prepare("SELECT schedule_id, kept FROM sessions").get()).toEqual({
    schedule_id: "a",
    kept: 0,
  });
});

import { expect, onTestFinished, test } from "vite-plus/test";
import { missionIdSchema, notificationSchema } from "@whaleshark/protocol";
import { memoryDatabase } from "../test-connection.ts";
import { MissionStore, newId } from "./store.ts";
import { isSuggested, readStart } from "./suggestion-store.ts";

test("a notice can carry the id of every ask", () => {
  const ids = Array.from({ length: 500 }, newId);
  expect(new Set(ids).size).toBe(ids.length);
  for (const id of ids) {
    expect(missionIdSchema.safeParse(id).success).toBe(true);
    const notice = { id: "notice", session: "one", cause: "needs-you", at: 1 };
    const request = { id, kind: "question" };
    expect(notificationSchema.safeParse({ ...notice, request }).success).toBe(true);
  }
});

test("the tables of threads, removed files and old parts come without a new database number and leave the others alone", () => {
  const db = memoryDatabase();
  onTestFinished(() => db.close());
  const read = () => ({
    version: db.prepare("PRAGMA user_version").get(),
    tables: db
      .prepare(
        `SELECT name, sql FROM sqlite_schema
        WHERE tbl_name NOT IN ('mission_threads', 'mission_away', 'mission_files_removed', 'mission_old_parts')
        ORDER BY name`,
      )
      .all(),
  });
  const before = read();
  new MissionStore(db);
  new MissionStore(db);
  expect(read()).toEqual(before);
  expect(
    db
      .prepare("SELECT name FROM pragma_table_info('mission_threads')")
      .all()
      .map(({ name }) => name),
  ).toEqual([
    "mission",
    "part",
    "origin",
    "start",
    "waits_since",
    "problem",
    "resolved_at",
    "resolved_by",
    "dismissed_at",
    "away",
    "untold",
    "created",
    "updated",
  ]);
  const columns = (table: string) => db.prepare(`PRAGMA table_info(${table})`).all();
  const moved = { cid: 8, name: "moved_at", type: "INTEGER", notnull: 1, dflt_value: null, pk: 0 };
  expect(columns("mission_old_parts")).toEqual([...columns("mission_parts"), moved]);
});

function addMission(store: MissionStore) {
  const agent = { agent: "test", model: null, thinkingLevel: null };
  const mission = newId();
  store.save({
    id: mission,
    title: "Shop",
    icon: "",
    goal: "",
    endless: false,
    folders: [],
    coordinator: agent,
    worker: agent,
    maxSessions: 1,
    rules: "",
    state: "working",
    reached: null,
    seenAt: 0,
    toldAt: 0,
    createdAt: 1,
    updatedAt: 1,
    archivedAt: null,
  });
  return mission;
}

test("a removed file is kept with its text, and an unknown name keeps nothing", () => {
  const db = memoryDatabase();
  onTestFinished(() => db.close());
  const store = new MissionStore(db);
  const mission = addMission(store);
  const kept = () => db.prepare("SELECT * FROM mission_files_removed ORDER BY removed").all();
  store.writeFile(mission, "style.md", "Short words", 3);
  store.writeFile(mission, "style.md", null, 5);
  store.writeFile(mission, "style.md", null, 6);
  expect(store.files(mission)).toEqual([]);
  const first = { mission, name: "style.md", text: "Short words", updated: 3, removed: 5 };
  expect(kept()).toEqual([first]);
  store.writeFile(mission, "style.md", "Long words", 7);
  store.writeFile(mission, "style.md", null, 8);
  expect(kept()).toEqual([first, { ...first, text: "Long words", updated: 7, removed: 8 }]);
  db.prepare("DELETE FROM missions WHERE id=?").run(mission);
  expect(kept()).toEqual([]);
});

test("the check at start clears what is stale once and deletes nothing", () => {
  const db = memoryDatabase();
  onTestFinished(() => db.close());
  const store = new MissionStore(db);
  const mission = addMission(store);
  db.exec(`INSERT INTO projects (id, name, path, trust) VALUES ('p', 'API', '/srv/api', 'trusted');
    INSERT INTO sessions (id, project_id, agent, title, state, created, last_activity, seq)
      VALUES ('session', 'p', 'test', 'Started', 'done', 1, 1, 0);`);
  const add = (id: string, state: "next" | "done", hasPart = true) => {
    if (hasPart)
      store.savePart(mission, { id, title: id, detail: "", note: "", state, updatedAt: 1 });
    db.prepare(
      `INSERT INTO mission_threads VALUES (?, ?, 'person', '{}', 2, 'Full', 3, 'quiet', 4, NULL,
        NULL, 1, 1)`,
    ).run(mission, id);
  };
  add("open", "next");
  add("done", "done");
  add("started", "done");
  add("gone", "next", false);
  store.addMember({ session: "session", mission, part: "started", state: "done" });
  const rows = () =>
    db
      .prepare(
        "SELECT part, start, waits_since, resolved_at, resolved_by, dismissed_at, updated FROM mission_threads",
      )
      .all();
  store.tidyThreads(9);
  const full = {
    start: "{}",
    waits_since: 2,
    resolved_at: 3,
    resolved_by: "quiet",
    dismissed_at: 4,
    updated: 1,
  };
  const tidied = [
    { ...full, part: "open", resolved_at: null, resolved_by: null, updated: 9 },
    { ...full, part: "done", waits_since: null, dismissed_at: null, updated: 9 },
    { ...full, part: "started", start: null, waits_since: null, dismissed_at: null, updated: 9 },
    { ...full, part: "gone" },
  ];
  expect(rows()).toEqual(tidied);
  store.tidyThreads(10);
  expect(rows()).toEqual(tidied);
});

test("a stored suggestion that cannot be read is one without choices", () => {
  expect(readStart(null)).toBeUndefined();
  expect(isSuggested(undefined)).toBe(false);
  expect(isSuggested({ start: null })).toBe(false);
  expect(isSuggested({ start: '{"planned":true,"changed":true}' })).toBe(false);
  for (const start of ["{", "[]", "3", "null", '"text"', '{"later":{"way":1}}']) {
    expect(readStart(start)).toEqual({});
    expect(isSuggested({ start })).toBe(true);
  }
  const mixed = { about: "x".repeat(300), folder: 7, worktree: "yes", branch: "", model: "large" };
  expect(readStart(JSON.stringify(mixed))).toEqual({ about: "x".repeat(200), model: "large" });
});

test("a start that has no message yet stays in the line, and an archived project has none", () => {
  const db = memoryDatabase();
  onTestFinished(() => db.close());
  db.exec(`INSERT INTO projects (id, name, path, trust) VALUES ('p', 'API', '/srv/api', 'trusted');
    INSERT INTO sessions (id, project_id, agent, title, state, created, last_activity, seq)
      VALUES ('empty', 'p', 'test', '', 'idle', 1, 1, 0), ('begun', 'p', 'test', '', 'done', 1, 1, 3);`);
  const store = new MissionStore(db);
  const agent = { agent: "test", model: null, thinkingLevel: null };
  const add = (archivedAt: number | null, parts: Record<string, string | null>) => {
    const mission = newId();
    store.save({
      id: mission,
      title: "Shop",
      icon: "",
      goal: "",
      endless: false,
      folders: [],
      coordinator: agent,
      worker: agent,
      maxSessions: 1,
      rules: "",
      state: "working",
      reached: null,
      seenAt: 0,
      toldAt: 0,
      createdAt: 1,
      updatedAt: 1,
      archivedAt,
    });
    for (const [id, session] of Object.entries(parts)) {
      const part = { id, title: id, detail: "", note: "", state: "next", updatedAt: 1 } as const;
      store.savePart(mission, part);
      store.keepThread(mission, part, 1);
      db.prepare("UPDATE mission_threads SET start='{}', waits_since=2 WHERE part=?").run(id);
      if (session) store.addMember({ session, mission, part: id, state: "idle" });
    }
    return mission;
  };
  const mission = add(null, { half: "empty", begun: "begun", waits: null });
  add(5, { away: null });
  store.tidyThreads(9);
  const rows = db.prepare("SELECT part, start, waits_since FROM mission_threads").all();
  expect(rows).toEqual([
    { part: "half", start: "{}", waits_since: 2 },
    { part: "begun", start: null, waits_since: null },
    { part: "waits", start: "{}", waits_since: 2 },
    { part: "away", start: "{}", waits_since: null },
  ]);
  expect(store.halfMade()).toEqual([{ mission, session: "empty" }]);
});

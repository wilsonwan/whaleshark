import { expect, onTestFinished, test } from "vite-plus/test";
import { missionIdSchema, notificationSchema } from "@whaleshark/protocol";
import { memoryDatabase } from "../test-connection.ts";
import { MissionStore, newId } from "./store.ts";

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

test("the table of threads comes without a new database number and leaves the others alone", () => {
  const db = memoryDatabase();
  onTestFinished(() => db.close());
  const read = () => ({
    version: db.prepare("PRAGMA user_version").get(),
    tables: db
      .prepare(
        "SELECT name, sql FROM sqlite_schema WHERE tbl_name<>'mission_threads' ORDER BY name",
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
});

test("the check at start clears what is stale once and deletes nothing", () => {
  const db = memoryDatabase();
  onTestFinished(() => db.close());
  const store = new MissionStore(db);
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
    { ...full, part: "done", dismissed_at: null, updated: 9 },
    { ...full, part: "started", start: null, waits_since: null, dismissed_at: null, updated: 9 },
    { ...full, part: "gone" },
  ];
  expect(rows()).toEqual(tidied);
  store.tidyThreads(10);
  expect(rows()).toEqual(tidied);
});

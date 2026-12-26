import type { DatabaseSync } from "node:sqlite";
import { expect, test } from "vite-plus/test";
import { deleteProjectRecords } from "../project-records.ts";
import { memoryDatabase } from "../test-connection.ts";
import { PointStore } from "./store.ts";

const session = "s1";
const turns = 200;
const itemsPerTurn = 5;
const mostReads = 200;

function longSession(): DatabaseSync {
  const db = memoryDatabase();
  db.exec(`
    INSERT INTO projects (id, name, path, trust) VALUES ('p1', 'API', '/srv/api', 'trusted');
    INSERT INTO sessions (id, project_id, agent, title, state, created, last_activity, seq)
      VALUES ('${session}', 'p1', 'one', 'Long', 'done', 0, 0, 0)`);
  const item = db.prepare(
    "INSERT INTO timeline_items (session_id, seq, id, rev, open, body) VALUES (?, ?, ?, ?, 0, ?)",
  );
  const point = db.prepare("INSERT INTO turn_points (session_id, turn, at) VALUES (?, ?, 0)");
  for (let seq = 1; seq <= turns * itemsPerTurn; seq++) {
    const starts = seq % itemsPerTurn === 1;
    item.run(session, seq, `i${seq}`, seq, JSON.stringify({ kind: starts ? "user" : "tool" }));
    if (starts) point.run(session, seq);
  }
  return db;
}

function switchAt(db: DatabaseSync, seq: number): void {
  db.prepare("UPDATE timeline_items SET body = ? WHERE seq = ?").run(
    JSON.stringify({ kind: "agent-switch" }),
    seq,
  );
  db.prepare("UPDATE sessions SET earlier_agents = ?").run(
    JSON.stringify([{ id: "two", name: "Two" }]),
  );
}

/** Counts each time a query looks into the stored text of an item. */
function countReads(db: DatabaseSync): () => number {
  let reads = 0;
  db.function("json_extract", { deterministic: true }, (body, path) => {
    reads++;
    const fields = JSON.parse(String(body)) as Record<string, string>;
    return fields[String(path).slice(2)] ?? null;
  });
  return () => reads;
}

function ask(db: DatabaseSync, limit: number) {
  const store = new PointStore(db);
  const switchedAt = store.switchedAt(session);
  const all = store.turns(session, switchedAt);
  return {
    switchedAt,
    turns: all.length,
    whole: store.startsWith(session, all[0]!.turn, switchedAt),
    messages: store.messages(session, limit, switchedAt).map(({ item }) => item),
  };
}

test("what can be gone back to is found without reading a long conversation", () => {
  const db = longSession();
  const reads = countReads(db);
  expect(ask(db, 2)).toEqual({
    switchedAt: 0,
    turns,
    whole: true,
    messages: ["i991", "i996"],
  });
  expect(reads()).toBeLessThan(mostReads);
});

test("after a change of agent only what came after the last one is read", () => {
  const db = longSession();
  switchAt(db, 500);
  switchAt(db, 985);
  const reads = countReads(db);
  expect(ask(db, 10)).toEqual({
    switchedAt: 985,
    turns: 3,
    whole: true,
    messages: ["i986", "i991", "i996"],
  });
  expect(reads()).toBeLessThan(mostReads);
});

test("a turn is not the first of its agent when a message without a point came before it", () => {
  const db = longSession();
  switchAt(db, 985);
  const store = new PointStore(db);
  expect(store.startsWith(session, 986, 985)).toBe(true);
  expect(store.startsWith(session, 991, 985)).toBe(false);
});

test("a copy of a conversation knows the last change of agent in it", () => {
  const db = longSession();
  switchAt(db, 500);
  db.exec(`INSERT INTO sessions (id, project_id, agent, title, state, created, last_activity, seq)
    VALUES ('s2', 'p1', 'one', 'Copy', 'done', 0, 0, 0)`);
  const store = new PointStore(db);
  store.copy(session, "s2", 800);
  expect(store.switchedAt("s2")).toBe(500);
});

test.each([
  { reason: "age", turn: 996, before: 1 },
  { reason: "50 newer turns", turn: 746, before: 0 },
])("prunes a turn with only its final files because of $reason", ({ turn, before }) => {
  const db = longSession();
  db.prepare("UPDATE turn_points SET files_after = 'tree' WHERE turn = ?").run(turn);
  const store = new PointStore(db);
  expect(store.prune(session, before, 50)).toEqual([]);
  expect(
    db.prepare("SELECT files_before, files_after FROM turn_points WHERE turn = ?").get(turn),
  ).toEqual({ files_before: null, files_after: null });
});

test("undo keeps the keys of discarded messages until the project is removed", () => {
  const db = longSession();
  const store = new PointStore(db);
  store.leave(session, 996);
  db.exec("UPDATE timeline_items SET seq = seq + 10 WHERE seq > 990");
  store.comeBack(session, 1000, {
    builds: { keptIds: () => undefined },
    proofs: { missing: () => false },
  });
  expect(store.hasLeft(session, "i991")).toBe(true);
  expect(store.hasLeft(session, "i992")).toBe(false);
  expect(store.hasLeft("s2", "i991")).toBe(false);

  deleteProjectRecords(db, "p1", 1);
  expect(store.hasLeft(session, "i991")).toBe(false);
});

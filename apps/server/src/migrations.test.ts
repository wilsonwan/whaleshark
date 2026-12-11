import { DatabaseSync } from "node:sqlite";
import { describe, expect, test } from "vite-plus/test";
import { migrations } from "./migrations.ts";

function databaseAt(version: number): DatabaseSync {
  const db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: true });
  for (const migration of migrations.slice(0, version)) migration.run(db);
  return db;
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

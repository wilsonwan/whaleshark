import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { migrations, type Migration } from "./migrations.ts";

/**
 * Lists of migrations for tests, each starting with the real migration 1. The test entry passes
 * one of them to the same start code that the production entry gives the real list.
 */

const [first] = migrations;
if (first === undefined) throw new Error("The real list of migrations is empty");

function table(number: number, name: string): Migration {
  return {
    number,
    name: `create the test table ${name}`,
    run(db) {
      db.exec(`CREATE TABLE ${name} (id INTEGER PRIMARY KEY, note TEXT NOT NULL)`);
    },
  };
}

/** The file a waiting test migration waits for, next to the data folder. */
export function releaseFile(dataDir: string): string {
  return join(dirname(dataDir), "release-migration");
}

/** Blocks the thread for a while, as a long migration would. */
function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const waiting: Migration = {
  number: 2,
  name: "wait until the test lets it go",
  run(db: DatabaseSync) {
    const location = db.location();
    if (location === null) throw new Error("The database has no file");
    const release = releaseFile(dirname(location));
    process.stderr.write("Test migration 2 started\n");
    while (!existsSync(release)) pause(20);
    db.exec("CREATE TABLE waited (id INTEGER PRIMARY KEY)");
  },
};

export const testMigrationLists: Record<string, readonly Migration[]> = {
  three: [first, table(2, "two"), table(3, "three")],
  four: [first, table(2, "two"), table(3, "three"), table(4, "four")],
  "four-failing": [
    first,
    table(2, "two"),
    {
      number: 3,
      name: "create the test table three, then fail",
      run(db) {
        db.exec("CREATE TABLE three (id INTEGER PRIMARY KEY)");
        throw new Error("Test migration 3 fails on purpose");
      },
    },
    table(4, "four"),
  ],
  "foreign-key": [
    first,
    {
      number: 2,
      name: "leave a row that breaks a foreign key",
      run(db) {
        db.exec(`
          CREATE TABLE parent (id INTEGER PRIMARY KEY);
          CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER NOT NULL REFERENCES parent (id));
          INSERT INTO child (id, parent_id) VALUES (1, 42);
        `);
      },
    },
  ],
  waiting: [first, waiting],
};

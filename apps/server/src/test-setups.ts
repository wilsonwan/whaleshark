import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { handlers } from "./methods.ts";
import { migrations, type Migration } from "./migrations.ts";
import type { ServerSetup } from "./server.ts";

/**
 * What tests build a server from, by name. Each starts with the real migration 1. The test entry
 * passes one of them to the same start code that the production entry gives the real setup.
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

function failing(number: number): Migration {
  return {
    number,
    name: `create the test table t${number}, then fail`,
    run(db) {
      db.exec(`CREATE TABLE t${number} (id INTEGER PRIMARY KEY)`);
      throw new Error(`Test migration ${number} fails on purpose`);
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
  run(db) {
    const location = db.location();
    if (location === null) throw new Error("The database has no file");
    const release = releaseFile(dirname(location));
    process.stderr.write("Test migration 2 started\n");
    while (!existsSync(release)) pause(20);
    db.exec("CREATE TABLE waited (id INTEGER PRIMARY KEY)");
  },
};

// The type refuses an async body; this one is cast past it to check the run-time refusal.
const asynchronous = {
  number: 2,
  name: "create a table after the transaction, which is refused",
  run: (async (db: DatabaseSync) => {
    await Promise.resolve();
    db.exec("CREATE TABLE late (id INTEGER PRIMARY KEY)");
  }) as unknown as Migration["run"],
} satisfies Migration;

const six = [first, table(2, "two"), table(3, "three"), table(4, "four"), table(5, "five")];

/** A SQLite error that says the database is damaged, made on a database in memory. */
function damageError(): unknown {
  const db = new DatabaseSync(":memory:");
  try {
    db.deserialize(new Uint8Array(4096).fill(7));
    db.prepare("SELECT count(*) FROM sqlite_schema").get();
  } catch (error) {
    return error;
  } finally {
    db.close();
  }
  throw new Error("Reading the bytes did not fail");
}

function withMigrations(list: readonly Migration[]): ServerSetup {
  return { migrations: list, handlers };
}

export const testSetups: Record<string, ServerSetup> = {
  three: withMigrations([first, table(2, "two"), table(3, "three")]),
  four: withMigrations([first, table(2, "two"), table(3, "three"), table(4, "four")]),
  "four-failing": withMigrations([first, table(2, "two"), failing(3), table(4, "four")]),
  six: withMigrations([...six, table(6, "six")]),
  "six-failing": withMigrations([...six, failing(6)]),
  "foreign-key": withMigrations([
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
  ]),
  waiting: withMigrations([first, waiting]),
  async: withMigrations([first, asynchronous]),
  // The real migrations, with a `ping` that fails as a method that read a damaged database would.
  "damaged-ping": {
    migrations,
    handlers: {
      ...handlers,
      ping: () => {
        throw damageError();
      },
    },
  },
};

import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { backupName } from "./backup.ts";
import {
  applicationId,
  classifyDatabase,
  isBusyError,
  isDamageError,
  isStorageError,
  openDatabase,
  sqliteResultCode,
  useWriteAheadLog,
} from "./database.ts";
import { exitCode } from "./exit.ts";
import { latestVersion, migrations, type Migration } from "./migrations.ts";
import { damagedDatabaseFailure } from "./storage.ts";

let folder: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "ws-db-"));
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

/** An error from `node:sqlite` with the given extended result code. */
function sqliteError(errcode: number): Error {
  return Object.assign(new Error("test"), { code: "ERR_SQLITE_ERROR", errcode });
}

describe("settings on open", () => {
  test("the connection uses WAL, synchronous FULL, foreign keys and a 5 second busy timeout", () => {
    const db = openDatabase(join(folder, "server.db"));
    try {
      useWriteAheadLog(db, join(folder, "server.db"));
      const value = (name: string) => db.prepare(`PRAGMA ${name}`).get()?.[name];
      expect(value("journal_mode")).toBe("wal");
      // 2 is FULL.
      expect(value("synchronous")).toBe(2);
      expect(value("foreign_keys")).toBe(1);
      expect(db.prepare("PRAGMA busy_timeout").get()?.timeout).toBe(5000);
    } finally {
      db.close();
    }
  });

  test("extension loading is off", () => {
    const db = openDatabase(join(folder, "server.db"));
    try {
      // With loading allowed, the same call fails later, for a missing file, with another code.
      expect(() => db.loadExtension("/nonexistent")).toThrow(
        expect.objectContaining({ code: "ERR_INVALID_STATE" }),
      );
    } finally {
      db.close();
    }
  });
});

describe("what a database is", () => {
  const latest = 3;
  test.each([
    [{ applicationId: 0, version: 0, tables: 0 }, "new"],
    [{ applicationId, version: 1, tables: 0 }, "behind"],
    [{ applicationId, version: 2, tables: 5 }, "behind"],
    [{ applicationId, version: 3, tables: 5 }, "current"],
    [{ applicationId, version: 4, tables: 0 }, "newer"],
    [{ applicationId: 0, version: 0, tables: 1 }, "foreign"],
    [{ applicationId: 0, version: 2, tables: 0 }, "foreign"],
    [{ applicationId, version: 0, tables: 0 }, "foreign"],
    [{ applicationId: 1234, version: 1, tables: 0 }, "foreign"],
    [{ applicationId: 1234, version: 9, tables: 0 }, "foreign"],
  ] as const)("%o is %s", (info, kind) => {
    expect(classifyDatabase(info, latest)).toBe(kind);
  });
});

describe("migrations", () => {
  test("the real list starts at 1 and runs without gaps", () => {
    expect(latestVersion(migrations)).toBe(migrations.length);
  });

  test("migration 1 sets the application_id and creates no table", () => {
    const db = new DatabaseSync(":memory:");
    migrations[0]?.run(db);
    expect(db.prepare("PRAGMA application_id").get()?.application_id).toBe(applicationId);
    expect(db.prepare("SELECT count(*) AS count FROM sqlite_schema").get()?.count).toBe(0);
    db.close();
  });

  test("an async body is a type error", () => {
    const asyncBody: Migration = {
      number: 1,
      name: "async",
      // @ts-expect-error A body must finish its work before it returns.
      async run(db) {
        await Promise.resolve();
        db.exec("SELECT 1");
      },
    };
    expect(asyncBody.number).toBe(1);
  });

  test("a list with a gap, out of order or empty is refused", () => {
    const run = () => undefined;
    expect(() => latestVersion([])).toThrow(/empty/);
    expect(() =>
      latestVersion([
        { number: 1, name: "a", run },
        { number: 3, name: "b", run },
      ]),
    ).toThrow(/without gaps/);
    expect(() => latestVersion([{ number: 2, name: "a", run }])).toThrow(/without gaps/);
  });
});

describe("backup names", () => {
  test("hold the version and the time in UTC", () => {
    expect(backupName(7, new Date(Date.UTC(2026, 0, 2, 3, 4, 5, 678)))).toBe(
      "server-v7-20260102T030405Z.db",
    );
  });
});

describe("errors from SQLite", () => {
  test("are sorted into damage, locks and storage by their primary result code", () => {
    // 11 is SQLITE_CORRUPT and 26 SQLITE_NOTADB; 267 is SQLITE_CORRUPT_VTAB.
    for (const code of [11, 26, 267]) expect(isDamageError(sqliteError(code))).toBe(true);
    // 5 is SQLITE_BUSY, 6 SQLITE_LOCKED and 517 SQLITE_BUSY_SNAPSHOT.
    for (const code of [5, 6, 517]) expect(isBusyError(sqliteError(code))).toBe(true);
    // A full disk, a read-only file system, an I/O error, a file that cannot be opened.
    for (const code of [13, 8, 10, 778, 14]) expect(isStorageError(sqliteError(code))).toBe(true);
    for (const code of [1, 19]) {
      expect(isDamageError(sqliteError(code))).toBe(false);
      expect(isStorageError(sqliteError(code))).toBe(false);
    }
    expect(sqliteResultCode(new Error("not SQLite"))).toBeUndefined();
  });

  test("a damaged database at any point ends the server with code 7, with the stack", () => {
    const path = join(folder, "junk.db");
    writeFileSync(path, randomBytes(8192));
    const db = new DatabaseSync(path);
    let error: unknown;
    try {
      db.prepare("SELECT 1 FROM sqlite_schema").get();
    } catch (caught) {
      error = caught;
    } finally {
      db.close();
    }
    const failure = damagedDatabaseFailure(error);
    expect(failure?.exitCode).toBe(exitCode.damaged);
    expect(failure?.message).toMatch(/damaged/);
    expect(failure?.message).toMatch(/file is not a database\n\s+at /);
    expect(damagedDatabaseFailure(new Error("other"))).toBeUndefined();
    expect(damagedDatabaseFailure(sqliteError(13))).toBeUndefined();
  });
});

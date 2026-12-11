import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { applicationId } from "./database.ts";
import { releaseFile } from "./test-migrations.ts";
import {
  killStartedServers,
  removeIsolatedEnvironment,
  startListening,
  startServer,
  startTestServer,
  temporaryFolder,
  withTimeout,
  type ServerProcess,
} from "./test-support.ts";

// Each test starts real server processes, which can be slow on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

afterAll(removeIsolatedEnvironment);

let root: string;
let dataDir: string;
let dbPath: string;
let backups: string;
let removeRoot: () => Promise<void>;

beforeEach(async () => {
  ({ path: root, remove: removeRoot } = await temporaryFolder());
  dataDir = join(root, "data");
  dbPath = join(dataDir, "server.db");
  backups = join(dataDir, "backups");
});

afterEach(async () => {
  killStartedServers();
  for (const path of [root, dataDir, backups]) {
    if (existsSync(path)) chmodSync(path, 0o700);
  }
  await removeRoot();
});

const isRoot = process.getuid?.() === 0;
const mode = (path: string) => statSync(path).mode & 0o777;
const hash = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
const backupName = /^server-v1-\d{8}T\d{6}Z\.db$/;

async function exitOf(server: ServerProcess, ms = 15_000) {
  return withTimeout(server.exited, ms, "the server to exit");
}

async function stop(server: ServerProcess) {
  server.child.kill("SIGTERM");
  expect((await exitOf(server)).code).toBe(0);
}

/** Starts a server through the test entry with a list of migrations and waits until it listens. */
async function startListeningWith(list: string): Promise<ServerProcess> {
  const server = startTestServer(list, ["run", "--data-dir", dataDir]);
  await server.waitForLog(/^Listening on /m);
  return server;
}

/** Opens the database as another program would, runs `use` on it and closes it. */
function withDatabase<T>(path: string, use: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path);
  try {
    return use(db);
  } finally {
    db.close();
  }
}

function pragma(db: DatabaseSync, name: string): unknown {
  return db.prepare(`PRAGMA ${name}`).get()?.[name];
}

const versionOf = (path: string) => withDatabase(path, (db) => pragma(db, "user_version"));

function tableNames(path: string): string[] {
  return withDatabase(path, (db) =>
    db
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
      .all()
      .map((row) => String(row.name)),
  );
}

/** A Whaleshark database at a version, as a server leaves it after a clean stop, with test data. */
function makeDatabase(version: number): void {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  withDatabase(dbPath, (db) => {
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA application_id = ${applicationId};
      PRAGMA user_version = ${version};
      CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL);
      INSERT INTO notes (text) VALUES ('version ${version} data');
    `);
  });
  chmodSync(dbPath, 0o600);
}

function connectionError(path: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    const socket = connect(path);
    socket.once("connect", () => {
      socket.destroy();
      resolve(undefined);
    });
    socket.once("error", (error: NodeJS.ErrnoException) => resolve(error.code));
  });
}

describe("a new database", () => {
  test("is created 0600 at version 1 with WAL and without backups, before the server listens", async () => {
    const server = await startListening(dataDir);
    expect(mode(dbPath)).toBe(0o600);
    withDatabase(dbPath, (db) => {
      expect(pragma(db, "application_id")).toBe(applicationId);
      expect(pragma(db, "user_version")).toBe(1);
      expect(pragma(db, "journal_mode")).toBe("wal");
    });
    expect(existsSync(backups)).toBe(false);
    const log = server.stderr();
    expect(log).toContain(`Opened the new database ${dbPath}, at version 0`);
    expect(log.indexOf("Running migration 1")).toBeLessThan(log.indexOf("Listening on"));
    await stop(server);
  });

  test("a zero-byte database, as a crash right after creating it leaves, is new", async () => {
    mkdirSync(dataDir, { mode: 0o700 });
    writeFileSync(dbPath, "", { mode: 0o600 });
    const server = await startListening(dataDir);
    expect(versionOf(dbPath)).toBe(1);
    expect(existsSync(backups)).toBe(false);
    await stop(server);
  });
});

describe("an up-to-date database", () => {
  test("a second start takes no backup and runs no migration", async () => {
    await stop(await startListening(dataDir));
    const second = await startListening(dataDir);
    expect(second.stderr()).toContain(`Opened the database ${dbPath}, at version 1`);
    expect(second.stderr()).not.toMatch(/Running migration|Backing up/);
    expect(existsSync(backups)).toBe(false);
    await stop(second);
  });
});

describe("a migrating start", () => {
  test("backs up a database at version 1 and brings it to version 3", async () => {
    makeDatabase(1);
    const server = await startListeningWith("three");
    expect(versionOf(dbPath)).toBe(3);
    expect(tableNames(dbPath)).toEqual(["notes", "three", "two"]);
    expect(mode(backups)).toBe(0o700);
    const names = readdirSync(backups);
    expect(names).toHaveLength(1);
    const [name] = names as [string];
    expect(name).toMatch(backupName);
    const copy = join(backups, name);
    expect(mode(copy)).toBe(0o600);
    expect(existsSync(`${copy}-wal`)).toBe(false);
    expect(existsSync(`${copy}-shm`)).toBe(false);
    // The copy opens on its own, without write-ahead logging.
    withDatabase(copy, (db) => {
      expect(pragma(db, "journal_mode")).toBe("delete");
      expect(db.prepare("PRAGMA integrity_check").all()).toEqual([{ integrity_check: "ok" }]);
      expect(pragma(db, "application_id")).toBe(applicationId);
      expect(pragma(db, "user_version")).toBe(1);
      expect(db.prepare("SELECT text FROM notes").all()).toEqual([{ text: "version 1 data" }]);
    });
    const log = server.stderr();
    expect(log).toContain(`Backing up the database to ${copy}`);
    expect(log).toContain(`Backed up the database to ${copy}`);
    expect(log).toContain("Running migration 2");
    expect(log).toContain("Running migration 3");
    expect(log).toContain(`Migrated the database ${dbPath} from version 1 to version 3`);
    expect(log.indexOf("Backed up")).toBeLessThan(log.indexOf("Running migration 2"));
    await stop(server);
  });

  test("runs every pending migration in one transaction: one that throws leaves the old version", async () => {
    makeDatabase(1);
    const failing = startTestServer("four-failing", ["run", "--data-dir", dataDir]);
    expect((await exitOf(failing)).code).toBe(6);
    expect(failing.stderr()).toMatch(/Migration 3 \(.*\) failed: Error: Test migration 3 fails/);
    expect(failing.stderr()).toMatch(/left at version 1/);
    expect(failing.stderr()).not.toMatch(/Listening on/);
    expect(versionOf(dbPath)).toBe(1);
    expect(tableNames(dbPath)).toEqual(["notes"]);
    expect(readdirSync(backups)).toHaveLength(1);
    expect(existsSync(join(dataDir, "server.sock"))).toBe(false);

    const fixed = await startListeningWith("four");
    expect(versionOf(dbPath)).toBe(4);
    expect(tableNames(dbPath)).toEqual(["four", "notes", "three", "two"]);
    await stop(fixed);
  });

  test("a migration that leaves a row breaking a foreign key fails and changes nothing", async () => {
    makeDatabase(1);
    const server = startTestServer("foreign-key", ["run", "--data-dir", dataDir]);
    expect((await exitOf(server)).code).toBe(6);
    expect(server.stderr()).toMatch(/foreign key check/);
    expect(versionOf(dbPath)).toBe(1);
    expect(tableNames(dbPath)).toEqual(["notes"]);
  });
});

describe("refused databases", () => {
  test("a database a newer server wrote gives code 5 and is left alone", async () => {
    makeDatabase(99);
    const before = hash(dbPath);
    const server = startServer(["run", "--data-dir", dataDir]);
    expect((await exitOf(server)).code).toBe(5);
    expect(server.stderr()).toMatch(/version 99/);
    expect(server.stderr()).toMatch(/versions up to 1\b/);
    expect(server.stderr()).toContain("Exiting with code 5");
    expect(hash(dbPath)).toBe(before);
    expect(existsSync(`${dbPath}-wal`)).toBe(false);
    expect(existsSync(backups)).toBe(false);
    expect(existsSync(join(dataDir, "server.sock"))).toBe(false);
  });

  test("a database a newer server left with a log beside it keeps its log", async () => {
    makeDatabase(99);
    // A server killed while running leaves committed data in the log.
    const db = new DatabaseSync(dbPath);
    db.exec("PRAGMA wal_autocheckpoint = 0; INSERT INTO notes (text) VALUES ('in the log')");
    const before = { db: hash(dbPath), wal: hash(`${dbPath}-wal`) };
    const server = startServer(["run", "--data-dir", dataDir]);
    expect((await exitOf(server)).code).toBe(5);
    expect({ db: hash(dbPath), wal: hash(`${dbPath}-wal`) }).toEqual(before);
    db.close();
  });

  test("a SQLite database of another program gives code 7 and is unchanged", async () => {
    mkdirSync(dataDir, { mode: 0o700 });
    withDatabase(dbPath, (db) => db.exec("CREATE TABLE theirs (id INTEGER PRIMARY KEY)"));
    const before = hash(dbPath);
    const server = startServer(["run", "--data-dir", dataDir]);
    expect((await exitOf(server)).code).toBe(7);
    expect(server.stderr()).toContain(`${dbPath} is not a Whaleshark database`);
    expect(server.stderr()).toContain("There is no backup.");
    expect(hash(dbPath)).toBe(before);
    expect(existsSync(join(dataDir, "server.sock"))).toBe(false);
  });

  test("a file of random bytes gives code 7 and is unchanged", async () => {
    mkdirSync(dataDir, { mode: 0o700 });
    writeFileSync(dbPath, randomBytes(8192), { mode: 0o600 });
    const before = hash(dbPath);
    const server = startServer(["run", "--data-dir", dataDir]);
    expect((await exitOf(server)).code).toBe(7);
    expect(server.stderr()).toContain(dbPath);
    expect(hash(dbPath)).toBe(before);
  });

  test("a log with no database beside it gives code 7, and nothing is created", async () => {
    mkdirSync(dataDir, { mode: 0o700 });
    writeFileSync(`${dbPath}-wal`, "", { mode: 0o600 });
    const server = startServer(["run", "--data-dir", dataDir]);
    expect((await exitOf(server)).code).toBe(7);
    expect(server.stderr()).toContain(`${dbPath}-wal`);
    expect(readdirSync(dataDir)).toEqual(["server.db-wal"]);
    expect(readFileSync(`${dbPath}-wal`)).toHaveLength(0);
  });

  test("the newest backup is named when the database is refused as not ours", async () => {
    mkdirSync(join(dataDir, "backups"), { recursive: true, mode: 0o700 });
    writeFileSync(join(backups, "server-v1-20200101T000000Z.db"), "old");
    writeFileSync(join(backups, "server-v1-20200102T000000Z.db"), "newer");
    writeFileSync(dbPath, randomBytes(8192), { mode: 0o600 });
    const server = startServer(["run", "--data-dir", dataDir]);
    expect((await exitOf(server)).code).toBe(7);
    expect(server.stderr()).toContain(
      `The newest backup is ${join(backups, "server-v1-20200102T000000Z.db")}`,
    );
  });
});

describe("interrupted migrations", () => {
  test("a server killed during a migration leaves the old version, and the next start runs it again", async () => {
    makeDatabase(1);
    const killed = startTestServer("waiting", ["run", "--data-dir", dataDir]);
    await killed.waitForLog(/^Test migration 2 started$/m);
    killed.child.kill("SIGKILL");
    await exitOf(killed);
    expect(versionOf(dbPath)).toBe(1);
    expect(tableNames(dbPath)).toEqual(["notes"]);
    withDatabase(dbPath, (db) =>
      expect(db.prepare("PRAGMA quick_check").all()).toEqual([{ quick_check: "ok" }]),
    );
    writeFileSync(releaseFile(dataDir), "");
    const next = await startListeningWith("waiting");
    expect(versionOf(dbPath)).toBe(2);
    expect(tableNames(dbPath)).toEqual(["notes", "waited"]);
    await stop(next);
  });

  test("while a migration runs no client can connect and a second server exits with 3", async () => {
    makeDatabase(1);
    const server = startTestServer("waiting", ["run", "--data-dir", dataDir]);
    await server.waitForLog(/^Test migration 2 started$/m);
    expect(await connectionError(join(dataDir, "server.sock"))).toBe("ENOENT");
    const second = startServer(["run", "--data-dir", dataDir]);
    expect((await exitOf(second)).code).toBe(3);
    expect(second.stderr()).not.toMatch(/Opened the database/);
    writeFileSync(releaseFile(dataDir), "");
    await server.waitForLog(/^Listening on /m);
    await stop(server);
  });

  test("SIGTERM during a migration waits for it to commit, then exits with 0 without listening", async () => {
    makeDatabase(1);
    const server = startTestServer("waiting", ["run", "--data-dir", dataDir]);
    await server.waitForLog(/^Test migration 2 started$/m);
    server.child.kill("SIGTERM");
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(server.child.exitCode).toBeNull();
    writeFileSync(releaseFile(dataDir), "");
    expect((await exitOf(server)).code).toBe(0);
    expect(server.stderr()).toContain("Migrated the database");
    expect(server.stderr()).not.toMatch(/Listening on/);
    expect(existsSync(join(dataDir, "server.sock"))).toBe(false);
    expect(existsSync(`${dbPath}-wal`)).toBe(false);
    expect(versionOf(dbPath)).toBe(2);
  });
});

describe("backups", () => {
  test("a leftover temporary backup is removed, and a file that only looks like one is kept", async () => {
    makeDatabase(1);
    mkdirSync(backups, { mode: 0o700 });
    const leftover = join(backups, "server-v1-20200101T000000Z.db.partial");
    const lookalike = join(backups, "my-server.db.partial");
    writeFileSync(leftover, "half");
    writeFileSync(lookalike, "mine");
    const server = await startListeningWith("three");
    expect(existsSync(leftover)).toBe(false);
    expect(readFileSync(lookalike, "utf8")).toBe("mine");
    expect(server.stderr()).toContain(`Removed the unfinished backup ${leftover}`);
    await stop(server);
  });

  test.skipIf(isRoot)(
    "a backups folder that cannot be written gives code 4 and changes nothing",
    async () => {
      makeDatabase(1);
      mkdirSync(backups, { mode: 0o700 });
      chmodSync(backups, 0o500);
      const server = startTestServer("three", ["run", "--data-dir", dataDir]);
      expect((await exitOf(server)).code).toBe(4);
      expect(server.stderr()).toMatch(/permission denied \(EACCES\)/);
      expect(readdirSync(backups)).toEqual([]);
      expect(versionOf(dbPath)).toBe(1);
    },
  );

  test("only the three newest backups are kept, and other files are left alone", async () => {
    makeDatabase(1);
    mkdirSync(backups, { mode: 0o700 });
    const old = [1, 2, 3, 4].map((day) => `server-v1-2020010${day}T000000Z.db`);
    for (const name of old) writeFileSync(join(backups, name), "old backup");
    writeFileSync(join(backups, "notes.txt"), "mine");
    mkdirSync(join(backups, "server-v1-20190101T000000Z.db"));
    const server = await startListeningWith("three");
    const names = readdirSync(backups).sort();
    const written = names.filter(
      (name) => backupName.test(name) && !old.includes(name) && !name.startsWith("server-v1-2019"),
    );
    expect(written).toHaveLength(1);
    expect(names).toEqual(
      [
        "notes.txt",
        "server-v1-20190101T000000Z.db",
        "server-v1-20200103T000000Z.db",
        "server-v1-20200104T000000Z.db",
        ...written,
      ].sort(),
    );
    expect(server.stderr()).toContain(`Removed the old backup ${join(backups, old[0] as string)}`);
    await stop(server);
  });

  test("a stop signal during a backup abandons it and exits with 0 before migrating", async () => {
    makeDatabase(1);
    // A database large enough that its backup takes many steps.
    withDatabase(dbPath, (db) =>
      db.exec(`
        CREATE TABLE bulk (data BLOB);
        WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 40000)
        INSERT INTO bulk SELECT randomblob(3000) FROM n;
      `),
    );
    const server = startTestServer("three", ["run", "--data-dir", dataDir]);
    await server.waitForLog(/^Backing up the database/m);
    server.child.kill("SIGTERM");
    expect((await exitOf(server)).code).toBe(0);
    expect(server.stderr()).toMatch(/Abandoned the backup/);
    expect(server.stderr()).not.toMatch(/Running migration|Listening on/);
    expect(readdirSync(backups)).toEqual([]);
    expect(versionOf(dbPath)).toBe(1);
  });
});

describe("database files", () => {
  test("a database open to the group and others becomes 0600, and the change is logged", async () => {
    makeDatabase(1);
    chmodSync(dbPath, 0o644);
    const server = await startListening(dataDir);
    expect(mode(dbPath)).toBe(0o600);
    expect(server.stderr()).toContain(`Changed ${dbPath} from mode 0644 to 0600`);
    await stop(server);
  });

  test.skipIf(isRoot)(
    "a database the user cannot write gives code 4 and keeps its mode",
    async () => {
      makeDatabase(1);
      chmodSync(dbPath, 0o400);
      const server = startServer(["run", "--data-dir", dataDir]);
      expect((await exitOf(server)).code).toBe(4);
      expect(server.stderr()).toContain(dbPath);
      expect(mode(dbPath)).toBe(0o400);
    },
  );

  test("a symbolic link at the database path gives code 4 and is left alone", async () => {
    mkdirSync(dataDir, { mode: 0o700 });
    const target = join(root, "elsewhere.db");
    writeFileSync(target, "", { mode: 0o600 });
    symlinkSync(target, dbPath);
    const server = startServer(["run", "--data-dir", dataDir]);
    expect((await exitOf(server)).code).toBe(4);
    expect(server.stderr()).toContain(`${dbPath} is a symbolic link`);
    expect(lstatSync(dbPath).isSymbolicLink()).toBe(true);
    expect(readlinkSync(dbPath)).toBe(target);
  });

  test("a folder at the database path gives code 4 and is left alone", async () => {
    mkdirSync(dbPath, { recursive: true, mode: 0o700 });
    const server = startServer(["run", "--data-dir", dataDir]);
    expect((await exitOf(server)).code).toBe(4);
    expect(server.stderr()).toContain(`${dbPath} is not a regular file`);
    expect(statSync(dbPath).isDirectory()).toBe(true);
  });

  test.skipIf(isRoot)("a data folder that cannot be written gives code 4", async () => {
    mkdirSync(dataDir, { mode: 0o500 });
    chmodSync(dataDir, 0o500);
    const server = startServer(["run", "--data-dir", dataDir]);
    expect((await exitOf(server)).code).toBe(4);
    expect(server.stderr()).toContain(dbPath);
    expect(readdirSync(dataDir)).toEqual([]);
  });

  test("a database another program keeps locked gives code 4 after the busy timeout", async () => {
    makeDatabase(1);
    const other = new DatabaseSync(dbPath);
    other.exec("BEGIN IMMEDIATE; INSERT INTO notes (text) VALUES ('uncommitted')");
    try {
      const server = startTestServer("three", ["run", "--data-dir", dataDir]);
      expect((await exitOf(server, 20_000)).code).toBe(4);
      expect(server.stderr()).toMatch(/locked by another program/);
    } finally {
      other.exec("ROLLBACK");
      other.close();
    }
    expect(versionOf(dbPath)).toBe(1);
  });
});

describe("stop", () => {
  test("a clean stop leaves no -wal or -shm file and a sound database", async () => {
    const server = await startListening(dataDir);
    await stop(server);
    expect(existsSync(`${dbPath}-wal`)).toBe(false);
    expect(existsSync(`${dbPath}-shm`)).toBe(false);
    withDatabase(dbPath, (db) =>
      expect(db.prepare("PRAGMA quick_check").all()).toEqual([{ quick_check: "ok" }]),
    );
  });

  test("after a SIGKILL while listening, the next start finds version 1 and takes no backup", async () => {
    const killed = await startListening(dataDir);
    killed.child.kill("SIGKILL");
    await exitOf(killed);
    const next = await startListening(dataDir);
    expect(next.stderr()).toContain(`Opened the database ${dbPath}, at version 1`);
    expect(next.stderr()).not.toMatch(/Backing up|Running migration/);
    expect(existsSync(backups)).toBe(false);
    await stop(next);
  });
});

import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { readMigration } from "./backup.ts";
import { applicationId } from "./database.ts";
import { latestVersion, migrations, type Migration } from "./migrations.ts";
import { ExitError } from "./exit.ts";
import { withPrivateFiles } from "./private-files.ts";
import { damagedDatabaseFailure, openStorage } from "./storage.ts";
import { releaseFile, testSetups } from "./test-setups.ts";
import {
  killStartedServers,
  ping,
  connectClient,
  RawClient,
  removeIsolatedEnvironment,
  startListening,
  startProcess,
  startServer,
  startTestServer,
  temporaryFolder,
  withTimeout,
  type ServerProcess,
} from "./test-support.ts";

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
const latest = latestVersion(migrations);

async function exitOf(server: ServerProcess, ms = 15_000) {
  return withTimeout(server.exited, ms, "the server to exit");
}

async function stop(server: ServerProcess) {
  server.child.kill("SIGTERM");
  expect((await exitOf(server)).code).toBe(0);
}

async function startListeningWith(list: string): Promise<ServerProcess> {
  const server = startTestServer(list, ["run", "--data-dir", dataDir]);
  await server.waitForLog(/^Listening on /m);
  return server;
}

interface Opened {
  code: number;
  stopped?: boolean;
  log: string;
}

async function openWith(
  setup: string,
  stopRequested: (log: string) => boolean = () => false,
): Promise<Opened> {
  const list: readonly Migration[] = testSetups[setup]!.migrations;
  let written = "";
  const spy = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    written += String(chunk);
    return true;
  });
  try {
    const storage = await openStorage({
      dataDir,
      uid: process.getuid!(),
      migrations: list,
      stopRequested: () => stopRequested(written),
    });
    storage.db.close();
    return { code: 0, stopped: storage.stopped, log: written };
  } catch (error) {
    if (!(error instanceof ExitError)) throw error;
    return { code: error.exitCode, log: `${written}${error.message}\n` };
  } finally {
    spy.mockRestore();
  }
}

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
  return connectClient(path).then(
    (socket) => {
      socket.destroy();
      return undefined;
    },
    (error: unknown) => (error as NodeJS.ErrnoException).code,
  );
}

describe("a new database", () => {
  test("is created 0600 at the latest version with WAL before the server listens, stops clean, and later starts, after a SIGKILL too, take no backup and run no migration", async () => {
    const server = await startListening(dataDir);
    expect(mode(dbPath)).toBe(0o600);
    withDatabase(dbPath, (db) => {
      expect(pragma(db, "application_id")).toBe(applicationId);
      expect(pragma(db, "user_version")).toBe(latest);
      expect(pragma(db, "journal_mode")).toBe("wal");
    });
    expect(existsSync(backups)).toBe(false);
    const log = server.stderr();
    expect(log).toContain(`Opened the new database ${dbPath}, at version 0`);
    expect(log.indexOf("Running migration 1")).toBeLessThan(log.indexOf("Listening on"));
    await stop(server);
    expect(existsSync(`${dbPath}-wal`)).toBe(false);
    expect(existsSync(`${dbPath}-shm`)).toBe(false);
    withDatabase(dbPath, (db) =>
      expect(db.prepare("PRAGMA quick_check").all()).toEqual([{ quick_check: "ok" }]),
    );

    const killed = await startListening(dataDir);
    killed.child.kill("SIGKILL");
    await exitOf(killed);
    const next = await startListening(dataDir);
    for (const later of [killed, next]) {
      expect(later.stderr()).toContain(`Opened the database ${dbPath}, at version ${latest}`);
      expect(later.stderr()).not.toMatch(/Backing up|Running migration/);
    }
    expect(existsSync(backups)).toBe(false);
    await stop(next);
  });

  test("a zero-byte database, as a crash right after creating it leaves, is put aside for a new one", async () => {
    mkdirSync(dataDir, { mode: 0o700 });
    writeFileSync(dbPath, "", { mode: 0o600 });
    const { code, log } = await openWith("three");
    expect(code).toBe(0);
    expect(versionOf(dbPath)).toBe(3);
    expect(existsSync(backups)).toBe(false);
    const aside = readdirSync(dataDir).filter((name) => name.startsWith("server.db.empty-"));
    expect(aside).toEqual([expect.stringMatching(/^server\.db\.empty-\d{8}T\d{6}Z$/)]);
    expect(log).toContain(`so it is now ${join(dataDir, aside[0] as string)}`);
  });

  test("a database that was emptied is refused, with the newest backup, and left alone", async () => {
    mkdirSync(backups, { recursive: true, mode: 0o700 });
    writeFileSync(dbPath, "", { mode: 0o600 });
    const backup = join(backups, "server-v2-20260101T120000Z.db");
    writeFileSync(backup, "");
    const files = readdirSync(dataDir);
    const { code, log } = await openWith("three");
    expect(code).toBe(7);
    expect(log).toContain(`The newest backup is ${backup}.`);
    expect(statSync(dbPath).size).toBe(0);
    expect(readdirSync(dataDir)).toEqual(expect.arrayContaining(files));
    expect(readdirSync(dataDir).join()).not.toContain("empty");
  });

  test("a database that was emptied under its log is refused, and the log is left alone", async () => {
    mkdirSync(dataDir, { mode: 0o700 });
    writeFileSync(dbPath, "", { mode: 0o600 });
    writeFileSync(`${dbPath}-wal`, "the last changes", { mode: 0o600 });
    const { code, log } = await openWith("three");
    expect(code).toBe(7);
    expect(log).toContain("There is no backup.");
    expect(readFileSync(`${dbPath}-wal`, "utf8")).toBe("the last changes");
  });
});

describe("a migrating start", () => {
  test("backs up a database at version 1 and brings it to version 3", async () => {
    makeDatabase(1);
    const { code, log } = await openWith("three");
    expect(code).toBe(0);
    expect(versionOf(dbPath)).toBe(3);
    expect(tableNames(dbPath)).toEqual(["notes", "three", "two"]);
    expect(mode(backups)).toBe(0o700);
    const names = readdirSync(backups);
    expect(names).toHaveLength(1);
    const [name] = names as [string];
    expect(name).toMatch(backupName);
    expect(readMigration(dataDir)).toMatchObject({ backup: name, from: 1, to: 3 });
    const copy = join(backups, name);
    expect(mode(copy)).toBe(0o600);
    expect(existsSync(`${copy}-wal`)).toBe(false);
    expect(existsSync(`${copy}-shm`)).toBe(false);
    withDatabase(copy, (db) => {
      expect(pragma(db, "journal_mode")).toBe("delete");
      expect(db.prepare("PRAGMA integrity_check").all()).toEqual([{ integrity_check: "ok" }]);
      expect(pragma(db, "application_id")).toBe(applicationId);
      expect(pragma(db, "user_version")).toBe(1);
      expect(db.prepare("SELECT text FROM notes").all()).toEqual([{ text: "version 1 data" }]);
    });
    expect(log).toContain(`Backing up the database to ${copy}`);
    expect(log).toContain(`Backed up the database to ${copy}`);
    expect(log).toContain("Running migration 2");
    expect(log).toContain("Running migration 3");
    expect(log).toContain(`Migrated the database ${dbPath} from version 1 to version 3`);
    expect(log.indexOf("Backed up")).toBeLessThan(log.indexOf("Running migration 2"));
  });

  test("a new database forgets the change that an earlier one went through", async () => {
    makeDatabase(1);
    expect((await openWith("three")).code).toBe(0);
    rmSync(dbPath);
    expect((await openWith("three")).code).toBe(0);
    expect(readMigration(dataDir)).toBeUndefined();
  });

  test("runs every pending migration in one transaction: one that throws leaves the old version", async () => {
    makeDatabase(1);
    const failing = await openWith("four-failing");
    expect(failing.code).toBe(6);
    expect(failing.log).toMatch(/Migration 3 \(.*\) failed: Error: Test migration 3 fails/);
    expect(failing.log).toMatch(/left at version 1/);
    expect(versionOf(dbPath)).toBe(1);
    expect(tableNames(dbPath)).toEqual(["notes"]);
    expect(readdirSync(backups)).toHaveLength(1);

    expect((await openWith("four")).code).toBe(0);
    expect(versionOf(dbPath)).toBe(4);
    expect(tableNames(dbPath)).toEqual(["four", "notes", "three", "two"]);
  });

  test("a migration that leaves a row breaking a foreign key fails and changes nothing", async () => {
    makeDatabase(1);
    const { code, log } = await openWith("foreign-key");
    expect(code).toBe(6);
    expect(log).toMatch(/foreign key check/);
    expect(versionOf(dbPath)).toBe(1);
    expect(tableNames(dbPath)).toEqual(["notes"]);
  });
});

describe("a damaged database while running", () => {
  test("a method that finds it ends the server with code 7 and the stack", async () => {
    const server = startTestServer("damaged-ping", ["run", "--data-dir", dataDir]);
    await server.waitForLog(/^Listening on /m);
    const client = await RawClient.connect(join(dataDir, "server.sock"));
    client.hello();
    client.write(ping(1));
    expect((await exitOf(server)).code).toBe(7);
    expect(server.stderr()).toContain(`The database ${dbPath} is damaged. There is no backup.`);
    expect(server.stderr()).toMatch(/file is not a database\n\s+at /);
    expect(server.stderr()).toContain("Exiting with code 7");
    expect(client.messages.some((message) => message.type === "reply")).toBe(false);
    client.destroy();
  });
});

describe("refused databases", () => {
  test("a database a newer server wrote ends the server with code 5 and is left alone", async () => {
    makeDatabase(99);
    const before = hash(dbPath);
    const server = startServer(["run", "--data-dir", dataDir]);
    expect((await exitOf(server)).code).toBe(5);
    expect(server.stderr()).toMatch(/version 99/);
    expect(server.stderr()).toContain(`versions up to ${latest},`);
    expect(server.stderr()).toContain("Exiting with code 5");
    expect(hash(dbPath)).toBe(before);
    // SQLite's log, made while the server read the database, is removed as it closes it.
    expect(readdirSync(dataDir)).toEqual(["server.db"]);
  });

  test("a database a newer server left with a log beside it keeps the database and its log", async () => {
    makeDatabase(99);
    const writer = startProcess([
      "--input-type=module",
      "-e",
      `import { DatabaseSync } from "node:sqlite";
      const db = new DatabaseSync(${JSON.stringify(dbPath)});
      db.exec("INSERT INTO notes (text) VALUES ('in the log')");
      process.kill(process.pid, "SIGKILL");`,
    ]);
    await exitOf(writer);
    const before = { db: hash(dbPath), wal: hash(`${dbPath}-wal`) };
    expect(readFileSync(`${dbPath}-wal`).length).toBeGreaterThan(0);
    expect((await openWith("three")).code).toBe(5);
    expect({ db: hash(dbPath), wal: hash(`${dbPath}-wal`) }).toEqual(before);
    // The server does not close a database that had a log beside it, so SQLite does not move the
    // log into the file. Its shared-memory index, -shm, is rebuilt as SQLite reads, and stays.
    expect(readdirSync(dataDir).sort()).toEqual(["server.db", "server.db-shm", "server.db-wal"]);
  });

  test("a SQLite database of another program gives code 7 and is unchanged", async () => {
    mkdirSync(dataDir, { mode: 0o700 });
    withDatabase(dbPath, (db) => db.exec("CREATE TABLE theirs (id INTEGER PRIMARY KEY)"));
    const before = hash(dbPath);
    const { code, log } = await openWith("three");
    expect(code).toBe(7);
    expect(log).toContain(`${dbPath} is not a Whaleshark database`);
    expect(log).toContain("There is no backup.");
    expect(hash(dbPath)).toBe(before);
    expect(readdirSync(dataDir)).toEqual(["server.db"]);
  });

  test("a file of random bytes gives code 7, is unchanged, and the newest backup is named", async () => {
    mkdirSync(join(dataDir, "backups"), { recursive: true, mode: 0o700 });
    writeFileSync(join(backups, "server-v1-20200101T000000Z.db"), "old");
    writeFileSync(join(backups, "server-v1-20200102T000000Z.db"), "newer");
    writeFileSync(dbPath, randomBytes(8192), { mode: 0o600 });
    const before = hash(dbPath);
    const { code, log } = await openWith("three");
    expect(code).toBe(7);
    expect(log).toContain(dbPath);
    expect(log).toContain(`The newest backup is ${join(backups, "server-v1-20200102T000000Z.db")}`);
    expect(hash(dbPath)).toBe(before);
    expect(readdirSync(dataDir).sort()).toEqual(["backups", "server.db"]);
  });

  test("a log and its index with no database beside them give code 7 and are unchanged", async () => {
    mkdirSync(dataDir, { mode: 0o700 });
    writeFileSync(`${dbPath}-wal`, randomBytes(4096), { mode: 0o600 });
    writeFileSync(`${dbPath}-shm`, randomBytes(32768), { mode: 0o600 });
    const before = { wal: hash(`${dbPath}-wal`), shm: hash(`${dbPath}-shm`) };
    const { code, log } = await openWith("three");
    expect(code).toBe(7);
    expect(log).toContain(`${dbPath}-wal and ${dbPath}-shm`);
    expect(readdirSync(dataDir).sort()).toEqual(["server.db-shm", "server.db-wal"]);
    expect({ wal: hash(`${dbPath}-wal`), shm: hash(`${dbPath}-shm`) }).toEqual(before);
  });

  test("a damaged database that is behind gives code 7 when its backup fails its check", async () => {
    makeDatabase(1);
    withDatabase(dbPath, (db) =>
      db.exec(`
        CREATE TABLE bulk (data BLOB);
        WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 200)
        INSERT INTO bulk SELECT randomblob(1000) FROM n;
      `),
    );
    const bytes = readFileSync(dbPath);
    randomBytes(4096).copy(bytes, 20 * 4096);
    writeFileSync(dbPath, bytes);
    const before = hash(dbPath);
    const { code, log } = await openWith("three");
    expect(code).toBe(7);
    expect(log).toMatch(/fails its own quick check, so it is damaged/);
    expect(hash(dbPath)).toBe(before);
    expect(readdirSync(backups)).toEqual([]);
    // A damaged database is not closed, so SQLite leaves the empty log and the index it made.
    expect(readdirSync(dataDir).sort()).toEqual([
      "backups",
      "server.db",
      "server.db-shm",
      "server.db-wal",
    ]);
    expect(readFileSync(`${dbPath}-wal`)).toHaveLength(0);
  });
});

describe("interrupted migrations", () => {
  test("while a migration runs no client can connect and a second server exits with 3; killed, it leaves the old version, and the next start runs it again", async () => {
    makeDatabase(1);
    const killed = startTestServer("waiting", ["run", "--data-dir", dataDir]);
    await killed.waitForLog(/^Test migration 2 started$/m);
    expect(await connectionError(join(dataDir, "server.sock"))).toBe("ENOENT");
    const second = startServer(["run", "--data-dir", dataDir]);
    expect((await exitOf(second)).code).toBe(3);
    expect(second.stderr()).not.toMatch(/Opened the database/);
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
  test("of four backups of earlier versions the three newest stay, a leftover temporary backup is removed, and other files are left alone", async () => {
    makeDatabase(5);
    mkdirSync(backups, { mode: 0o700 });
    const old = [1, 2, 3, 4].map((version) => `server-v${version}-2020010${version}T000000Z.db`);
    for (const name of old) writeFileSync(join(backups, name), "old backup");
    const leftover = join(backups, "server-v1-20200101T000000Z.db.partial");
    writeFileSync(leftover, "half");
    writeFileSync(join(backups, "my-server.db.partial"), "mine");
    writeFileSync(join(backups, "notes.txt"), "mine");
    mkdirSync(join(backups, "server-v1-20190101T000000Z.db"));
    const { code, log } = await openWith("six");
    expect(code).toBe(0);
    expect(versionOf(dbPath)).toBe(6);
    const names = readdirSync(backups).sort();
    const written = names.filter((name) => /^server-v5-\d{8}T\d{6}Z\.db$/.test(name));
    expect(written).toHaveLength(1);
    expect(names).toEqual(
      [
        "my-server.db.partial",
        "notes.txt",
        "server-v1-20190101T000000Z.db",
        "server-v3-20200103T000000Z.db",
        "server-v4-20200104T000000Z.db",
        ...written,
      ].sort(),
    );
    expect(log).toContain(`Removed the unfinished backup ${leftover}`);
    expect(log).toContain(`Removed the old backup ${join(backups, old[0] as string)}`);
    expect(log).toContain(`Removed the old backup ${join(backups, old[1] as string)}`);
  });

  test.skipIf(isRoot)(
    "a backups folder that cannot be written gives code 4 and changes nothing",
    async () => {
      makeDatabase(1);
      mkdirSync(backups, { mode: 0o700 });
      chmodSync(backups, 0o500);
      const { code, log } = await openWith("three");
      expect(code).toBe(4);
      expect(log).toMatch(/permission denied \(EACCES\)/);
      chmodSync(backups, 0o700);
      expect(readdirSync(backups)).toEqual([]);
      expect(versionOf(dbPath)).toBe(1);
    },
  );

  test("starts that fail after their backup keep one backup of their version and the earlier ones", async () => {
    makeDatabase(3);
    mkdirSync(backups, { mode: 0o700 });
    const earlier = ["server-v1-20200101T000000Z.db", "server-v2-20200102T000000Z.db"];
    for (const name of earlier) writeFileSync(join(backups, name), "earlier backup");
    const taken: string[] = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      const { code, log } = await openWith("six-failing");
      expect(code).toBe(6);
      taken.push(/^Backed up the database to (.*)$/m.exec(log)?.[1] ?? "");
    }
    expect(new Set(taken).size).toBe(2);
    expect(readdirSync(backups).sort()).toEqual(
      [...earlier, taken[1]?.slice(backups.length + 1)].sort(),
    );
    expect(versionOf(dbPath)).toBe(3);
  });

  test("a stop signal during a backup abandons it before migrating", async () => {
    makeDatabase(1);
    withDatabase(dbPath, (db) =>
      db.exec(`
        CREATE TABLE bulk (data BLOB);
        WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 400)
        INSERT INTO bulk SELECT randomblob(3000) FROM n;
      `),
    );
    const { code, stopped, log } = await openWith("three", (written) =>
      written.includes("Backing up the database"),
    );
    expect({ code, stopped }).toEqual({ code: 0, stopped: true });
    expect(log).toMatch(/Abandoned the backup/);
    expect(log).not.toMatch(/Running migration/);
    expect(readdirSync(backups)).toEqual([]);
    expect(versionOf(dbPath)).toBe(1);
  });
});

describe("database files", () => {
  test("a database open to the group and others becomes 0600, and the change is logged", async () => {
    makeDatabase(1);
    chmodSync(dbPath, 0o644);
    const { code, log } = await openWith("three");
    expect(code).toBe(0);
    expect(mode(dbPath)).toBe(0o600);
    expect(log).toContain(`Changed ${dbPath} from mode 0644 to 0600`);
  });

  test.skipIf(isRoot)(
    "a database the user cannot write gives code 4 and keeps its mode",
    async () => {
      makeDatabase(1);
      chmodSync(dbPath, 0o400);
      const { code, log } = await openWith("three");
      expect(code).toBe(4);
      expect(log).toContain(dbPath);
      expect(mode(dbPath)).toBe(0o400);
    },
  );

  test("a symbolic link or a folder at the database path gives code 4 and is left alone", async () => {
    mkdirSync(dataDir, { mode: 0o700 });
    const target = join(root, "elsewhere.db");
    writeFileSync(target, "", { mode: 0o600 });
    symlinkSync(target, dbPath);
    const link = await openWith("three");
    expect(link.code).toBe(4);
    expect(link.log).toContain(`${dbPath} is a symbolic link`);
    expect(lstatSync(dbPath).isSymbolicLink()).toBe(true);
    expect(readlinkSync(dbPath)).toBe(target);

    rmSync(dbPath);
    mkdirSync(dbPath, { mode: 0o700 });
    const folder = await openWith("three");
    expect(folder.code).toBe(4);
    expect(folder.log).toContain(`${dbPath} is not a regular file`);
    expect(statSync(dbPath).isDirectory()).toBe(true);
  });
});

describe("Windows storage", () => {
  const identity = { kind: "windows", sid: "S-1-5-21-1001" } as const;
  const open = (list = migrations) =>
    openStorage({
      dataDir,
      identity,
      migrations: list,
      stopRequested: () => false,
    });
  test("creates a WAL database, reopens with sidecars and backs up before upgrading", async () => {
    mkdirSync(dataDir);
    const first = await open(migrations.slice(0, 1));
    try {
      expect(first.db.prepare("PRAGMA journal_mode").get()?.journal_mode).toBe("wal");
      expect(existsSync(dbPath + "-wal")).toBe(true);
      expect(existsSync(dbPath + "-shm")).toBe(true);
      const other = await open(migrations.slice(0, 1));
      other.db.close();
    } finally {
      first.db.close();
    }
    chmodSync(dbPath, 0o666);
    const upgraded = await open();
    try {
      expect(statSync(dbPath).mode & 0o777).toBe(0o666);
      expect(upgraded.db.prepare("PRAGMA user_version").get()?.user_version).toBe(
        latestVersion(migrations),
      );
      const migration = readMigration(dataDir)!;
      expect(migration).toMatchObject({ from: 1, to: latestVersion(migrations) });
      withDatabase(join(backups, migration.backup), (copy) => {
        expect(copy.prepare("PRAGMA integrity_check").get()?.integrity_check).toBe("ok");
        expect(copy.prepare("PRAGMA user_version").get()?.user_version).toBe(1);
      });
    } finally {
      upgraded.db.close();
    }
  });
  test("damage reported after storage opens still names the migration backup outside its folder scope", async () => {
    makeDatabase(1);
    const list = migrations.slice(0, 2);
    (await open(list)).db.close();
    const [backup] = readdirSync(backups);
    expect(backup).toMatch(backupName);
    (await open(list)).db.close();

    const other = join(root, "other");
    mkdirSync(other);
    const corrupt = Object.assign(new Error("corrupt"), { code: "ERR_SQLITE_ERROR", errcode: 11 });
    const failure = withPrivateFiles({ path: other, identity }, () =>
      damagedDatabaseFailure(corrupt),
    );
    expect(failure?.exitCode).toBe(7);
    expect(failure?.message).toContain(`The newest backup is ${join(backups, backup!)}.`);
  });
  test.each(["", "-wal", "-shm"])(
    "refuses a link at server.db%s before opening SQLite",
    async (suffix) => {
      mkdirSync(dataDir);
      const target = join(root, "outside");
      writeFileSync(target, "unchanged");
      symlinkSync(target, dbPath + suffix);
      await expect(open()).rejects.toMatchObject({ exitCode: 4 });
      expect(readFileSync(target, "utf8")).toBe("unchanged");
      expect(lstatSync(dbPath + suffix).isSymbolicLink()).toBe(true);
    },
  );
  test("leaves an earlier schema and an unsafe migration record untouched", async () => {
    mkdirSync(dataDir);
    (await open(migrations.slice(0, 1))).db.close();
    const target = join(root, "outside");
    writeFileSync(target, "unchanged");
    const partial = join(dataDir, "last-migration.json.partial");
    symlinkSync(target, partial);
    await expect(open()).rejects.toMatchObject({ exitCode: 4 });
    expect(readFileSync(target, "utf8")).toBe("unchanged");
    expect(lstatSync(partial).isSymbolicLink()).toBe(true);
    expect(versionOf(dbPath)).toBe(1);
  });
  test("refuses an orphan log without making a replacement database", async () => {
    mkdirSync(dataDir);
    writeFileSync(dbPath + "-wal", "keep");
    await expect(open()).rejects.toMatchObject({ exitCode: 7 });
    expect(existsSync(dbPath)).toBe(false);
    expect(readFileSync(dbPath + "-wal", "utf8")).toBe("keep");
  });
});

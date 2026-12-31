import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import type { Server } from "node:net";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { backupName, recordMigration } from "./backup.ts";
import { makeBundle, setUpFakeService, type FakeService } from "./bundle/test-bundle.ts";
import { applicationId } from "./database.ts";
import { exitCode } from "./exit.ts";
import { standIn } from "../../../packages/local-server/src/test-system.ts";
import { acquireLock } from "./lock.ts";
import { runMigrations } from "./migrate.ts";
import { migrations } from "./migrations.ts";
import { defaultDataDir } from "./paths.ts";
import { runRollback, type RollbackOptions, type RollbackStep } from "./rollback.ts";
import { Conversations } from "./search/conversations.ts";
import { SearchIndex, searchFileName } from "./search/index-file.ts";
import { Searcher } from "./search/searcher.ts";
import { programDir, unitPath } from "./service.ts";
import { temporaryFolder, withTimeout } from "./test-support.ts";

vi.setConfig({ testTimeout: 30_000 });

const unit = "whaleshark-server.service";
const now = new Date("2026-03-04T05:06:07Z");
const migrationRecord = "last-migration.json";
const keptName = "server.db.rolled-back-20260304T050607Z";

let root: string;
let removeRoot: () => Promise<void>;
let fake: FakeService;

beforeEach(async () => {
  ({ path: root, remove: removeRoot } = await temporaryFolder());
  fake = setUpFakeService(root);
});

afterEach(async () => {
  await removeRoot();
});

function program(): string {
  return programDir(fake.context);
}

function dataDir(): string {
  return defaultDataDir(fake.context.home);
}

function dbPath(): string {
  return join(dataDir(), "server.db");
}

function backups(): string {
  return join(dataDir(), "backups");
}

function addVersion(version: string, database: number | undefined): void {
  mkdirSync(program(), { recursive: true, mode: 0o700 });
  chmodSync(program(), 0o700);
  makeBundle(join(program(), version), { version, database });
}

function pointCurrent(version: string): void {
  const link = join(program(), "current");
  if (readlinkOrUndefined(link) !== undefined) unlinkSync(link);
  symlinkSync(version, link);
}

function readlinkOrUndefined(path: string): string | undefined {
  try {
    return readlinkSync(path);
  } catch {
    return undefined;
  }
}

function current(): string {
  return readlinkSync(join(program(), "current"));
}

function entry(): string {
  return join(program(), "current", "lib", "main.js");
}

function installUnit(): void {
  mkdirSync(dirname(unitPath(fake.context)), { recursive: true });
  writeFileSync(unitPath(fake.context), "[Unit]\n");
}

function makeDatabase(path: string, version: number, marker: string, wal = false): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  if (wal) db.exec("PRAGMA journal_mode = WAL");
  db.exec(`PRAGMA application_id = ${applicationId}`);
  db.exec("CREATE TABLE marker (text TEXT)");
  db.exec("BEGIN");
  for (let row = 0; row < 200; row++) {
    db.prepare("INSERT INTO marker VALUES (?)").run(row === 0 ? marker : "x".repeat(200));
  }
  db.exec("COMMIT");
  db.exec(`PRAGMA user_version = ${version}`);
  db.close();
}

/** Reads a copy, so that SQLite creates no file beside the database itself. */
function markerOf(path: string): string {
  const copy = join(root, "marker-copy.db");
  copyFileSync(path, copy);
  const db = new DatabaseSync(copy, { readOnly: true });
  try {
    return String(db.prepare("SELECT text FROM marker LIMIT 1").get()?.text);
  } finally {
    db.close();
    rmSync(`${copy}`, { force: true });
    rmSync(`${copy}-wal`, { force: true });
    rmSync(`${copy}-shm`, { force: true });
  }
}

function makeUncleanDatabase(path: string, version: number, marker: string): void {
  const live = join(root, "live", "server.db");
  makeDatabase(live, version, marker, true);
  const db = new DatabaseSync(live);
  db.exec("PRAGMA wal_autocheckpoint = 0");
  db.exec("CREATE TABLE late (text TEXT)");
  db.exec("INSERT INTO late VALUES ('late')");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  copyFileSync(live, path);
  copyFileSync(`${live}-wal`, `${path}-wal`);
  db.close();
  rmSync(dirname(live), { recursive: true, force: true });
}

function contentOf(path: string): string {
  const copy = join(root, "content-copy.db");
  copyFileSync(path, copy);
  if (existsSync(`${path}-wal`)) copyFileSync(`${path}-wal`, `${copy}-wal`);
  const db = new DatabaseSync(copy);
  try {
    const marker = String(db.prepare("SELECT text FROM marker LIMIT 1").get()?.text);
    const hasLate = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'late'")
      .get();
    const late = hasLate ? String(db.prepare("SELECT text FROM late").get()?.text) : "none";
    return `${marker}/${late}`;
  } finally {
    db.close();
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${copy}${suffix}`, { force: true });
  }
}

function addBackup(version: number, time: string, marker: string): string {
  mkdirSync(backups(), { recursive: true, mode: 0o700 });
  const name = backupName(version, new Date(time));
  makeDatabase(join(backups(), name), version, marker);
  return name;
}

function snapshot(): string[] {
  const lines: string[] = [];
  for (const folder of [program(), dataDir()]) {
    if (!existsSync(folder)) continue;
    for (const relative of readdirSync(folder, { recursive: true }).map(String).sort()) {
      const path = join(folder, relative);
      const link = readlinkOrUndefined(path);
      if (link !== undefined) lines.push(`${path} -> ${link}`);
      else if (existsSync(path) && !isFolder(path)) {
        lines.push(`${path} ${createHash("sha256").update(readFileSync(path)).digest("hex")}`);
      } else lines.push(path);
    }
  }
  return lines;
}

function isFolder(path: string): boolean {
  try {
    readdirSync(path);
    return true;
  } catch {
    return false;
  }
}

function rollback(options: Partial<RollbackOptions> = {}, at = entry()): Promise<number> {
  return runRollback(
    at,
    fake.context,
    { dryRun: false, json: false, ...options },
    { now: () => now, beforeStep: () => {} },
  );
}

function migratedSetUp(): void {
  addVersion("0.0.1", 2);
  addVersion("0.0.2", 3);
  pointCurrent("0.0.2");
  installUnit();
  makeDatabase(dbPath(), 3, "newer", true);
  addBackup(1, "2026-01-01T00:00:00Z", "at 1");
  addBackup(2, "2026-01-02T00:00:00Z", "older at 2");
  recordBackup(addBackup(2, "2026-01-03T00:00:00Z", "newest at 2"));
  addBackup(3, "2026-01-04T00:00:00Z", "at 3");
}

function recordBackup(backup: string): void {
  recordMigration(dataDir(), { backup, from: 2, to: 3 });
}

describe("what it refuses before changing anything", () => {
  test("from a checkout it exits with 2", async () => {
    const checkout = join(root, "checkout", "apps", "server", "src");
    mkdirSync(checkout, { recursive: true });
    expect(await rollback({}, join(checkout, "main.ts"))).toBe(exitCode.usage);
    expect(fake.err).toEqual(["Rollback works only on an installed server."]);
  });

  test("with one version only there is no earlier version", async () => {
    addVersion("0.0.2", 3);
    pointCurrent("0.0.2");
    expect(await rollback()).toBe(exitCode.unusable);
    expect(fake.err).toEqual(["There is no earlier version to roll back to."]);
  });

  test("the newest older version is chosen", async () => {
    addVersion("0.0.1", 3);
    addVersion("0.0.2", 3);
    addVersion("0.0.10", 3);
    pointCurrent("0.0.10");
    expect(await rollback()).toBe(0);
    expect(current()).toBe("0.0.2");
  });

  test("a version folder whose files do not match its manifest is not chosen", async () => {
    addVersion("0.0.1", 3);
    addVersion("0.0.2", 3);
    addVersion("0.0.3", 3);
    pointCurrent("0.0.3");
    writeFileSync(join(program(), "0.0.2", "lib", "main.js"), "changed\n");
    expect(await rollback()).toBe(0);
    expect(current()).toBe("0.0.1");
  });

  test("a missing database number on the previous version is refused", async () => {
    addVersion("0.0.1", undefined);
    addVersion("0.0.2", 3);
    pointCurrent("0.0.2");
    installUnit();
    const before = snapshot();
    expect(await rollback()).toBe(exitCode.unusable);
    expect(fake.err).toEqual(["Cannot tell whether 0.0.1 can open the database."]);
    expect(snapshot()).toEqual(before);
    expect(fake.takeCalls()).toEqual([]);
  });

  test("a backup that another start took is not restored", async () => {
    addVersion("0.0.1", 2);
    addVersion("0.0.2", 3);
    pointCurrent("0.0.2");
    makeDatabase(dbPath(), 3, "newer");
    const taken = addBackup(2, "2026-01-03T00:00:00Z", "months old");
    expect(await rollback()).toBe(exitCode.noBackup);
    recordMigration(dataDir(), { backup: taken, from: 2, to: 4 });
    expect(await rollback()).toBe(exitCode.noBackup);
    expect(markerOf(dbPath())).toBe("newer");
  });

  test("a database that cannot be read stays as it is", async () => {
    migratedSetUp();
    unlinkSync(dbPath());
    mkdirSync(dbPath());
    expect(await rollback()).toBe(exitCode.unusable);
    expect(fake.err).toEqual([
      "The version of the database cannot be read, so nothing was rolled back.",
    ]);
    expect(current()).toBe("0.0.2");
  });

  test("without a backup at the previous version's database it exits with 10 and changes nothing", async () => {
    addVersion("0.0.1", 2);
    addVersion("0.0.2", 3);
    pointCurrent("0.0.2");
    installUnit();
    makeDatabase(dbPath(), 3, "newer");
    addBackup(1, "2026-01-01T00:00:00Z", "at 1");
    addBackup(3, "2026-01-04T00:00:00Z", "at 3");
    const before = snapshot();
    expect(await rollback()).toBe(exitCode.noBackup);
    expect(fake.err).toEqual([
      "No backup from before the database changed is kept, so 0.0.1 cannot open it.",
    ]);
    expect(snapshot()).toEqual(before);
    expect(fake.takeCalls()).toEqual([]);
  });

  test("an unreachable service manager ends it with 1 before anything changes", async () => {
    migratedSetUp();
    fake.answer("systemctl", "show", 1, "no bus");
    const before = snapshot();
    expect(await rollback()).toBe(exitCode.failed);
    expect(fake.err).toEqual([
      "Cannot reach your user service manager, so nothing was rolled back.",
    ]);
    expect(snapshot()).toEqual(before);
  });
});

describe("a rollback", () => {
  test("with the same database moves only current and restarts the service", async () => {
    addVersion("0.0.1", 3);
    addVersion("0.0.2", 3);
    pointCurrent("0.0.2");
    installUnit();
    makeDatabase(dbPath(), 3, "newer");
    addBackup(3, "2026-01-04T00:00:00Z", "at 3");
    const backupsBefore = readdirSync(backups());
    expect(await rollback()).toBe(0);
    expect(fake.err).toEqual([]);
    expect(fake.out).toEqual(["Rolled back from 0.0.2 to 0.0.1.", "Service: started"]);
    expect(current()).toBe("0.0.1");
    expect(markerOf(dbPath())).toBe("newer");
    expect(readdirSync(backups())).toEqual(backupsBefore);
    expect(readdirSync(dataDir()).sort()).toEqual(["backups", "server.db"]);
    expect(fake.takeCalls()).toEqual([
      "systemctl --user show --property=Version",
      `systemctl --user stop ${unit}`,
      `systemctl --user start ${unit}`,
    ]);
  });

  test("is told as done when its result cannot be written", async () => {
    addVersion("0.0.1", 3);
    addVersion("0.0.2", 3);
    pointCurrent("0.0.2");
    installUnit();
    makeDatabase(dbPath(), 3, "newer");
    mkdirSync(join(program(), ".update-result", "taken"), { recursive: true });
    expect(await rollback()).toBe(0);
    expect(current()).toBe("0.0.1");
    expect(fake.out).toEqual(["Rolled back from 0.0.2 to 0.0.1.", "Service: started"]);
    expect(fake.err).toEqual([
      expect.stringMatching(/^The result of the update could not be written: /),
    ]);
  });

  test("after a migration restores the newest matching backup and keeps the newer database", async () => {
    migratedSetUp();
    writeFileSync(`${dbPath()}-wal`, "");
    writeFileSync(`${dbPath()}-shm`, "");
    expect(await rollback()).toBe(0);
    expect(fake.err).toEqual([]);
    expect(fake.out).toEqual([
      "Rolled back from 0.0.2 to 0.0.1.",
      "Restored the database backup taken at 20260103T000000Z.",
      `Kept the newer database as ${keptName}.`,
      "Service: started",
    ]);
    expect(current()).toBe("0.0.1");
    expect(markerOf(dbPath())).toBe("newest at 2");
    expect(markerOf(join(dataDir(), keptName))).toBe("newer");
    expect(readdirSync(dataDir()).sort()).toEqual([
      "backups",
      migrationRecord,
      "server.db",
      keptName,
    ]);
    expect(readdirSync(backups())).toHaveLength(4);
  });

  test.each([2, 3])(
    "finds replacement text after the restored session reaches revision %i",
    async (seq) => {
      migratedSetUp();
      const path = join(dataDir(), searchFileName);
      const old = SearchIndex.open(path);
      old.put("s", 2, [{ seq: 2, time: 2, text: "original" }]);
      old.close();
      expect(await rollback()).toBe(0);

      const db = new DatabaseSync(dbPath());
      runMigrations({ db, path: dbPath(), pending: migrations, from: 0, backupNote: "" });
      db.exec("INSERT INTO projects (id, name, path) VALUES ('p', 'shop', '/shop')");
      db.prepare(
        "INSERT INTO sessions (id, project_id, agent, title, state, created, last_activity, seq) VALUES ('s', 'p', 'fake', '', 'done', 1, 3, ?)",
      ).run(seq);
      for (let rev = 1; rev <= seq; rev++) {
        const item = {
          id: `i${rev}`,
          seq: rev,
          rev,
          time: rev,
          kind: "user",
          text: rev === 2 ? "replacement" : "other",
        };
        db.prepare(
          "INSERT INTO timeline_items (session_id, seq, id, rev, open, body) VALUES ('s', ?, ?, ?, 0, ?)",
        ).run(rev, item.id, rev, JSON.stringify(item));
      }
      db.close();
      const conversations = new Conversations(dbPath());
      const index = SearchIndex.open(path);
      try {
        expect(new Searcher(conversations, index).find("replacement").places).toMatchObject([
          { session: "s", seq: 2 },
        ]);
      } finally {
        index.close();
        conversations.close();
      }
    },
  );

  test("keeps what only the newer database's write-ahead log holds", async () => {
    migratedSetUp();
    unlinkSync(dbPath());
    makeUncleanDatabase(dbPath(), 3, "newer");
    expect(contentOf(dbPath())).toBe("newer/late");
    expect(await rollback()).toBe(0);
    expect(fake.err).toEqual([]);
    expect(contentOf(join(dataDir(), keptName))).toBe("newer/late");
    expect(contentOf(dbPath())).toBe("newest at 2/none");
    expect(readdirSync(dataDir()).sort()).toEqual([
      "backups",
      migrationRecord,
      "server.db",
      keptName,
    ]);
  });

  test("a second rollback removes the older kept database", async () => {
    migratedSetUp();
    expect(await rollback()).toBe(0);
    writeFileSync(join(dataDir(), `${keptName}-wal`), "");
    writeFileSync(join(dataDir(), `${keptName}-shm`), "");
    pointCurrent("0.0.2");
    unlinkSync(dbPath());
    makeDatabase(dbPath(), 3, "newer again");
    recordBackup(addBackup(2, "2026-02-01T00:00:00Z", "second at 2"));
    const later = new Date("2026-03-05T00:00:00Z");
    expect(
      await runRollback(
        entry(),
        fake.context,
        { dryRun: false, json: false },
        { now: () => later, beforeStep: () => {} },
      ),
    ).toBe(0);
    const laterKept = "server.db.rolled-back-20260305T000000Z";
    expect(readdirSync(dataDir()).sort()).toEqual([
      "backups",
      migrationRecord,
      "server.db",
      laterKept,
    ]);
    expect(markerOf(join(dataDir(), laterKept))).toBe("newer again");
    expect(markerOf(dbPath())).toBe("second at 2");
  });

  test("rollback contends for the same Windows lock before changing data", async () => {
    migratedSetUp();
    const before = snapshot();
    const { system } = standIn();
    system.realpath = () => "D:\\Private";
    const held = await acquireLock(undefined, "d:/private", system);
    try {
      expect(
        await runRollback(
          entry(),
          fake.context,
          { dryRun: false, json: false },
          {
            local: system,
            now: () => now,
            beforeStep: () => {
              throw new Error("changed data");
            },
          },
        ),
      ).toBe(exitCode.locked);
      expect(snapshot()).toEqual(before);
    } finally {
      held.close();
    }
  });

  test("a held lock ends it with 3, starts the service again and changes nothing", async () => {
    migratedSetUp();
    const before = snapshot();
    const lock: Server = await acquireLock(fake.context.uid, dataDir());
    try {
      expect(await rollback()).toBe(exitCode.locked);
    } finally {
      await new Promise((resolve) => lock.close(resolve));
    }
    expect(fake.err).toEqual(["Another server is using the database, so nothing was rolled back."]);
    expect(snapshot()).toEqual(before);
    expect(fake.takeCalls().slice(-2)).toEqual([
      `systemctl --user stop ${unit}`,
      `systemctl --user start ${unit}`,
    ]);
  });

  test("a damaged backup fails its check and the old database stays", async () => {
    migratedSetUp();
    const newest = join(backups(), backupName(2, new Date("2026-01-03T00:00:00Z")));
    const bytes = readFileSync(newest);
    bytes[4096 * 2 + 1] = 0xff;
    writeFileSync(newest, bytes);
    const before = snapshot();
    expect(await rollback()).toBe(exitCode.unusable);
    expect(fake.err).toEqual([
      "The backup taken at 20260103T000000Z failed its check, so nothing was rolled back.",
    ]);
    expect(snapshot()).toEqual(before);
    expect(fake.takeCalls().at(-1)).toBe(`systemctl --user start ${unit}`);
  });

  test("without a database the backup is restored and nothing is kept", async () => {
    migratedSetUp();
    unlinkSync(dbPath());
    expect(await rollback({ json: true })).toBe(0);
    expect(JSON.parse(fake.out[0] ?? "")).toEqual({
      from: "0.0.2",
      to: "0.0.1",
      restoredBackup: "20260103T000000Z",
      keptDatabase: null,
    });
    expect(markerOf(dbPath())).toBe("newest at 2");
  });

  test("a database already back at the previous schema is not restored again", async () => {
    migratedSetUp();
    unlinkSync(dbPath());
    makeDatabase(dbPath(), 2, "already back");
    expect(await rollback({ json: true })).toBe(0);
    expect(JSON.parse(fake.out[0] ?? "")).toMatchObject({
      restoredBackup: null,
      keptDatabase: null,
    });
    expect(markerOf(dbPath())).toBe("already back");
  });

  test.each([
    ["with only an older backup of the same schema", true],
    ["with no backup", false],
  ])("a database the newer server never migrated stays, %s", async (_, backup) => {
    addVersion("0.0.1", 2);
    addVersion("0.0.2", 3);
    pointCurrent("0.0.2");
    installUnit();
    makeUncleanDatabase(dbPath(), 2, "in use");
    if (backup) addBackup(2, "2026-01-03T00:00:00Z", "months old");
    expect(await rollback({ json: true })).toBe(0);
    expect(JSON.parse(fake.out[0] ?? "")).toMatchObject({
      restoredBackup: null,
      keptDatabase: null,
    });
    expect(current()).toBe("0.0.1");
    expect(contentOf(dbPath())).toBe("in use/late");
  });

  test("a failed stop starts the service again and changes nothing", async () => {
    migratedSetUp();
    fake.answer("systemctl", "stop", 1, "refused");
    const before = snapshot();
    expect(await rollback()).toBe(exitCode.failed);
    expect(fake.err).toEqual(["Cannot stop the service, so nothing was rolled back."]);
    expect(snapshot()).toEqual(before);
    expect(fake.takeCalls().at(-1)).toBe(`systemctl --user start ${unit}`);
  });

  test("a start that fails is reported after the rollback, with exit code 1", async () => {
    migratedSetUp();
    fake.answer("systemctl", "start", 1, "failed");
    expect(await rollback({ json: true })).toBe(exitCode.failed);
    expect(current()).toBe("0.0.1");
    expect(fake.out.map((line) => JSON.parse(line) as unknown)).toEqual([
      { from: "0.0.2", to: "0.0.1", restoredBackup: "20260103T000000Z", keptDatabase: keptName },
    ]);
    expect(fake.err).toEqual(["The service could not be started again, so it is stopped."]);
  });

  test("without the service installed it still moves current and says so", async () => {
    addVersion("0.0.1", 3);
    addVersion("0.0.2", 3);
    pointCurrent("0.0.2");
    expect(await rollback()).toBe(0);
    expect(current()).toBe("0.0.1");
    expect(fake.out).toEqual(["Rolled back from 0.0.2 to 0.0.1.", "Service: not installed"]);
    expect(fake.takeCalls()).toEqual([]);
  });
});

describe("its output", () => {
  test("--dry-run --json says what would happen and changes nothing", async () => {
    migratedSetUp();
    const before = snapshot();
    expect(await rollback({ dryRun: true, json: true })).toBe(0);
    expect(fake.out).toEqual([
      JSON.stringify({ from: "0.0.2", to: "0.0.1", restoresBackupFrom: "20260103T000000Z" }),
    ]);
    expect(snapshot()).toEqual(before);
    expect(fake.takeCalls()).toEqual([]);
  });

  test("--dry-run prints lines", async () => {
    migratedSetUp();
    expect(await rollback({ dryRun: true })).toBe(0);
    expect(fake.out).toEqual([
      "Would roll back from 0.0.2 to 0.0.1.",
      "Would restore the database backup taken at 20260103T000000Z.",
    ]);
  });
});

describe("a crash", () => {
  const moduleUrl = pathToFileURL(join(import.meta.dirname, "rollback.ts")).href;

  async function rollbackKilledBefore(step: RollbackStep): Promise<void> {
    const { env, uid, username, home, runtimeBase, nodePath, entryPath } = fake.context;
    const context = { env, uid, username, home, runtimeBase, nodePath, entryPath };
    const script = `
      import { runRollback } from ${JSON.stringify(moduleUrl)};
      const { context, entry, now, step } = JSON.parse(process.env.ROLLBACK_TEST);
      await runRollback(
        entry,
        { ...context, out: () => {}, err: (line) => process.stderr.write(line + "\\n") },
        { dryRun: false, json: false },
        {
          now: () => new Date(now),
          beforeStep: (name) => { if (name === step) process.kill(process.pid, "SIGKILL"); },
        },
      );
    `;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
      env: {
        ...env,
        ROLLBACK_TEST: JSON.stringify({ context, entry: entry(), now, step }),
      },
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    const exited = new Promise<NodeJS.Signals | null>((resolve) =>
      child.once("exit", (_, signal) => resolve(signal)),
    );
    expect(await withTimeout(exited, 20_000, "the rollback to be killed"), stderr).toBe("SIGKILL");
  }

  test.each(["remove-log", "swap"] as const)(
    "before %s leaves the old or the restored database, and a second rollback finishes",
    async (step) => {
      migratedSetUp();
      unlinkSync(dbPath());
      makeUncleanDatabase(dbPath(), 3, "newer");
      const olderKept = "server.db.rolled-back-20250101T000000Z";
      makeDatabase(join(dataDir(), olderKept), 3, "older kept");
      await rollbackKilledBefore(step);
      expect(["newer/late", "newest at 2/none"]).toContain(contentOf(dbPath()));
      for (const name of readdirSync(dataDir())) {
        if (
          name.startsWith("server.db.rolled-back-") &&
          name !== olderKept &&
          !/-(?:wal|shm)$/.test(name)
        ) {
          expect(contentOf(join(dataDir(), name)), name).toBe("newer/late");
        }
      }

      const later = new Date("2026-03-05T00:00:00Z");
      expect(
        await runRollback(
          entry(),
          fake.context,
          { dryRun: false, json: false },
          { now: () => later, beforeStep: () => {} },
        ),
      ).toBe(0);
      expect(fake.err).toEqual([]);
      expect(current()).toBe("0.0.1");
      expect(markerOf(dbPath())).toBe("newest at 2");
      const kept = readdirSync(dataDir()).filter((name) => name.startsWith("server.db."));
      expect(kept).toHaveLength(1);
      expect(contentOf(join(dataDir(), kept[0] ?? ""))).toBe("newer/late");
      expect(readdirSync(dataDir()).sort()).toEqual([
        "backups",
        migrationRecord,
        "server.db",
        kept[0],
      ]);
    },
  );
});

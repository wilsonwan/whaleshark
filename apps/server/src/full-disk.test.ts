import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statfsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vite-plus/test";
import {
  requireDurableWrite,
  freeSpace,
  fullBelow,
  PatientDatabase,
  roomFrom,
} from "./full-disk.ts";
import { inTransaction } from "./session-store.ts";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, statfsSync: vi.fn(fs.statfsSync) };
});

let folder: string;
let db: PatientDatabase;
let written: DatabaseSync;
let free: number;
const fail = vi.fn();

const names = (from: DatabaseSync) =>
  from
    .prepare("SELECT name FROM fish ORDER BY name")
    .all()
    .map(({ name }) => name);
const add = (name: string) => db.prepare("INSERT INTO fish (name) VALUES (?)").run(name);

beforeEach(() => {
  vi.useFakeTimers();
  fail.mockReset();
  free = roomFrom;
  folder = mkdtempSync(join(tmpdir(), "whaleshark-full-disk-"));
  db = new PatientDatabase(join(folder, "server.db"));
  db.exec("PRAGMA journal_mode = WAL; CREATE TABLE fish (name TEXT UNIQUE) STRICT");
  db.watchDisk({ free: () => free, log: () => {}, fail });
  written = new DatabaseSync(join(folder, "server.db"), { readOnly: true });
});

afterEach(() => {
  written.close();
  if (db.isOpen) db.close();
  rmSync(folder, { recursive: true });
  vi.useRealTimers();
});

test("what is written while the disk is full can be read at once, and reaches the disk when it has room", () => {
  add("cod");
  free = fullBelow - 1;
  db.exec("INSERT INTO fish (name) VALUES ('eel')");
  inTransaction(db, () => add("ray"));
  expect(db.isFull()).toBe(true);
  expect(names(db)).toEqual(["cod", "eel", "ray"]);
  expect(names(written)).toEqual(["cod"]);

  free = roomFrom - 1;
  vi.advanceTimersByTime(5000);
  expect(names(written)).toEqual(["cod"]);
  free = roomFrom;
  vi.advanceTimersByTime(1000);
  expect(names(written)).toEqual(["cod", "eel", "ray"]);
  expect(db.isFull()).toBe(false);
  add("tuna");
  expect(names(written)).toContain("tuna");
  expect(fail).not.toHaveBeenCalled();
});

test("a change that fails while the disk is full takes back only its own writes", () => {
  free = 0;
  add("cod");
  expect(() =>
    inTransaction(db, () => {
      add("eel");
      add("cod");
    }),
  ).toThrow("UNIQUE");
  inTransaction(db, () => add("ray"));
  expect(names(db)).toEqual(["cod", "ray"]);
  free = roomFrom;
  expect(db.isFull()).toBe(false);
  expect(names(written)).toEqual(["cod", "ray"]);
});

test("a disk that fills inside a transaction does not divide it", () => {
  inTransaction(db, () => {
    add("cod");
    free = 0;
    add("eel");
  });
  expect(names(written)).toEqual(["cod", "eel"]);
});

const report = (blocks: number) => {
  const stats = Object.assign(statfsSync(folder), { blocks, bfree: 0, bavail: 0 });
  vi.mocked(statfsSync).mockReturnValue(stats);
};

test.each([
  ["reports no blocks at all", () => report(0)],
  [
    "cannot be asked",
    () =>
      vi.mocked(statfsSync).mockImplementation(() => {
        throw Object.assign(new Error("ENOSYS"), { code: "ENOSYS" });
      }),
  ],
])("a file system that %s never counts as full, and what waited is written", (_, answer) => {
  onTestFinished(() => void vi.mocked(statfsSync).mockReset());
  db.watchDisk({ free: () => freeSpace(folder), log: () => {}, fail });
  report(1000);
  add("cod");
  expect(names(written)).toEqual([]);
  answer();
  vi.advanceTimersByTime(1000);
  expect(names(written)).toEqual(["cod"]);
  add("eel");
  expect(names(written)).toEqual(["cod", "eel"]);
  expect(db.isFull()).toBe(false);
});

test("closing writes what waited", () => {
  free = 0;
  add("cod");
  db.close();
  expect(names(written)).toEqual(["cod"]);
});

test("the space reserved for stops is reused only after the waiting writes commit", () => {
  db.recoverStops(2, (ids) => expect(ids.size).toBe(0));
  const file = join(folder, "pending-stops");
  const reserved = readFileSync(file);
  const first = randomUUID();
  const second = randomUUID();
  free = 0;
  add("cod");
  expect(db.saveStops([first])).toBe(true);
  expect(db.saveStops([second])).toBe(true);
  expect(readFileSync(file, "utf8")).toBe(`${first}\n${second}\n`);
  free = roomFrom;
  expect(db.isFull()).toBe(false);
  expect(names(written)).toEqual(["cod"]);
  expect(readFileSync(file)).toEqual(reserved);
});

test("a move cannot rely on a record that is waiting for space", () => {
  free = 0;
  expect(() =>
    inTransaction(db, () => {
      add("ray");
      requireDurableWrite(db);
    }),
  ).toThrow("disk is full");
  expect(names(db)).toEqual([]);
  free = roomFrom;
  inTransaction(db, () => {
    requireDurableWrite(db);
    add("ray");
  });
  expect(names(written)).toEqual(["ray"]);
});

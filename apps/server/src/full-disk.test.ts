import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { fullBelow, PatientDatabase, roomFrom } from "./full-disk.ts";
import { inTransaction } from "./session-store.ts";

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

test("closing writes what waited", () => {
  free = 0;
  add("cod");
  db.close();
  expect(names(written)).toEqual(["cod"]);
});

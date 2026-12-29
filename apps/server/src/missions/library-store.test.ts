import { expect, onTestFinished, test } from "vite-plus/test";
import { memoryDatabase } from "../test-connection.ts";
import { LibraryStore, type LibraryRow } from "./library-store.ts";
import { MissionStore, newId } from "./store.ts";

const mission = newId();

function open() {
  const db = memoryDatabase();
  onTestFinished(() => db.close());
  db.prepare(
    `INSERT INTO missions (id,definition,state,seen_at,told_at,created,updated)
    VALUES (?,'{}','working',0,0,1,1)`,
  ).run(mission);
  const store = new LibraryStore(db);
  const save = (path: string, changes: Partial<LibraryRow> = {}) => {
    const row: LibraryRow = {
      id: newId(),
      kind: "file",
      path,
      size: 5,
      hash: "0a",
      mediaType: null,
      firstLine: "",
      origin: "person",
      part: null,
      session: null,
      attachment: null,
      pinned: false,
      created: 1,
      updated: 1,
      removedAt: null,
      removedWith: null,
      replacedBy: null,
      ...changes,
    };
    store.save(mission, row);
    return row;
  };
  return { db, store, save };
}

test("the table comes without a new database number and leaves the others alone", () => {
  const db = memoryDatabase();
  onTestFinished(() => db.close());
  new MissionStore(db);
  const read = () => ({
    version: db.prepare("PRAGMA user_version").get(),
    tables: db
      .prepare(
        "SELECT name, sql FROM sqlite_schema WHERE tbl_name<>'mission_library' ORDER BY name",
      )
      .all(),
  });
  const before = read();
  new LibraryStore(db);
  new LibraryStore(db);
  expect(read()).toEqual(before);
  expect(
    db
      .prepare("SELECT name FROM pragma_table_info('mission_library')")
      .all()
      .map(({ name }) => name),
  ).toEqual([
    "mission",
    "id",
    "kind",
    "path",
    "size",
    "hash",
    "media_type",
    "first_line",
    "origin",
    "part",
    "session",
    "attachment",
    "pinned",
    "created",
    "updated",
    "removed_at",
    "removed_with",
    "replaced_by",
  ]);
});

test("a row comes back as it was saved, and only what can change is written again", () => {
  const { store, save } = open();
  const row = save("Drinks/tea.txt", {
    mediaType: "text/plain",
    firstLine: "tea",
    origin: "agent",
    part: newId(),
    session: "one",
    attachment: "a1",
    pinned: true,
  });
  expect(store.find(mission, row.id)).toEqual(row);
  const change = { pinned: false, updated: 9, removedAt: 9, removedWith: "f", replacedBy: "n" };
  store.save(mission, { ...row, ...change, path: "other", size: 1 });
  expect(store.find(mission, row.id)).toEqual({ ...row, ...change });
  store.setAttachment(mission, row.id, "a2");
  expect(store.find(mission, row.id)?.attachment).toBe("a2");
  expect(store.find(newId(), row.id)).toBeUndefined();
});

test("no two shown rows have the same path", () => {
  const { save } = open();
  save("a", { removedAt: 1 });
  save("a", { removedAt: 1 });
  save("a");
  expect(() => save("a")).toThrow(/UNIQUE/u);
});

test("the newest is shown first, also of the same moment", () => {
  const { store, save } = open();
  for (const [path, created] of [
    ["b", 2],
    ["c", 2],
    ["a", 1],
    ["d", 3],
  ] as const)
    save(path, { created });
  expect(store.shown(mission).map(({ path }) => path)).toEqual(["d", "c", "b", "a"]);
});

test("the state counts what is shown and knows the last change of all", () => {
  const { store, save } = open();
  expect(store.state(mission)).toEqual({ files: 0, changedAt: 0 });
  save("a", { updated: 5 });
  save("b", { kind: "folder", updated: 7 });
  save("c", { removedAt: 9, updated: 9 });
  expect(store.state(mission)).toEqual({ files: 1, changedAt: 9 });
  expect(store.hiddenBytes(mission)).toBe(5);
});

test("what was removed is listed last first, with the files that went along", () => {
  const { store, save } = open();
  const folder = save("Drinks", { kind: "folder", removedAt: 5 });
  save("Drinks/Hot", { kind: "folder", removedAt: 5, removedWith: folder.id });
  save("Drinks/tea", { removedAt: 5, removedWith: folder.id });
  save("Drinks/Hot/cocoa", { removedAt: 5, removedWith: folder.id });
  save("joined", { kind: "folder", removedAt: 6, replacedBy: newId() });
  const old = save("a", { removedAt: 7, replacedBy: newId() });
  save("b");
  const removed = (before: number, limit: number) =>
    store.removed(mission, before, limit).map(({ id, files }) => [id, files]);
  expect(removed(100, 10)).toEqual([
    [old.id, 0],
    [folder.id, 2],
  ]);
  expect(removed(7, 10)).toEqual([[folder.id, 2]]);
  expect(removed(100, 1)).toEqual([[old.id, 0]]);
  expect(store.wentWith(mission, folder.id)).toHaveLength(3);
});

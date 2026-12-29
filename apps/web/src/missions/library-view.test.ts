import type { MissionLibraryEntry } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { kindOf, libraryView, type LibraryAsked } from "./library-view";
import { amount, kindName, makerOf } from "./library-words";

function entry(path: string, fields: Partial<MissionLibraryEntry> = {}): MissionLibraryEntry {
  return {
    id: path,
    kind: "file",
    path,
    size: 10,
    version: "1",
    mediaType: "text/plain",
    firstLine: "",
    pinned: false,
    origin: "person",
    thread: null,
    session: null,
    createdAt: 0,
    removedAt: null,
    replacedBy: null,
    ...fields,
  };
}
const folder = (path: string, fields: Partial<MissionLibraryEntry> = {}) =>
  entry(path, { kind: "folder", size: 0, version: null, mediaType: null, ...fields });

const ask = (entries: readonly MissionLibraryEntry[], asked: Partial<LibraryAsked> = {}) =>
  libraryView(entries, { folder: "", search: "", kind: "all", sort: "added", ...asked });
const paths = (entries: readonly MissionLibraryEntry[], asked?: Partial<LibraryAsked>) =>
  ask(entries, asked).rows.map((row) => row.entry.path);

const café = [
  entry("hours.txt", { createdAt: 5 }),
  folder("Drinks", { createdAt: 1 }),
  entry("Drinks/menu 10.pdf", { mediaType: "application/pdf", createdAt: 2 }),
  entry("Drinks/menu 9.pdf", { mediaType: "application/pdf", createdAt: 3 }),
  folder("Drinks/Hot"),
  entry("Drinks/Hot/Crème.png", { mediaType: "image/png", pinned: true, createdAt: 9 }),
  folder("art", { createdAt: 20 }),
];

describe("one folder", () => {
  test("folders come first by name, then the files, the newest first", () => {
    expect(paths(café)).toEqual(["art", "Drinks", "hours.txt"]);
    expect(paths(café, { folder: "Drinks" })).toEqual([
      "Drinks/Hot",
      "Drinks/menu 9.pdf",
      "Drinks/menu 10.pdf",
    ]);
  });

  test("names are in the order of their numbers, and equal ones in that of the path and the id", () => {
    const named = [entry("menu 10"), entry("menu 9"), entry("Menu 9", { id: "b" })];
    expect(paths(named, { sort: "name" }).at(-1)).toBe("menu 10");
    const equal = [entry("b/x", { id: "3" }), entry("a/x", { id: "2" }), entry("a/x", { id: "1" })];
    expect(ask(equal, { search: "x", sort: "name" }).rows.map((row) => row.entry.id)).toEqual([
      "1",
      "2",
      "3",
    ]);
  });

  test("a folder says how many files are in it and in the folders in it", () => {
    const counts = Object.fromEntries(ask(café).rows.map((row) => [row.entry.path, row.files]));
    expect(counts).toEqual({ art: 0, Drinks: 3, "hours.txt": 0 });
  });

  test("a folder that is gone gives way to the nearest one that is left", () => {
    expect(ask(café, { folder: "Drinks/Hot/Winter/Old" }).folder).toBe("Drinks/Hot");
    expect(ask(café, { folder: "gone/too" }).folder).toBe("");
  });

  test("the pinned ones stand on top of all files, wherever they are, and at their place", () => {
    expect(ask(café).pinned.map((row) => row.entry.path)).toEqual(["Drinks/Hot/Crème.png"]);
    expect(ask(café, { folder: "Drinks/Hot" }).pinned).toEqual([]);
    expect(paths(café, { folder: "Drinks/Hot" })).toEqual(["Drinks/Hot/Crème.png"]);
    expect(ask(café, { search: "creme" }).pinned).toEqual([]);
  });

  test("an entry of an unknown kind is left out", () => {
    const view = ask([entry("link", { kind: "shortcut", pinned: true }), entry("a")]);
    expect(view.rows).toHaveLength(1);
    expect(view.pinned).toEqual([]);
    expect(view.counts.all).toBe(1);
  });
});

describe("finding", () => {
  test("every word counts, in any order, in names and folders, without case and accents", () => {
    expect(paths(café, { search: "  CREME drinks " })).toEqual(["Drinks/Hot/Crème.png"]);
    expect(paths(café, { search: "pdf menu 10" })).toEqual(["Drinks/menu 10.pdf"]);
    expect(paths(café, { search: "creme hours" })).toEqual([]);
  });

  test("it finds folders too, and only below the open one", () => {
    expect(paths(café, { search: "hot" })).toEqual(["Drinks/Hot", "Drinks/Hot/Crème.png"]);
    expect(paths(café, { search: "drinks", folder: "Drinks/Hot" })).toEqual([
      "Drinks/Hot/Crème.png",
    ]);
  });

  test("a kind leaves folders out and looks into every folder", () => {
    const view = ask(café, { kind: "documents" });
    expect(view.isFlat).toBe(true);
    expect(view.rows.map((row) => row.entry.path)).toEqual([
      "hours.txt",
      "Drinks/menu 9.pdf",
      "Drinks/menu 10.pdf",
    ]);
  });

  test("the numbers are those of the open folder, before the search", () => {
    const none = { pages: 0, media: 0, other: 0 };
    expect(ask(café, { search: "nothing" }).counts).toEqual({
      ...none,
      all: 4,
      pictures: 1,
      documents: 3,
    });
    expect(ask(café, { folder: "Drinks/Hot" }).counts).toEqual({
      ...none,
      all: 1,
      pictures: 1,
      documents: 0,
    });
  });
});

test.each([
  ["a.bin", "image/png", "pictures"],
  ["a.txt", "text/html", "pages"],
  ["a", "audio/mpeg", "media"],
  ["a", "video/mp4", "media"],
  ["a", "text/x-anything", "documents"],
  ["a", "application/json", "documents"],
  ["table.XLSX", null, "documents"],
  ["slides.odp", "application/zip", "documents"],
  ["photo.heic", null, "pictures"],
  ["song.mp3", null, "media"],
  ["a.zip", "application/zip", "other"],
  ["Makefile", null, "other"],
] as const)("%s of the type %s is one of the %s", (path, mediaType, kind) => {
  expect(kindOf(entry(path, { mediaType }))).toBe(kind);
});

describe("words", () => {
  test.each([
    [1, "1 byte"],
    [1023, "1023 bytes"],
    [1024, "1 KiB"],
    [1.99 * 1024 ** 2, "1.9 MiB"],
    [312 * 1024 ** 2, "312 MiB"],
    [1024 ** 3, "1 GiB"],
    [2000 * 1024 ** 3, "2000 GiB"],
  ])("%d bytes are %s", (bytes, words) => {
    expect(amount(bytes)).toBe(words);
  });

  test("an amount that must not look smaller is raised", () => {
    expect(amount(1024 ** 2 + 1, "up")).toBe("1.1 MiB");
  });

  test("a kind has a short name", () => {
    expect(kindName(entry("a.pdf", { mediaType: "application/pdf" }))).toBe("PDF");
    expect(kindName(entry("a.xlsx", { mediaType: null }))).toBe("XLSX file");
    expect(kindName(entry("a", { mediaType: null }))).toBe("File");
    expect(kindName(folder("a"))).toBe("Folder");
  });

  test("a file names its thread, the coordinator, or an earlier thread, and never the person", () => {
    const by = (fields: Partial<MissionLibraryEntry>) => makerOf(entry("a", fields), "chat");
    expect(by({})).toBeUndefined();
    expect(by({ origin: "agent", thread: { id: "t", title: "Prices" } })).toBe("Prices");
    expect(by({ origin: "agent", session: "chat" })).toBe("Coordinator");
    expect(by({ origin: "agent", session: "gone" })).toBe("An earlier thread");
    expect(by({ origin: "robot", session: null })).toBe("An earlier thread");
  });
});

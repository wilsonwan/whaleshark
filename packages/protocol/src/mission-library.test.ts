import { describe, expect, test } from "vite-plus/test";
import { entityKinds } from "./directory.ts";
import { eventExamples, methodExamples } from "./examples.ts";
import { mediaMethods } from "./media.ts";
import { methods } from "./methods.ts";
import {
  isLeftOutOfLibrary,
  missionLibraryEntrySchema,
  missionLibraryPathSchema,
  type MissionLibraryEntry,
} from "./missions.ts";

const deep = (names: number) => Array.from({ length: names }, () => "a").join("/");

describe("the path of a library", () => {
  test.each([
    "menu.pdf",
    "Drinks/menu.pdf",
    "a b/ c /d.",
    ".env",
    "...",
    "🐋".repeat(255),
    `${"🐋".repeat(199)}/${"a".repeat(200)}`,
    deep(10),
    "--- end of files ---",
    "C:\\menu",
  ])("%j is one", (path) => {
    expect(missionLibraryPathSchema.safeParse(path).success).toBe(true);
  });

  test.each([
    "",
    "/",
    "/menu",
    "menu/",
    "a//b",
    ".",
    "..",
    "a/./b",
    "../a",
    " ",
    "a/\u3000/b",
    "a".repeat(256),
    `${"a".repeat(200)}/${"b".repeat(200)}`,
    deep(11),
    "a\nb",
    "a\0",
    "a\u0085",
    "a\u2028b",
    "a\u2029b",
    "a\ud800",
    "\udc00a",
  ])("%j is none", (path) => {
    expect(missionLibraryPathSchema.safeParse(path).success).toBe(false);
  });
});

test.each([
  ["site/index.html", false],
  ["site/img/logo.svg", false],
  [".config/x", false],
  ["node_modules/x.js", false],
  [".env", false],
  ["a/.env", true],
  ["a/.git/config", true],
  ["a/b/.cache/c", true],
  ["a/node_modules/x.js", true],
  ["a/b/node_modules", true],
  ["a/bower_components/x", true],
  ["a/jspm_packages/x", true],
  ["a/__pycache__/x.pyc", true],
  ["a/lib/site-packages/x", true],
  ["a/venv/bin/x", true],
  ["a/Pods/x", true],
  ["a/Thumbs.db", true],
  ["a/desktop.ini", true],
  ["a/my_node_modules/x", false],
  ["a/pods/x", false],
  ["a/b.c", false],
])("when a folder is added, %s is left out: %s", (path, isLeftOut) => {
  expect(isLeftOutOfLibrary(path)).toBe(isLeftOut);
});

test("an entry may have words and fields of a later server", () => {
  const { entries } = methodExamples["missions.library"].result[0] as {
    entries: MissionLibraryEntry[];
  };
  for (const change of [{ kind: "link" }, { origin: "schedule" }, { colour: "red" }])
    expect(missionLibraryEntrySchema.safeParse({ ...entries[1], ...change }).success).toBe(true);
  expect(missionLibraryEntrySchema.safeParse({ ...entries[1], kind: "A link" }).success).toBe(
    false,
  );
});

test("a mission of an older server has no library", () => {
  const missions = (
    eventExamples["directory.changed"] as {
      entities: { kind: string; data: { library?: object } }[];
    }[]
  )
    .flatMap(({ entities }) => entities)
    .filter(({ kind }) => kind === "mission")
    .map(({ data }) => entityKinds.mission.data.parse(data).library);
  expect(missions).toEqual([undefined, { files: 3, changedAt: 1766048460000 }]);
});

test("a file of a library is read by its mission and its id", () => {
  const { params } = mediaMethods["media.read"];
  const source = { mission: "m".repeat(22), file: "f".repeat(22) };
  const accepts = (source: object) => params.safeParse({ source, offset: 0, length: 1 }).success;
  expect(params.parse({ source, offset: 0, length: 1 }).source).toEqual(source);
  expect(accepts({ mission: source.mission })).toBe(false);
  expect(accepts({ ...source, file: "Drinks/menu.pdf" })).toBe(false);
});

test("an upload is stored as a file or as a recording, not both", () => {
  const { params } = methods["attachments.upload"];
  const upload = { name: "a", size: 1, transfer: 1 };
  expect(params.safeParse({ ...upload, asFile: true }).success).toBe(true);
  expect(params.safeParse({ ...upload, asFile: true, audio: false }).success).toBe(true);
  expect(params.safeParse({ ...upload, asFile: true, audio: true }).success).toBe(false);
});

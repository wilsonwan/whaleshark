import { describe, expect, test } from "vite-plus/test";
import { compareReaches, findAppReaches, findReaches, readListedReaches } from "./front-doors.ts";

function reachesFrom(file: string, source: string) {
  const others = ["git/index.ts", "git/paths.ts", "git/View.tsx", "ui/Button.tsx", "test/app.tsx"];
  return findReaches(new Map([...others.map((other) => [other, ""] as const), [file, source]]));
}

describe("a file that reaches into another folder", () => {
  test.each([
    ['import { shorten } from "../git/paths"', "git/paths.ts"],
    ['import type { Path } from "../git/paths.ts"', "git/paths.ts"],
    ['export { View } from "../git/View"', "git/View.tsx"],
    ['export * from "../git/View"', "git/View.tsx"],
    ['type Path = import("../git/paths").Path', "git/paths.ts"],
    ['const view = import("../git/View")', "git/View.tsx"],
    ["const view = import(`../git/View`)", "git/View.tsx"],
    ['vi.mock("../git/paths", () => ({}))', "git/paths.ts"],
    ['import "../ui/Button"; vi.mock("../git/paths")', "git/paths.ts"],
    ["const path = `${here}../git/paths`", "git/paths.ts"],
    ["const path = `../git/paths${end}`", "git/paths.ts"],
    ['const path = "..\\/git/paths"', "git/paths.ts"],
    ['const path = "\\u002e./git/paths"', "git/paths.ts"],
    ['const path = "../git/p\\x61ths"', "git/paths.ts"],
  ])("%s is found", (source, reached) => {
    expect(reachesFrom("files/Tree.tsx", source)).toEqual([`${reached} <- files/Tree.tsx`]);
  });

  test("is found below a folder and beside the folders", () => {
    expect(reachesFrom("files/tree/Row.tsx", 'import "../../git/paths"')).toEqual([
      "git/paths.ts <- files/tree/Row.tsx",
    ]);
    expect(reachesFrom("App.tsx", 'import "./git/paths"')).toEqual(["git/paths.ts <- App.tsx"]);
  });
});

test("a path in a comment or inside a longer text reaches nothing", () => {
  for (const source of [
    '// import { shorten } from "../git/paths"',
    `const text = 'import "../git/paths"'`,
  ])
    expect(reachesFrom("files/Tree.tsx", source)).toEqual([]);
});

test("the front door, the own folder, and the folders for everyone are free to use", () => {
  for (const source of [
    'import { shorten } from "../git"',
    'import { shorten } from "../git/index"',
    'import { Button } from "../ui/Button"',
    'import { app } from "../test/app"',
    'import "../style.css"',
  ])
    expect(reachesFrom("files/Tree.tsx", source)).toEqual([]);
  expect(reachesFrom("git/Log.tsx", 'import "./paths"')).toEqual([]);
});

test("a case is new, gone or still there", () => {
  expect(compareReaches(["a", "b"], ["b", "c"])).toEqual({
    unlisted: ["a"],
    gone: ["c"],
    kept: ["b"],
  });
});

test("folders of the web app use each other through their index.ts", () => {
  const listed = readListedReaches();
  const { unlisted, gone } = compareReaches(findAppReaches(), listed);
  expect(
    unlisted,
    "Import from the other folder's index.ts, and export there what others may use. Do not add to scripts/front-doors.txt.",
  ).toEqual([]);
  expect(gone, "These are gone. Run `node scripts/shorten-front-doors.ts`.").toEqual([]);
  expect(listed, "scripts/front-doors.txt must be sorted, with each case once.").toEqual(
    [...new Set(listed)].sort(),
  );
});

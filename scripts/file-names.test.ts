import { execFileSync } from "node:child_process";
import { expect, test } from "vite-plus/test";
import { findCaseClashes } from "./file-names.ts";

test.each([
  ["two files", ["app/Look.css", "app/look.css"]],
  ["two source modules with different endings", ["app/Plan.tsx", "app/plan.ts"]],
  ["a Kotlin file and another", ["app/Plan.kt", "app/plan.kt"]],
  ["modules of plain JavaScript", ["app/Plan.js", "app/plan.mjs"]],
])("%s whose names differ only by case clash", (_, files) => {
  expect(findCaseClashes(["app/other.ts", ...files])).toEqual([files]);
});

test("two folders whose names differ only by case clash", () => {
  expect(findCaseClashes(["app/Plans/one.ts", "app/plans/two.ts"])).toEqual([
    ["app/Plans", "app/plans"],
  ]);
});

test("names that differ by more than case are free to use", () => {
  expect(
    findCaseClashes([
      "app/plan.ts",
      "app/plan.tsx",
      "app/Plan.test.ts",
      "app/Plan.md",
      "app/PlanView.tsx",
      "other/Plan.tsx",
    ]),
  ).toEqual([]);
});

test("no two tracked files have names that only case tells apart", () => {
  const tracked = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
  expect(tracked).toContain("package.json");
  expect(
    findCaseClashes(tracked),
    "Windows and macOS cannot tell these names apart, so an import finds the wrong file. Rename one of each group to a clearly different name, not only to other capitals, and change its imports.",
  ).toEqual([]);
});

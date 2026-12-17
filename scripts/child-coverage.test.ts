import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, test } from "vite-plus/test";
import { ChildCoverage, lineCoverage, lineOffsets, ranAt } from "./child-coverage.ts";

let root = "";

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

test("a line is found by its first character that is not blank, and a blank line by none", () => {
  expect(lineOffsets("a\n  b\n\n   \nc")).toEqual([0, 4, -1, -1, 11]);
});

test("the innermost range around an offset decides whether it ran", () => {
  const ranges = [
    { startOffset: 0, endOffset: 100, count: 1 },
    { startOffset: 10, endOffset: 50, count: 0 },
    { startOffset: 20, endOffset: 30, count: 2 },
  ];
  expect(ranAt([5, 15, 25, 40, 60, 120, -1], ranges)).toEqual([
    true,
    false,
    true,
    false,
    true,
    false,
    false,
  ]);
});

test("a line any started process ran counts as covered, together with what the runner saw", () => {
  root = mkdtempSync(join(tmpdir(), "child-coverage-"));
  const path = join(root, "a.ts");
  writeFileSync(path, "one();\nif (x) {\n  two();\n}\nthree();\n");
  const child = new ChildCoverage(root);
  child.add([
    {
      url: pathToFileURL(path).href,
      functions: [
        {
          ranges: [
            { startOffset: 0, endOffset: 40, count: 1 },
            { startOffset: 15, endOffset: 25, count: 0 },
          ],
        },
      ],
    },
    { url: "node:fs", functions: [] },
  ]);
  child.add([
    {
      url: pathToFileURL(join(root, "elsewhere", "node_modules", "b.ts")).href,
      functions: [{ ranges: [{ startOffset: 0, endOffset: 1, count: 1 }] }],
    },
  ]);
  expect([1, 2, 3, 4, 5].map((line) => child.ran(path, line))).toEqual([
    true,
    true,
    false,
    true,
    true,
  ]);

  const statements = (lines: number[]) =>
    Object.fromEntries(lines.map((line, index) => [index, { start: { line, column: 0 } }]));
  const coverage = lineCoverage(
    [
      { path, statementMap: statements([1, 2, 3, 5]), s: { 0: 0, 1: 0, 2: 1, 3: 0 } },
      { path: join(root, "b.ts"), statementMap: statements([1, 2]), s: { 0: 1, 1: 0 } },
      { path: join(root, "empty.ts"), statementMap: {}, s: {} },
    ],
    child,
  );
  expect(Object.fromEntries(coverage)).toEqual({
    [path]: 100,
    [join(root, "b.ts")]: 50,
    [join(root, "empty.ts")]: 100,
  });
});

import { describe, expect, test } from "vite-plus/test";
import { methodExamples } from "./examples.ts";
import {
  gitDiffParamsSchema,
  gitDiffResultSchema,
  gitPathSchema,
  gitStatusParamsSchema,
  gitStatusResultSchema,
  maxGitDiffLineLength,
  maxGitDiffLines,
  maxGitStatusEntries,
} from "./git.ts";

const project = "3b9e1f4a-62c8-4d0e-a7b5-8c1d2e3f4a5b";
const session = "8e2d4c6a-1f3b-4a5c-9d7e-0b1c2d3e4f5a";
const head = "7154d8d982607159990765d4ccdda1f12ee8eaa7";

const repository = (fields: Record<string, unknown> = {}) => ({
  root: "/home/ada/code/api",
  branch: "main",
  head,
  upstream: null,
  operation: null,
  entries: [],
  counts: { conflicted: 0, staged: 0, unstaged: 0, untracked: 0 },
  complete: true,
  truncated: false,
  unlisted: 0,
  ...fields,
});
const status = (fields: Record<string, unknown> = {}) =>
  gitStatusResultSchema.safeParse({ folder: "/home/ada/code/api", repository: repository(fields) })
    .success;
const changed = (fields: Record<string, unknown> = {}) => ({
  kind: "changed",
  path: "src/app.ts",
  staged: "modified",
  unstaged: null,
  submodule: false,
  ...fields,
});

const lines = (count: number, text = "const a = 1;") =>
  Array.from({ length: count }, () => ({ kind: "added", text }));
const textChange = (fields: Record<string, unknown> = {}) => ({
  change: "modified",
  path: "src/app.ts",
  binary: false,
  hunks: [{ oldStart: 1, newStart: 1, lines: lines(1) }],
  linesOmitted: 0,
  ...fields,
});
const hiddenChange = { change: "modified", path: "assets/logo.png", binary: true, linesOmitted: 0 };
const diff = (fields: Record<string, unknown> = {}, change: object = textChange()) =>
  gitDiffResultSchema.safeParse({ diff: change, shown: true, added: 1, removed: 0, ...fields })
    .success;

describe("git examples", () => {
  test.each(["git.status", "git.diff"] as const)("every example of %s parses", (name) => {
    const params = name === "git.status" ? gitStatusParamsSchema : gitDiffParamsSchema;
    const result = name === "git.status" ? gitStatusResultSchema : gitDiffResultSchema;
    for (const example of methodExamples[name].params) {
      expect(params.parse(example)).toEqual(example);
    }
    for (const example of methodExamples[name].result) {
      expect(result.parse(example)).toEqual(example);
    }
  });

  test("the examples hold a cut status, a merge, a gone upstream and no repository", () => {
    const repositories = methodExamples["git.status"].result.map(
      (example) => gitStatusResultSchema.parse(example).repository,
    );
    expect(repositories).toContain(null);
    expect(repositories.some((found) => found?.truncated && found.entries.length === 1000)).toBe(
      true,
    );
    expect(repositories.some((found) => found?.operation === "merge")).toBe(true);
    expect(repositories.some((found) => found?.upstream?.gone)).toBe(true);
  });

  test("the examples hold a diff of each shown value", () => {
    const shown = methodExamples["git.diff"].result.map(
      (example) => gitDiffResultSchema.parse(example).shown,
    );
    expect(new Set(shown)).toEqual(new Set([true, "binary", "too-large", "not-utf8"]));
  });
});

describe("the target", () => {
  test("a project or a session is a target", () => {
    expect(gitStatusParamsSchema.safeParse({ target: { project } }).success).toBe(true);
    expect(gitStatusParamsSchema.safeParse({ target: { session } }).success).toBe(true);
  });

  test.each([
    ["both", { project, session }],
    ["neither", {}],
    ["an id that is not an entity id", { project: "" }],
  ])("%s is invalid", (_, target) => {
    expect(gitStatusParamsSchema.safeParse({ target }).success).toBe(false);
    expect(
      gitDiffParamsSchema.safeParse({ target, path: "src/app.ts", side: "unstaged" }).success,
    ).toBe(false);
  });
});

describe("paths a client sends", () => {
  test.each([
    "src/app.ts",
    "a",
    ".gitignore",
    "src/.github/x",
    "a b/-x/:y",
    "tab\there",
    "line\nbreak",
    "ü/🐋",
  ])("%j is valid", (path) => {
    expect(gitPathSchema.safeParse(path).success).toBe(true);
  });

  test.each([
    ["an empty path", ""],
    ["a NUL character", "src/a\u0000b"],
    ["a leading slash", "/etc/passwd"],
    ["a trailing slash", "a/"],
    ["an empty part", "a//b"],
    ["a part `.`", "a/./b"],
    ["a leading `.`", "./a"],
    ["a part `..`", "../x"],
    ["a `..` inside", "a/../b"],
    ["a part `.git`", ".git/config"],
    ["a part `.git` in another case", "A/.GIT/config"],
    ["a last part `.git`", "a/.Git"],
  ])("%s is invalid", (_, path) => {
    expect(gitPathSchema.safeParse(path).success).toBe(false);
    expect(
      gitDiffParamsSchema.safeParse({ target: { project }, path, side: "staged" }).success,
    ).toBe(false);
    expect(
      gitDiffParamsSchema.safeParse({
        target: { project },
        path: "src/app.ts",
        oldPath: path,
        side: "staged",
      }).success,
    ).toBe(false);
  });

  test("4,096 characters are valid and 4,097 are not, counted as code points", () => {
    expect(gitPathSchema.safeParse("a".repeat(4096)).success).toBe(true);
    expect(gitPathSchema.safeParse("a".repeat(4097)).success).toBe(false);
    expect(gitPathSchema.safeParse("🐋".repeat(4096)).success).toBe(true);
    expect(gitPathSchema.safeParse("🐋".repeat(4097)).success).toBe(false);
  });
});

describe("git.diff params", () => {
  test("oldPath is taken on the staged side and refused on the unstaged side", () => {
    const params = (side: string) =>
      gitDiffParamsSchema.safeParse({
        target: { session },
        path: "src/server/routes.ts",
        oldPath: "src/routes.ts",
        side,
      }).success;
    expect(params("staged")).toBe(true);
    expect(params("unstaged")).toBe(false);
  });

  test("a side other than staged or unstaged is invalid", () => {
    expect(
      gitDiffParamsSchema.safeParse({ target: { project }, path: "a", side: "head" }).success,
    ).toBe(false);
  });
});

describe("git.status result", () => {
  test(`${maxGitStatusEntries} entries are valid and one more is not`, () => {
    const entries = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        kind: "untracked",
        path: `logs/${index}.txt`,
        submodule: false,
      }));
    expect(status({ entries: entries(1000), truncated: true })).toBe(true);
    expect(status({ entries: entries(1001), truncated: true })).toBe(false);
  });

  test("a gone upstream has no counts, and one that is not gone has both", () => {
    const upstream = (gone: boolean, ahead: number | null, behind: number | null) =>
      status({ upstream: { name: "origin/main", gone, ahead, behind } });
    expect(upstream(true, null, null)).toBe(true);
    expect(upstream(false, 2, 0)).toBe(true);
    expect(upstream(true, 2, 0)).toBe(false);
    expect(upstream(true, null, 0)).toBe(false);
    expect(upstream(true, 0, null)).toBe(false);
    expect(upstream(false, null, null)).toBe(false);
    expect(upstream(false, 2, null)).toBe(false);
  });

  test("the head is a 40 or 64 hex commit id, or null", () => {
    expect(status({ head: null })).toBe(true);
    expect(status({ head: "a".repeat(64) })).toBe(true);
    expect(status({ head: "a".repeat(39) })).toBe(false);
    expect(status({ head: head.toUpperCase() })).toBe(false);
  });

  test("oldPath is on a staged rename or copy, and only there", () => {
    expect(status({ entries: [changed({ staged: "renamed", oldPath: "src/old.ts" })] })).toBe(true);
    expect(status({ entries: [changed({ staged: "copied", oldPath: "src/old.ts" })] })).toBe(true);
    expect(status({ entries: [changed({ staged: "renamed" })] })).toBe(false);
    expect(status({ entries: [changed({ oldPath: "src/old.ts" })] })).toBe(false);
  });

  test("an entry's path follows the path rules", () => {
    expect(status({ entries: [changed({ path: "../x" })] })).toBe(false);
  });

  test.each([
    ["an unknown kind", { kind: "ignored", path: "dist/app.js", submodule: false }],
    ["an unknown staged value", changed({ staged: "unmerged" })],
    ["an unknown unstaged value", changed({ unstaged: "renamed" })],
    [
      "an unknown conflict",
      { kind: "conflicted", path: "a", conflict: "both-renamed", submodule: false },
    ],
  ])("an entry with %s is rejected", (_, entry) => {
    expect(status({ entries: [entry] })).toBe(false);
  });

  test("an unknown operation is rejected", () => {
    expect(status({ operation: "merge" })).toBe(true);
    expect(status({ operation: "am" })).toBe(false);
  });

  test("a folder that is not in a repository has a null repository", () => {
    expect(
      gitStatusResultSchema.safeParse({ folder: "/home/ada/notes", repository: null }).success,
    ).toBe(true);
  });
});

describe("git.diff result", () => {
  test(`${maxGitDiffLines} lines are valid and one more is not, across hunks`, () => {
    const hunks = (first: number, second: number) => [
      { oldStart: 1, newStart: 1, lines: lines(first) },
      { oldStart: 50000, newStart: 50000, lines: lines(second) },
    ];
    expect(diff({ added: 20000 }, textChange({ hunks: hunks(10000, 10000) }))).toBe(true);
    expect(diff({ added: 20001 }, textChange({ hunks: hunks(10000, 10001) }))).toBe(false);
  });

  test(`a line of ${maxGitDiffLineLength} characters is valid and one more is not, counted as code points`, () => {
    const line = (text: string) =>
      diff({}, textChange({ hunks: [{ oldStart: 1, newStart: 1, lines: lines(1, text) }] }));
    expect(line("x".repeat(10000))).toBe(true);
    expect(line("x".repeat(10001))).toBe(false);
    expect(line("🐋".repeat(10000))).toBe(true);
    expect(line("🐋".repeat(10001))).toBe(false);
  });

  test("lines that are shown are not binary, and lines that are not shown are", () => {
    expect(diff({ shown: "binary", added: null, removed: null }, hiddenChange)).toBe(true);
    expect(diff({ shown: true, added: null, removed: null }, hiddenChange)).toBe(false);
    expect(diff({ shown: true, added: 0, removed: 0 }, hiddenChange)).toBe(false);
    expect(diff({ shown: "too-large" })).toBe(false);
  });

  test("lines that are shown have counts", () => {
    expect(diff({ added: null })).toBe(false);
    expect(diff({ removed: null })).toBe(false);
  });

  test("a binary file has no counts", () => {
    expect(diff({ shown: "binary", added: 1, removed: null }, hiddenChange)).toBe(false);
    expect(diff({ shown: "binary", added: null, removed: 1 }, hiddenChange)).toBe(false);
  });

  test("an unknown shown value is rejected", () => {
    expect(diff({ shown: "not-utf8" }, hiddenChange)).toBe(true);
    expect(diff({ shown: "generated" }, hiddenChange)).toBe(false);
    expect(diff({ shown: false }, hiddenChange)).toBe(false);
  });

  test("the diff's paths follow the path rules", () => {
    expect(diff({}, textChange({ path: "/etc/passwd" }))).toBe(false);
    expect(diff({}, textChange({ change: "renamed", path: "src/b.ts", oldPath: "src/a.ts" }))).toBe(
      true,
    );
    expect(diff({}, textChange({ change: "renamed", path: "src/b.ts", oldPath: "../a.ts" }))).toBe(
      false,
    );
  });
});

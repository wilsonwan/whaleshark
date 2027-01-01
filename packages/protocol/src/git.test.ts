import { describe, expect, test } from "vite-plus/test";
import {
  gitCommitParamsSchema,
  gitDiffParamsSchema,
  gitDiffResultSchema,
  gitPathSchema,
  gitPathsParamsSchema,
  gitStatusParamsSchema,
  gitStatusResultSchema,
  gitWhitespaceOnlyParamsSchema,
  maxGitDiffLines,
  maxGitWhitespaceOnly,
} from "./git.ts";
import { methods } from "./methods.ts";

const project = "3b9e1f4a-62c8-4d0e-a7b5-8c1d2e3f4a5b";
const session = "8e2d4c6a-1f3b-4a5c-9d7e-0b1c2d3e4f5a";

test("commit lookup accepts only lowercase hexadecimal prefixes and leaves pagination alone", () => {
  const schema = methods["git.commits"].params;
  const page = { target: { session }, offset: 50 };
  expect(schema.parse(page)).toEqual(page);
  for (const lookup of ["abcdef0", "1".repeat(64)])
    expect(schema.parse({ ...page, lookup }).lookup).toBe(lookup);
  for (const lookup of ["abcdef", "ABCDEFA", "0".repeat(65), "HEAD~10", 1234567])
    expect(schema.safeParse({ ...page, lookup }).success).toBe(false);
});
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

describe("the target", () => {
  test.each([
    ["both", { project, session }],
    ["neither", {}],
  ])("%s is invalid", (_, target) => {
    expect(gitStatusParamsSchema.safeParse({ target }).success).toBe(false);
    expect(
      gitDiffParamsSchema.safeParse({ target, path: "src/app.ts", side: "unstaged" }).success,
    ).toBe(false);
  });
});

describe("paths a client sends", () => {
  test.each([".gitignore", "src/.github/x", "line\nbreak"])("%j is valid", (path) => {
    expect(gitPathSchema.safeParse(path).success).toBe(true);
  });

  test.each([
    ["a NUL character", "src/a\u0000b"],
    ["a leading slash", "/etc/passwd"],
    ["a part `.`", "a/./b"],
    ["a part `..`", "../x"],
    ["a part `.git` in another case", "A/.GIT/config"],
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
});

describe("git.whitespaceOnly", () => {
  const read = (params: object) =>
    gitWhitespaceOnlyParamsSchema.safeParse({ target: { session }, ...params }).success;

  test("takes a full commit id on the commit side, and only there", () => {
    for (const side of ["staged", "unstaged", "base"]) {
      expect(read({ side })).toBe(true);
      expect(read({ side, commit: head })).toBe(false);
    }
    expect(read({ side: "commit" })).toBe(false);
    expect(read({ side: "commit", commit: "HEAD" })).toBe(false);
    expect(read({ side: "commit", commit: head })).toBe(true);
    expect(read({ side: "other" })).toBe(false);
    expect(read({})).toBe(false);
  });

  test("answers with at most 2,000 paths and whether there may be more", () => {
    const { result } = methods["git.whitespaceOnly"];
    const paths = Array.from({ length: maxGitWhitespaceOnly }, (_, at) => `src/${at}.ts`);
    expect(result.safeParse({ paths, more: true }).success).toBe(true);
    expect(result.safeParse({ paths: [...paths, "a"], more: true }).success).toBe(false);
    expect(result.safeParse({ paths: ["/a"], more: false }).success).toBe(false);
    expect(result.safeParse({ paths: [] }).success).toBe(false);
  });
});

describe("git.diff params", () => {
  test("only commit diffs take a full commit id", () => {
    const params = { target: { session }, path: "note", side: "commit" };
    expect(gitDiffParamsSchema.safeParse(params).success).toBe(false);
    expect(gitDiffParamsSchema.safeParse({ ...params, commit: "HEAD" }).success).toBe(false);
    expect(gitDiffParamsSchema.safeParse({ ...params, commit: head }).success).toBe(true);
    expect(gitDiffParamsSchema.safeParse({ ...params, side: "base", commit: head }).success).toBe(
      false,
    );
  });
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
});

describe("git.status result", () => {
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

  test("oldPath is on a staged rename or copy, and only there", () => {
    expect(status({ entries: [changed({ staged: "renamed", oldPath: "src/old.ts" })] })).toBe(true);
    expect(status({ entries: [changed({ staged: "copied", oldPath: "src/old.ts" })] })).toBe(true);
    expect(status({ entries: [changed({ staged: "renamed" })] })).toBe(false);
    expect(status({ entries: [changed({ oldPath: "src/old.ts" })] })).toBe(false);
  });

  test("an entry's path follows the path rules", () => {
    expect(status({ entries: [changed({ path: "../x" })] })).toBe(false);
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

describe("git.stage and git.unstage params", () => {
  const parse = (fields: Record<string, unknown>) =>
    gitPathsParamsSchema.safeParse({ target: { project }, ...fields }).success;

  test("no path twice", () => {
    expect(parse({ paths: ["a", "b", "a"] })).toBe(false);
    expect(parse({ paths: ["a", "A"] })).toBe(true);
  });

  test("a path that breaks the path rules is invalid", () => {
    expect(parse({ paths: ["src/app.ts", "../x"] })).toBe(false);
    expect(parse({ paths: ["/etc/passwd"] })).toBe(false);
    expect(parse({ paths: ["a/.git/b"] })).toBe(false);
  });

  test("paths and all are not both, and not neither", () => {
    expect(parse({ paths: ["a"], all: true })).toBe(false);
    expect(parse({})).toBe(false);
    expect(parse({ all: true })).toBe(true);
  });
});

describe("git.commit params", () => {
  const parse = (message: string) =>
    gitCommitParamsSchema.safeParse({ target: { session }, message });

  test("the message is trimmed at both ends", () => {
    const parsed = parse("  Add login\n\nBody\n \t");
    expect(parsed.success && parsed.data.message).toBe("Add login\n\nBody");
  });

  test("a message of only white space fails with the message to write one", () => {
    const parsed = parse(" \n\t ");
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => issue.message)).toEqual([
      "Write a commit message first.",
    ]);
  });

  test("the spaces around a message do not count towards the limit", () => {
    expect(parse(` ${"a".repeat(20_000)} `).success).toBe(true);
  });
});

test("status preserves a zero push count and rejects negative counts", () => {
  const result = gitStatusResultSchema.parse({
    folder: "/home/ada/code/api",
    repository: repository({ pushAhead: 0, pushBehind: 1 }),
  });
  expect(result.repository).toMatchObject({ pushAhead: 0, pushBehind: 1 });
  expect(status({ pushBehind: -1 })).toBe(false);
  expect(status({ pushAhead: -1 })).toBe(false);
});

test("branch review accepts exact local and remote choices and keeps commit reads separate", () => {
  const target = { session };
  const comparison = { name: "topic/note", remote: null };
  const files = methods["git.baseFiles"];
  expect(files.params.parse({ target })).toEqual({ target });
  expect(files.params.safeParse({ target, details: true }).success).toBe(false);
  expect(files.params.safeParse({ target, comparison, commit: head }).success).toBe(false);
  files.params.parse({ target, commit: head, details: true });
  const row = { path: "new", oldPath: "old", change: "renamed" };
  files.result.parse({
    base: head,
    files: [row],
    more: false,
    details: { message: "One\n\nTwo", author: "Ada", authoredAt: 12 },
  });
  expect(
    files.result.safeParse({ base: head, files: [{ path: "new", change: "renamed" }], more: false })
      .success,
  ).toBe(false);
  methods["git.branches"].params.parse({ target, forComparison: true });
  expect(methods["git.branches"].params.safeParse({ target, forComparison: false }).success).toBe(
    false,
  );
  for (const value of ["auto", comparison, { name: "main", remote: "team" }]) {
    files.params.parse({ target, comparison: value });
    methods["git.commits"].params.parse({ target, offset: 0, comparison: value });
    const side = { side: "base", comparison: value };
    gitWhitespaceOnlyParamsSchema.parse({ target, ...side });
    gitDiffParamsSchema.parse({ target, ...side, path: "a", more: [row] });
    methods["images.read"].params.parse({
      source: { kind: "change", session, ...side, path: "a", end: "before" },
    });
  }
  for (const name of ["main~1", "HEAD", "a..b", "a^", "branch@{1}", "-foo"]) {
    expect(files.params.safeParse({ target, comparison: { ...comparison, name } }).success).toBe(
      false,
    );
    expect(
      files.params.safeParse({ target, comparison: { ...comparison, remote: name } }).success,
    ).toBe(false);
  }
  gitDiffParamsSchema.parse({
    target,
    side: "commit",
    commit: head,
    path: "b",
    oldPath: "a",
    more: [row],
  });
  for (const side of ["staged", "unstaged", "commit"]) {
    const bad = { target, side, comparison, ...(side === "commit" && { commit: head }) };
    expect(gitDiffParamsSchema.safeParse({ ...bad, path: "a" }).success).toBe(false);
    expect(gitWhitespaceOnlyParamsSchema.safeParse(bad).success).toBe(false);
    expect(
      methods["images.read"].params.safeParse({
        source: {
          kind: "change",
          session,
          path: "a",
          end: "after",
          side,
          comparison,
          ...(side === "commit" && { commit: head }),
        },
      }).success,
    ).toBe(false);
  }
  methods["git.commits"].result.parse({ scope: "history", base: null, commits: [], more: false });
});

test("turn reviews take a session and starting sequence, never object ids or paths outside the repository", () => {
  const list = methods["git.turnChanges"].params;
  expect(list.parse({ session })).toEqual({ session });
  expect(list.parse({ session, turn: 3 }).turn).toBe(3);
  expect(list.safeParse({ session, turn: 0 }).success).toBe(false);
  expect(list.safeParse({ session, tree: head }).success).toBe(false);
  const diff = methods["git.turnDiff"].params;
  const file = { session, turn: 3, path: "src/code.ts" };
  expect(diff.parse(file)).toEqual(file);
  for (const path of ["../elsewhere", "/other/file", "a/../b", ""])
    expect(diff.safeParse({ ...file, path }).success).toBe(false);
  expect(diff.safeParse({ ...file, commit: head }).success).toBe(false);
  expect(diff.safeParse({ session, path: file.path }).success).toBe(false);
});

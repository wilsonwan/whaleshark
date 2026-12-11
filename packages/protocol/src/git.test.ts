import { describe, expect, test } from "vite-plus/test";
import { messageExamples, methodExamples } from "./examples.ts";
import { errorCode } from "./messages.ts";
import { methods } from "./methods.ts";
import {
  gitCommitParamsSchema,
  gitCommitResultSchema,
  gitDiffParamsSchema,
  gitDiffResultSchema,
  gitPathSchema,
  gitPathsParamsSchema,
  gitPullResultSchema,
  gitPushResultSchema,
  gitStatusParamsSchema,
  gitStatusResultSchema,
  gitTargetParamsSchema,
  gitWriteResultSchema,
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

const writeMethods = [
  "git.stage",
  "git.unstage",
  "git.commit",
  "git.fetch",
  "git.pull",
  "git.push",
] as const;
const newCodes = [
  errorCode.operationInProgress,
  errorCode.noBranch,
  errorCode.nothingToCommit,
  errorCode.noUpstream,
  errorCode.noRemote,
  errorCode.hookFailed,
  errorCode.signingFailed,
  errorCode.diverged,
  errorCode.rejected,
  errorCode.authenticationFailed,
];

describe("git write examples", () => {
  test.each(writeMethods)("every example of %s parses", (name) => {
    for (const example of methodExamples[name].params) {
      expect(methods[name].params.parse(example)).toEqual(example);
    }
    for (const example of methodExamples[name].result) {
      expect(methods[name].result.parse(example)).toEqual(example);
    }
  });

  test("the stage and unstage examples hold paths and all, with a space and a leading dash", () => {
    for (const name of ["git.stage", "git.unstage"] as const) {
      const params = methodExamples[name].params.map((example) =>
        gitPathsParamsSchema.parse(example),
      );
      expect(params.some((found) => found.all === true)).toBe(true);
      const paths = params.flatMap((found) => found.paths ?? []);
      expect(paths.some((path) => path.includes(" "))).toBe(true);
      expect(paths.some((path) => path.startsWith("-"))).toBe(true);
    }
  });

  test("the write results hold a status and a null status", () => {
    for (const name of writeMethods) {
      const found = methodExamples[name].result.map(
        (example) => (example as { status: unknown }).status,
      );
      expect(found.some((value) => value === null)).toBe(true);
      expect(found.some((value) => value !== null)).toBe(true);
    }
  });

  test("the pull examples hold updated true and false", () => {
    const updated = methodExamples["git.pull"].result.map(
      (example) => gitPullResultSchema.parse(example).updated,
    );
    expect(new Set(updated)).toEqual(new Set([true, false]));
  });

  test("the commit examples hold a message of several lines", () => {
    const messages = methodExamples["git.commit"].params.map(
      (example) => gitCommitParamsSchema.parse(example).message,
    );
    expect(messages.some((message) => message.includes("\n"))).toBe(true);
  });

  test("the refusal examples hold every new code", () => {
    const codes = new Set(
      messageExamples.reply.map((example) => (example as { error?: { code: string } }).error?.code),
    );
    for (const code of newCodes) {
      expect(codes.has(code)).toBe(true);
    }
  });
});

describe("git.stage and git.unstage params", () => {
  const parse = (fields: Record<string, unknown>) =>
    gitPathsParamsSchema.safeParse({ target: { project }, ...fields }).success;
  const paths = (count: number) => Array.from({ length: count }, (_, index) => `f${index}.txt`);

  test("1 to 1,000 paths are valid", () => {
    expect(parse({ paths: paths(1) })).toBe(true);
    expect(parse({ paths: paths(1000) })).toBe(true);
  });

  test("0 paths and 1,001 paths are invalid", () => {
    expect(parse({ paths: [] })).toBe(false);
    expect(parse({ paths: paths(1001) })).toBe(false);
  });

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

  test("all must be true", () => {
    expect(parse({ all: false })).toBe(false);
    expect(parse({ paths: ["a"], all: false })).toBe(false);
    expect(parse({ all: "true" })).toBe(false);
  });

  test("the target is checked", () => {
    expect(gitPathsParamsSchema.safeParse({ target: {}, all: true }).success).toBe(false);
  });
});

describe("git.commit params", () => {
  const parse = (message: string) =>
    gitCommitParamsSchema.safeParse({ target: { session }, message });

  test("the message is trimmed at both ends", () => {
    const parsed = parse("  Add login\n\nBody\n \t");
    expect(parsed.success && parsed.data.message).toBe("Add login\n\nBody");
  });

  test.each(["", "  ", " \n\t "])("%j fails with the message to write one", (message) => {
    const parsed = parse(message);
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => issue.message)).toEqual([
      "Write a commit message first.",
    ]);
  });

  test("20,000 characters after trimming are valid and 20,001 are not", () => {
    expect(parse("a".repeat(20_000)).success).toBe(true);
    expect(parse("a".repeat(20_001)).success).toBe(false);
  });

  test("the spaces around a message do not count towards the limit", () => {
    expect(parse(` ${"a".repeat(20_000)} `).success).toBe(true);
  });

  test("characters are counted as code points", () => {
    expect(parse("🐋".repeat(20_000)).success).toBe(true);
    expect(parse("🐋".repeat(20_001)).success).toBe(false);
  });

  test("a message is required", () => {
    expect(gitCommitParamsSchema.safeParse({ target: { session } }).success).toBe(false);
  });
});

describe("git write results", () => {
  const id40 = "a".repeat(40);
  const id64 = "b".repeat(64);
  const written = { folder: "/home/ada/code/api", repository: null };

  test("status may be a status or null, and is required", () => {
    expect(gitWriteResultSchema.safeParse({ status: written }).success).toBe(true);
    expect(gitWriteResultSchema.safeParse({ status: null }).success).toBe(true);
    expect(gitWriteResultSchema.safeParse({}).success).toBe(false);
    expect(gitWriteResultSchema.safeParse({ status: { folder: "/x" } }).success).toBe(false);
  });

  test("a commit id is 40 or 64 lowercase hex characters", () => {
    const parse = (commit: string) =>
      gitCommitResultSchema.safeParse({ commit, status: null }).success;
    expect(parse(id40)).toBe(true);
    expect(parse(id64)).toBe(true);
    expect(parse("a".repeat(39))).toBe(false);
    expect(parse("a".repeat(41))).toBe(false);
    expect(parse("a".repeat(63))).toBe(false);
    expect(parse("A".repeat(40))).toBe(false);
    expect(parse("g".repeat(40))).toBe(false);
  });

  test("a push names its remote and branch, each at most 200 characters", () => {
    const parse = (remote: string, branch: string) =>
      gitPushResultSchema.safeParse({ remote, branch, status: null }).success;
    expect(parse("a".repeat(200), "main")).toBe(true);
    expect(parse("origin", "b".repeat(200))).toBe(true);
    expect(parse("a".repeat(201), "main")).toBe(false);
    expect(parse("origin", "b".repeat(201))).toBe(false);
    expect(parse("origin", "🐋".repeat(200))).toBe(true);
    expect(parse("origin", "🐋".repeat(201))).toBe(false);
  });

  test("a pull says whether the branch moved", () => {
    expect(gitPullResultSchema.safeParse({ updated: false, status: null }).success).toBe(true);
    expect(gitPullResultSchema.safeParse({ status: null }).success).toBe(false);
    expect(gitPullResultSchema.safeParse({ updated: "yes", status: null }).success).toBe(false);
  });

  test("fetch, pull and push take a target alone", () => {
    expect(gitTargetParamsSchema.safeParse({ target: { project } }).success).toBe(true);
    expect(gitTargetParamsSchema.safeParse({ target: {} }).success).toBe(false);
  });
});

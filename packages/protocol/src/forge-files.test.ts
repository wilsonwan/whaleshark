import { expect, test } from "vite-plus/test";
import { methodExamples } from "./examples.ts";
import { methods } from "./methods.ts";

const target = { project: "p" };
const number = 2 ** 31 - 1;
const path = "🌊".repeat(1024);
const cursor = "x".repeat(512);
const max = Number.MAX_SAFE_INTEGER;

test("forge files and start text validate paths, kinds, item numbers and cursors", () => {
  for (const method of ["forge.changedFiles", "forge.fileDiff", "forge.startText"] as const) {
    const { params } = methods[method];
    const input = { ...params.parse(methodExamples[method].params[0]), target, number };
    for (const n of [1, number]) expect(params.parse({ ...input, number: n }).number).toBe(n);
    for (const n of [0, -1, number + 1, 1.5, "1"])
      expect(params.safeParse({ ...input, number: n }).success).toBe(false);
  }
  const files = methods["forge.changedFiles"].params;
  expect(files.parse({ target, number, cursor }).cursor).toBe(cursor);
  for (const value of ["", "x\0", cursor + "x"])
    expect(files.safeParse({ target, number, cursor: value }).success).toBe(false);
  const diff = methods["forge.fileDiff"].params;
  for (const value of [path, "-rf", "{branch}/x", " a "])
    expect(diff.parse({ target, number, path: value }).path).toBe(value);
  for (const value of [
    path + "a",
    "x\0",
    "a\nb",
    "a/.Git/c",
    "../x",
    "/x",
    "x//y",
    "ghp_fake",
    "\udfff",
  ])
    expect(diff.safeParse({ target, number, path: value }).success).toBe(false);
  const start = methods["forge.startText"];
  expect(start.params.safeParse({ target, number, kind: "pr" }).success).toBe(false);
  const text = path.repeat(16);
  expect(start.result.parse({ text }).text).toBe(text);
  expect(start.result.safeParse({ text: text + "x" }).success).toBe(false);
});

test("only a pull request can ask for a worktree remote, and older replies still parse", () => {
  const start = methods["forge.startText"];
  const repository = { forge: "github", owner: "acme", name: "widget" };
  const params = { target, number, kind: "pullRequest", repository };
  expect(start.params.parse(params)).toEqual(params);
  expect(start.params.safeParse({ ...params, kind: "issue" }).success).toBe(false);
  const text = "Review";
  expect(start.result.parse({ text })).toEqual({ text });
  expect(start.result.parse({ text, remote: "team/up" }).remote).toBe("team/up");
  for (const remote of ["", "-bad", "a..b", "a".repeat(256)])
    expect(start.result.safeParse({ text, remote }).success).toBe(false);
});

test("a changed file page counts skipped rows and requires both paths exactly on renames", () => {
  const { result } = methods["forge.changedFiles"];
  const file = {
    change: "renamed",
    path,
    oldPath: "old",
    additions: max,
    deletions: max,
    binary: false,
  };
  const page = { items: Array(100).fill(file), next: cursor, filesCapped: false, unreadable: 0 };
  expect(result.parse(page)).toEqual(page);
  for (const fields of [
    { items: [...page.items, file] },
    { unreadable: 1 },
    { unreadable: -1 },
    { next: cursor + "x" },
  ])
    expect(result.safeParse({ ...page, ...fields }).success).toBe(false);
  for (const row of [
    { change: "added" },
    { oldPath: undefined },
    { oldPath: path + "a" },
    { additions: max + 1 },
    { deletions: -1 },
  ])
    expect(result.safeParse({ ...page, items: [{ ...file, ...row }] }).success).toBe(false);
});

test("only forge diffs allow unavailable and hidden counts are null only for binary", () => {
  const { result } = methods["forge.fileDiff"];
  const hidden = result.parse(methodExamples["forge.fileDiff"].result[1]);
  expect(methods["git.diff"].result.safeParse(hidden).success).toBe(false);
  for (const shown of ["unavailable", "too-large", "not-utf8"]) {
    const value = { ...hidden, shown };
    expect(result.parse(value)).toEqual(value);
    for (const fields of [{ added: null }, { removed: null }, { shown: "binary" }, { shown: true }])
      expect(result.safeParse({ ...value, ...fields }).success).toBe(false);
  }
  expect(result.parse({ ...hidden, shown: "binary", added: null, removed: null }).shown).toBe(
    "binary",
  );
  for (const change of [
    { linesOmitted: 1 },
    { hunks: [] },
    { path: path + "x" },
    { change: "renamed", oldPath: ".." },
  ])
    expect(result.safeParse({ ...hidden, diff: { ...hidden.diff, ...change } }).success).toBe(
      false,
    );
  const shown = result.parse(methodExamples["forge.fileDiff"].result[0]);
  const hunk = shown.diff.hunks![0]!;
  const lines = Array(19_999).fill({ kind: "added", text: "" });
  lines[0] = { kind: "added", text: "🌊".repeat(9999) };
  const valid = () =>
    result.safeParse({ ...shown, diff: { ...shown.diff, hunks: [{ ...hunk, lines }] } }).success;
  expect(valid()).toBe(true);
  lines[0].text += "x";
  expect(valid()).toBe(false);
  lines[0].text = "";
  lines.push(lines[0]);
  expect(valid()).toBe(false);
});

test("a previous look needs full commit IDs and a checked current comparison", () => {
  const since = "d".repeat(40);
  const comparison = {
    repository: { forge: "github", owner: "acme", name: "widget" },
    base: "main",
    headCommit: "a".repeat(40),
  };
  const diff = methods["forge.fileDiff"].params;
  const input = { target, number, path, since };
  expect(diff.safeParse(input).success).toBe(false);
  expect(diff.parse({ ...input, comparison }).since).toBe(since);
  expect(diff.safeParse({ ...input, comparison, since: "main" }).success).toBe(false);
});

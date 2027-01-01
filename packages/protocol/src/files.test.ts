import { describe, expect, test } from "vite-plus/test";
import {
  fileEntrySchema,
  filesFindResultSchema,
  filesListParamsSchema,
  filesListResultSchema,
  filesReadParamsSchema,
  filesReadLinkedParamsSchema,
  filesReadResultSchema,
  filesSearchParamsSchema,
  filesSearchResultSchema,
  maxFindPaths,
  maxSearchFiles,
  maxSearchLines,
  maxSearchLinesPerFile,
} from "./files.ts";
import { maxFrameLength } from "./frame.ts";
import { describeIssue, encodeMessage } from "./messages.ts";
import { methods } from "./methods.ts";
import { maxPathLength } from "./paths.ts";

const project = "3b9e1f4a-62c8-4d0e-a7b5-8c1d2e3f4a5b";
const target = { project };

const listing = (fields: Record<string, unknown> = {}) => ({
  path: "",
  entries: [],
  truncated: false,
  total: 0,
  complete: true,
  unlisted: 0,
  ignored: "none",
  ...fields,
});
const listed = (fields: Record<string, unknown> = {}) =>
  filesListResultSchema.safeParse(listing(fields)).success;
const entry = (fields: Record<string, unknown>) => fileEntrySchema.safeParse(fields).success;
const page = (fields: Record<string, unknown> = {}) =>
  filesReadResultSchema.safeParse({
    version: "1-2-3-4",
    size: 3,
    start: 0,
    next: null,
    content: { kind: "text", text: "abc" },
    ...fields,
  }).success;
const files = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ name: `f${index}`, kind: "file", size: 1 }));

describe("files.list", () => {
  test("a path is optional, and follows the rules of a Git path", () => {
    expect(filesListParamsSchema.safeParse({ target }).success).toBe(true);
    expect(filesListParamsSchema.safeParse({ target, path: "src/a b" }).success).toBe(true);
    for (const path of ["", "/etc", "a/", "a//b", "./a", "a/../b", ".git", "a/.GIT/b"]) {
      expect(filesListParamsSchema.safeParse({ target, path }).success).toBe(false);
    }
  });

  test("an entry's name is 1 to 4,096 characters of one part, never .git", () => {
    expect(entry({ name: "a".repeat(4096), kind: "folder" })).toBe(true);
    expect(entry({ name: "a".repeat(4097), kind: "folder" })).toBe(false);
    for (const name of ["", ".", "..", ".git", ".Git", "a/b", "a\u0000b"]) {
      expect(entry({ name, kind: "folder" })).toBe(false);
    }
    expect(entry({ name: ' -\n\t"\\‮ü', kind: "folder" })).toBe(true);
  });

  test("a link has a target only when it leads to something inside", () => {
    for (const to of ["file", "folder", "other"]) {
      expect(entry({ name: "a", kind: "link", link: { to, target: "b/c" } })).toBe(true);
      expect(entry({ name: "a", kind: "link", link: { to, target: "" } })).toBe(true);
    }
    for (const to of ["outside", "broken"]) {
      expect(entry({ name: "a", kind: "link", link: { to, target: null } })).toBe(true);
      expect(entry({ name: "a", kind: "link", link: { to, target: "b" } })).toBe(false);
    }
    expect(entry({ name: "a", kind: "link", link: { to: "file", target: ".git/config" } })).toBe(
      false,
    );
  });

  test("entries, total and unlisted are bounded at their edges", () => {
    expect(listed({ entries: files(5000), total: 5000 })).toBe(true);
    expect(listed({ entries: files(5000 + 1), total: 5000 + 1 })).toBe(false);
    expect(listed({ total: 20_000 })).toBe(true);
    expect(listed({ total: 20_000 + 1 })).toBe(false);
    expect(listed({ total: 20_000, unlisted: 20_000 })).toBe(true);
    expect(listed({ total: 1, entries: files(1), unlisted: 1 })).toBe(false);
  });

  test("ignored marks come only with ignored marked, and an unknown state is rejected", () => {
    const ignoredFile = { name: "x.log", kind: "file", size: 1, ignored: true };
    expect(listed({ entries: [ignoredFile], total: 1, ignored: "marked" })).toBe(true);
    expect(listed({ entries: [ignoredFile], total: 1, ignored: "unknown" })).toBe(false);
    expect(listed({ ignored: "partial" })).toBe(false);
  });
});

describe("files.read", () => {
  test("a path into .git is refused with a message that does not hold it", () => {
    const parsed = filesReadParamsSchema.safeParse({ target, path: "secret-name/.git/config" });
    expect(parsed.success).toBe(false);
    expect(describeIssue(parsed.error!, "params")).not.toContain("secret-name");
  });

  test("the version, the text and the page are bounded at their edges", () => {
    expect(page({ version: "v".repeat(200) })).toBe(true);
    expect(page({ version: "v".repeat(200 + 1) })).toBe(false);
    expect(page({ content: { kind: "text", text: "a".repeat(1024 * 1024) } })).toBe(true);
    expect(page({ content: { kind: "text", text: "a".repeat(1024 * 1024 + 1) } })).toBe(false);
    expect(page({ size: 4e6, start: 10, next: 10 + 1024 * 1024 })).toBe(true);
    expect(page({ size: 4e6, start: 10, next: 11 + 1024 * 1024 })).toBe(false);
    expect(page({ start: 10, next: 10 })).toBe(false);
  });

  test("an unknown content kind is rejected, and unchanged has no next page", () => {
    expect(page({ content: { kind: "image" } })).toBe(false);
    expect(page({ content: { kind: "unchanged" } })).toBe(true);
    expect(page({ size: 4e6, next: 5, content: { kind: "unchanged" } })).toBe(false);
  });
});

const searchParams = (fields: Record<string, unknown> = {}) =>
  filesSearchParamsSchema.safeParse({ target, query: "todo", ...fields });
const searchLine = (fields: Record<string, unknown> = {}) => ({
  line: 1,
  text: "a todo",
  cut: "none",
  column: 2,
  length: 4,
  ...fields,
});
const searchFile = (fields: Record<string, unknown> = {}) => ({
  path: "a.ts",
  lines: [searchLine()],
  more: 0,
  ...fields,
});
const searched = (fields: Record<string, unknown> = {}) =>
  filesSearchResultSchema.safeParse({ files: [], complete: true, skipped: 0, ...fields }).success;
const searchedLine = (fields: Record<string, unknown>) =>
  searched({ files: [searchFile({ lines: [searchLine(fields)] })] });
const searchFiles = (count: number, lines: number) =>
  Array.from({ length: count }, (_, index) =>
    searchFile({
      path: `f${index}`,
      lines: Array.from({ length: lines }, (_, line) => searchLine({ line: line + 1 })),
    }),
  );

describe("files.search", () => {
  test("the query holds no NUL and no line end, and the refusal does not hold it", () => {
    for (const query of ["a\u0000b", "a\nb", "a\rb", "\n", "ab\r\n"]) {
      expect(searchParams({ query }).success).toBe(false);
    }
    expect(searchParams({ query: "a\tb\u2028\u0085 ü\\" }).success).toBe(true);
    const parsed = searchParams({ query: "secret-query\n" });
    expect(parsed.success).toBe(false);
    expect(describeIssue(parsed.error!, "params")).not.toContain("secret-query");
  });

  test("the flags are booleans and absent by default, and the path follows the rules of a Git path", () => {
    expect(searchParams().success).toBe(true);
    expect(searchParams({ regex: true, caseSensitive: false, path: "src/a b" }).success).toBe(true);
    for (const fields of [{ regex: "yes" }, { caseSensitive: 1 }, { path: "" }, { path: ".git" }]) {
      expect(searchParams(fields).success).toBe(false);
    }
  });

  test("the column and the length keep the match inside the text, in UTF-16 units", () => {
    expect(searchedLine({ text: "ab", column: 2, length: 0 })).toBe(true);
    expect(searchedLine({ text: "ab", column: 3, length: 0 })).toBe(false);
    expect(searchedLine({ text: "", column: 0, length: null })).toBe(true);
    expect(searchedLine({ text: "", column: 1, length: null })).toBe(false);
    expect(searchedLine({ text: "ab", column: 1, length: 1 })).toBe(true);
    expect(searchedLine({ text: "ab", column: 1, length: 2 })).toBe(false);
    expect(searchedLine({ text: "😀", column: 0, length: 2 })).toBe(true);
    expect(searchedLine({ text: "😀", column: 0, length: 3 })).toBe(false);
    expect(searchedLine({ text: "😀", column: 2, length: null })).toBe(true);
    expect(searchedLine({ text: "ab", column: 1, length: null })).toBe(true);
    expect(searchedLine({ column: -1 })).toBe(false);
    expect(searchedLine({ length: -1 })).toBe(false);
  });

  test("a result has at most 500 files and 2,000 lines in all", () => {
    expect(searched({ files: searchFiles(maxSearchFiles, 1) })).toBe(true);
    expect(searched({ files: searchFiles(maxSearchFiles + 1, 1) })).toBe(false);
    expect(searched({ files: searchFiles(maxSearchLines / maxSearchLinesPerFile, 100) })).toBe(
      true,
    );
    expect(
      searched({
        files: [...searchFiles(maxSearchLines / maxSearchLinesPerFile, 100), searchFile()],
      }),
    ).toBe(false);
    expect(searched({ files: searchFiles(maxSearchFiles, 4) })).toBe(true);
    expect(searched({ files: searchFiles(maxSearchFiles, 5) })).toBe(false);
  });
});

const found = (fields: Record<string, unknown> = {}) =>
  filesFindResultSchema.safeParse({ paths: [], complete: true, ...fields }).success;

describe("files.find", () => {
  test("the largest result fits in one frame", () => {
    const largest = Array.from({ length: maxFindPaths }, (_, index) =>
      `${index}/`.padEnd(maxPathLength, "\u0001"),
    );
    expect(found({ paths: largest, folders: largest, complete: false })).toBe(true);
    const reply = encodeMessage({
      type: "reply",
      id: 1,
      result: { paths: largest, folders: largest, complete: false },
    });
    expect(reply.length).toBeLessThanOrEqual(maxFrameLength + 4);
  });
});

test("a linked read names a session item and one local absolute path with ordinary page bounds", () => {
  const request = {
    session: "s",
    item: "i",
    path: "/" + "a".repeat(maxPathLength - 1),
    offset: 0,
    known: "v",
  };
  expect(filesReadLinkedParamsSchema.parse(request)).toEqual(request);
  for (const change of [
    { item: "" },
    { session: "" },
    { offset: -1 },
    { known: "v".repeat(201) },
    ...["file", "//host/name", "/a/../b", "/a/.Git/config", "/a\0", request.path + "a"].map(
      (path) => ({ path }),
    ),
  ])
    expect(filesReadLinkedParamsSchema.safeParse({ ...request, ...change }).success).toBe(false);
  const linked = methods["files.readLinked"];
  expect(linked.params).toBe(filesReadLinkedParamsSchema);
  expect(linked.result).toBe(filesReadResultSchema);
  const result = {
    version: "v",
    start: 0,
    next: null,
    size: 3,
    content: { kind: "text", text: "abc" },
  };
  expect(linked.result.parse(result)).toEqual(result);
  expect(
    linked.result.safeParse({ ...result, content: { kind: "text", text: "x".repeat(1048577) } })
      .success,
  ).toBe(false);
});

import { describe, expect, test } from "vite-plus/test";
import { methodExamples } from "./examples.ts";
import {
  fileEntrySchema,
  filesFindParamsSchema,
  filesFindResultSchema,
  filesListParamsSchema,
  filesListResultSchema,
  filesReadParamsSchema,
  filesReadResultSchema,
  filesSearchParamsSchema,
  filesSearchResultSchema,
  maxFindPaths,
  maxFindQueryLength,
  maxSearchFiles,
  maxSearchLineLength,
  maxSearchLines,
  maxSearchLinesPerFile,
  maxSearchQueryLength,
  searchCuts,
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

describe("files examples", () => {
  test.each(["files.list", "files.read"] as const)("every example of %s parses", (name) => {
    const params = name === "files.list" ? filesListParamsSchema : filesReadParamsSchema;
    const result = name === "files.list" ? filesListResultSchema : filesReadResultSchema;
    for (const example of methodExamples[name].params) {
      expect(params.parse(example)).toEqual(example);
    }
    for (const example of methodExamples[name].result) {
      expect(result.parse(example)).toEqual(example);
    }
  });

  test("the listings hold a cut one, each ignored state, each kind and each link", () => {
    const results = methodExamples["files.list"].result.map((example) =>
      filesListResultSchema.parse(example),
    );
    expect(
      results.some(
        (result) => result.truncated && !result.complete && result.entries.length === 5000,
      ),
    ).toBe(true);
    expect(new Set(results.map((result) => result.ignored))).toEqual(
      new Set(["marked", "none", "unknown"]),
    );
    const entries = results.flatMap((result) => result.entries);
    expect(new Set(entries.map((found) => found.kind))).toEqual(
      new Set(["folder", "file", "link", "other"]),
    );
    expect(
      new Set(entries.flatMap((found) => (found.kind === "link" ? [found.link.to] : []))),
    ).toEqual(new Set(["file", "folder", "other", "outside", "broken"]));
    expect(entries.some((found) => found.ignored)).toBe(true);
  });

  test("the reads hold each content kind, a first page with a next one, and a last page", () => {
    const results = methodExamples["files.read"].result.map((example) =>
      filesReadResultSchema.parse(example),
    );
    expect(new Set(results.map((result) => result.content.kind))).toEqual(
      new Set(["text", "binary", "not-utf8", "unchanged"]),
    );
    expect(results.some((result) => result.start === 0 && result.next !== null)).toBe(true);
    expect(results.some((result) => result.start > 0 && result.next === null)).toBe(true);
  });
});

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

  test("a file has a size, a link has a link, and an unknown kind is rejected", () => {
    expect(entry({ name: "a", kind: "file", size: 0 })).toBe(true);
    expect(entry({ name: "a", kind: "file" })).toBe(false);
    expect(entry({ name: "a", kind: "file", size: -1 })).toBe(false);
    expect(entry({ name: "a", kind: "link" })).toBe(false);
    expect(entry({ name: "a", kind: "socket" })).toBe(false);
    expect(entry({ name: "a", kind: "link", link: { to: "device", target: null } })).toBe(false);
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
  test("offset is an integer from 0, and known is a version", () => {
    const read = (fields: Record<string, unknown>) =>
      filesReadParamsSchema.safeParse({ target, path: "a", ...fields }).success;
    expect(read({})).toBe(true);
    expect(read({ offset: 0 })).toBe(true);
    expect(read({ offset: Number.MAX_SAFE_INTEGER })).toBe(true);
    expect(read({ offset: -1 })).toBe(false);
    expect(read({ offset: 1.5 })).toBe(false);
    expect(read({ known: "v".repeat(200) })).toBe(true);
    expect(read({ known: "v".repeat(200 + 1) })).toBe(false);
    expect(read({ known: "" })).toBe(false);
  });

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
  test("every example parses, and the examples hold each kind of result", () => {
    for (const example of methodExamples["files.search"].params) {
      expect(filesSearchParamsSchema.parse(example)).toEqual(example);
    }
    const results = methodExamples["files.search"].result.map((example) =>
      filesSearchResultSchema.parse(example),
    );
    const lines = results.flatMap((result) => result.files.flatMap((file) => file.lines));
    expect(new Set(lines.map((found) => found.cut))).toEqual(new Set(searchCuts));
    expect(lines.some((found) => found.length === null)).toBe(true);
    expect(lines.some((found) => found.length !== null)).toBe(true);
    expect(lines.some((found) => found.text === "")).toBe(true);
    expect(results.some((result) => !result.complete)).toBe(true);
    expect(results.some((result) => result.files.length === 0 && result.complete)).toBe(true);
    expect(results.some((result) => result.skipped > 0)).toBe(true);
    expect(
      results.some((result) =>
        result.files.some(
          (file) => file.lines.length === maxSearchLinesPerFile && file.more === 4900,
        ),
      ),
    ).toBe(true);
    const params = methodExamples["files.search"].params.map((example) =>
      filesSearchParamsSchema.parse(example),
    );
    expect(params.some((found) => found.regex === true)).toBe(true);
    expect(params.some((found) => found.regex === undefined)).toBe(true);
    expect(params.some((found) => found.path !== undefined)).toBe(true);
  });

  test("the query is 1 to 1,000 characters, counted as code points", () => {
    expect(searchParams({ query: "" }).success).toBe(false);
    expect(searchParams({ query: "a" }).success).toBe(true);
    expect(searchParams({ query: "a".repeat(maxSearchQueryLength) }).success).toBe(true);
    expect(searchParams({ query: "a".repeat(maxSearchQueryLength + 1) }).success).toBe(false);
    expect(searchParams({ query: "😀".repeat(maxSearchQueryLength) }).success).toBe(true);
    expect(searchParams({ query: "😀".repeat(maxSearchQueryLength + 1) }).success).toBe(false);
    expect(maxSearchQueryLength).toBe(1000);
  });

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

  test("an unknown cut is rejected", () => {
    for (const cut of searchCuts) expect(searchedLine({ cut })).toBe(true);
    for (const cut of ["middle", "None", "", 0, null]) expect(searchedLine({ cut })).toBe(false);
  });

  test("a line's text is 0 to 400 characters, counted as code points", () => {
    const text = (size: number, unit = "a") => ({ text: unit.repeat(size), column: 0, length: 0 });
    expect(searchedLine(text(0))).toBe(true);
    expect(searchedLine(text(maxSearchLineLength))).toBe(true);
    expect(searchedLine(text(maxSearchLineLength + 1))).toBe(false);
    expect(searchedLine(text(maxSearchLineLength, "😀"))).toBe(true);
    expect(searchedLine(text(maxSearchLineLength + 1, "😀"))).toBe(false);
    expect(maxSearchLineLength).toBe(400);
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

  test("a line number is from 1, and a file has 1 to 100 lines, a path and a count of more", () => {
    expect(searchedLine({ line: 1 })).toBe(true);
    expect(searchedLine({ line: 0 })).toBe(false);
    expect(searchedLine({ line: 1.5 })).toBe(false);
    const lines = (count: number) => Array.from({ length: count }, () => searchLine());
    expect(searched({ files: [searchFile({ lines: lines(0) })] })).toBe(false);
    expect(searched({ files: [searchFile({ lines: lines(maxSearchLinesPerFile) })] })).toBe(true);
    expect(searched({ files: [searchFile({ lines: lines(maxSearchLinesPerFile + 1) })] })).toBe(
      false,
    );
    expect(searched({ files: [searchFile({ more: 4900 })] })).toBe(true);
    expect(searched({ files: [searchFile({ more: -1 })] })).toBe(false);
    for (const path of ["", "/a", "a/", ".git/a", "a/.GIT/b"]) {
      expect(searched({ files: [searchFile({ path })] })).toBe(false);
    }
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

  test("skipped is a count, and complete is a boolean", () => {
    expect(searched({ skipped: 7 })).toBe(true);
    expect(searched({ skipped: -1 })).toBe(false);
    expect(searched({ complete: "yes" })).toBe(false);
  });
});

const findParams = (fields: Record<string, unknown> = {}) =>
  filesFindParamsSchema.safeParse({ target, query: "rdme", ...fields });
const found = (fields: Record<string, unknown> = {}) =>
  filesFindResultSchema.safeParse({ paths: [], complete: true, ...fields }).success;

describe("files.find", () => {
  test("is in the method table with these schemas", () => {
    expect(methods["files.find"]).toEqual({
      params: filesFindParamsSchema,
      result: filesFindResultSchema,
    });
  });

  test("every example parses, and the examples hold each kind of params and a cut result", () => {
    const params = methodExamples["files.find"].params.map((example) =>
      filesFindParamsSchema.parse(example),
    );
    expect(params).toEqual(methodExamples["files.find"].params);
    expect(params.some((example) => example.target.project !== undefined)).toBe(true);
    expect(params.some((example) => example.target.session !== undefined)).toBe(true);
    expect(params.some((example) => example.query === "")).toBe(true);
    const results = methodExamples["files.find"].result.map((example) =>
      filesFindResultSchema.parse(example),
    );
    expect(results).toEqual(methodExamples["files.find"].result);
    expect(results.some((result) => !result.complete)).toBe(true);
    expect(results.some((result) => result.paths.length === 0)).toBe(true);
  });

  test("the query is 0 to 200 characters, counted as code points", () => {
    expect(findParams({ query: "" }).success).toBe(true);
    expect(findParams({ query: "a".repeat(maxFindQueryLength) }).success).toBe(true);
    expect(findParams({ query: "a".repeat(maxFindQueryLength + 1) }).success).toBe(false);
    expect(findParams({ query: "\u{1F600}".repeat(maxFindQueryLength) }).success).toBe(true);
    expect(findParams({ query: "\u{1F600}".repeat(maxFindQueryLength + 1) }).success).toBe(false);
    expect(findParams({ query: 7 }).success).toBe(false);
    expect(findParams({ query: undefined }).success).toBe(false);
    expect(maxFindQueryLength).toBe(200);
  });

  test("the target names a session or a project, not both and not neither", () => {
    const session = "8e2d4c6a-1f3b-4a5c-9d7e-0b1c2d3e4f5a";
    expect(findParams({ target: { session } }).success).toBe(true);
    expect(findParams({ target: { project } }).success).toBe(true);
    expect(findParams({ target: { project, session } }).success).toBe(false);
    expect(findParams({ target: {} }).success).toBe(false);
  });

  test("a result has at most 50 paths, each a Git path", () => {
    const paths = (count: number) => Array.from({ length: count }, (_, index) => `f${index}`);
    expect(found({ paths: paths(maxFindPaths) })).toBe(true);
    expect(found({ paths: paths(maxFindPaths + 1) })).toBe(false);
    expect(maxFindPaths).toBe(50);
    for (const path of ["", "/a", "a/", ".git/a", "a/.GIT/b", "a/../b"]) {
      expect(found({ paths: [path] })).toBe(false);
    }
    expect(found({ paths: ["a b/‮c.txt"] })).toBe(true);
    expect(found({ complete: "yes" })).toBe(false);
  });

  test("the largest result fits in one frame", () => {
    const largest = Array.from({ length: maxFindPaths }, (_, index) =>
      `${index}/`.padEnd(maxPathLength, "\u0001"),
    );
    expect(found({ paths: largest, complete: false })).toBe(true);
    const reply = encodeMessage({
      type: "reply",
      id: 1,
      result: { paths: largest, complete: false },
    });
    expect(reply.length).toBeLessThanOrEqual(maxFrameLength + 4);
  });
});

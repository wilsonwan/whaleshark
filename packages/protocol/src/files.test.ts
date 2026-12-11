import { describe, expect, test } from "vite-plus/test";
import { methodExamples } from "./examples.ts";
import {
  fileEntrySchema,
  filesListParamsSchema,
  filesListResultSchema,
  filesReadParamsSchema,
  filesReadResultSchema,
} from "./files.ts";
import { describeIssue } from "./messages.ts";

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

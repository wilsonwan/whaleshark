import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FileChange } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { filesOnly } from "./files-only.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "files-only-")));
const folder = join(root, "shop");
mkdirSync(folder);
writeFileSync(join(root, "notes.md"), "");
writeFileSync(join(folder, "a.ts"), "");
symlinkSync(join(root, "notes.md"), join(folder, "link.md"));

const tool = (name: string, input: object | null) => ({
  subject: { kind: "tool" as const, name, input: input && JSON.stringify(input) },
});
const read = (path: string, more: object = {}) =>
  filesOnly(tool("Read", { file_path: path, ...more }), folder);
const change = (path: string, more: Partial<FileChange> = {}): FileChange => ({
  change: "modified",
  path,
  binary: false,
  hunks: [],
  linesOmitted: 0,
  ...more,
});
const edit = (changes: FileChange[], changesOmitted = 0) => ({
  subject: { kind: "edit" as const, changes, changesOmitted },
});

test("a request to read one file names it", () => {
  expect(read(join(folder, "a.ts"))).toEqual({ reads: join(folder, "a.ts") });
  expect(read("a.ts", { offset: 3, limit: 9 })).toEqual({ reads: "a.ts" });
  expect(filesOnly(tool("read", { action: "read", resources: ["a.ts"] }), folder)).toEqual({
    reads: "a.ts",
  });
});

test("a file outside the session's folder is marked, also behind a link or dots", () => {
  for (const path of [join(root, "notes.md"), "../notes.md", "link.md", "../shop-2/gone.ts"])
    expect(read(path)).toEqual({ reads: path, outside: true });
  expect(read("..notes.md")).toEqual({ reads: "..notes.md" });
  expect(filesOnly(tool("Read", { file_path: "/etc/hosts" }), undefined)).toEqual({
    reads: "/etc/hosts",
  });
});

test("a tool that may do anything else has no mark", () => {
  for (const request of [
    tool("Read", null),
    tool("Read", { file_path: 5 }),
    tool("Read", { file_path: " " }),
    tool("Read", { file_path: "x".repeat(20_000) }),
    tool("Read", { file_path: "a.ts", also: "delete it" }),
    tool("mcp__files__Read", { file_path: "a.ts" }),
    tool("read", { action: "read", resources: ["a.ts", "b.ts"] }),
    tool("read", { action: "read", resources: ["*.env"] }),
    tool("read", { action: "read", resources: ["a.ts"], metadata: { note: "all" } }),
    tool("read", { action: "write", resources: ["a.ts"] }),
    { subject: { kind: "command" as const, command: "cat a.ts" } },
  ])
    expect(filesOnly(request, folder)).toEqual({});
  expect(
    filesOnly(tool("Read", { file_path: "a.ts" }), folder, { more: "Runs outside the sandbox" }),
  ).toEqual({});
});

test("an edit is marked only when it shows every change and allows nothing more", () => {
  expect(filesOnly(edit([change("a.ts")]), folder)).toEqual({ edits: true });
  expect(filesOnly(edit([change("a.ts"), change("../b.ts")]), folder)).toEqual({ edits: true });
  expect(filesOnly(edit([change("../b.ts")]), folder)).toEqual({ edits: true, outside: true });
  const moved = change("../a.ts", { change: "renamed", oldPath: "a.ts" });
  expect(filesOnly(edit([moved]), folder)).toEqual({ edits: true });
  expect(filesOnly(edit([]), folder)).toEqual({});
  expect(filesOnly(edit([change("a.ts")], 2), folder)).toEqual({});
  expect(filesOnly(edit([change("a.ts", { linesOmitted: 4 })]), folder)).toEqual({});
  expect(filesOnly(edit([change("a.ts")]), folder, { more: "Runs outside the sandbox" })).toEqual(
    {},
  );
});

test("a whole-file replacement keeps its own question instead of joining ordinary edits", () => {
  expect(filesOnly(edit([change("a.ts")]), folder, { replacesFile: true })).toEqual({});
});

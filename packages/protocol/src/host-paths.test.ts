import { describe, expect, test } from "vite-plus/test";
import {
  hostBasename,
  hostParent,
  hostPathKey,
  hostPathKind,
  isInsideHostFolder,
  joinHostPath,
  unusableWindowsName,
} from "./host-paths.ts";

const share = "\\\\server\\share";
const longShare = "\\\\?\\UNC\\Server\\Share";
const longDrive = "\\\\?\\C:\\";

describe("absolute host paths", () => {
  test.each([
    ["/", "posix"],
    ["//server/share", "posix"],
    ["/C:\\folder", "posix"],
    ["C:\\", "drive"],
    ["d:/Code", "drive"],
    [longDrive + "Code", "drive"],
    [share, "unc"],
    [share + "\\Code", "unc"],
    [longShare + "\\Code", "unc"],
  ])("%s is %s", (path, kind) => {
    expect(hostPathKind(path)).toBe(kind);
  });

  test.each([
    "",
    "~",
    "relative/path",
    "C:",
    "C:folder",
    "1:/path",
    "aa:/path",
    "\\folder",
    "\\\\server",
    "\\\\server\\",
    "\\\\?\\C:folder",
    "\\\\?\\UNC\\server",
    "\\\\.\\pipe\\name",
  ])("%j has no absolute root", (path) => {
    expect(hostPathKind(path)).toBeUndefined();
  });
});

test("only Windows comparison keys fold case, separators, trailing separators and long prefixes", () => {
  for (const path of ["/A\\b/", "//A///", "/a/../b", "/e\u0301"])
    expect(hostPathKey(path)).toBe(path);
  expect(hostPathKey("c:/users/A/")).toBe(hostPathKey("C:\\Users\\a"));
  expect(hostPathKey(longDrive + "USERS/a")).toBe(hostPathKey("c:/users/a"));
  expect(hostPathKey(longShare + "\\Code\\")).toBe(hostPathKey("\\\\SERVER/share/code"));
  expect(hostPathKey(share)).toBe(hostPathKey(longShare.toLowerCase() + "/"));
});

test.each([
  ["C:\\a", "c:/A/", true],
  ["c:/a\\b", "C:\\A", true],
  [longDrive + "A\\b", "c:/a", true],
  ["c:/a", "C:\\", true],
  ["C:\\ab", "C:\\a", false],
  ["D:\\a", "C:\\a", false],
  [longShare + "\\dir", share, true],
  [share + "s\\dir", share, false],
  [share, "//server/share", false],
  ["C:/a", "/a", false],
  ["/a/b", "/a/", true],
  ["/a", "/a/", false],
  ["/A/b", "/a", false],
  ["/a\\b", "/a", false],
  ["relative/file", "relative", true],
])("inside(%j, %j) is %s", (path, folder, inside) => {
  expect(isInsideHostFolder(path, folder)).toBe(inside);
});

test.each(["/", "C:\\", "d:/", longDrive, share, longShare])("%s is a root", (root) => {
  expect(hostBasename(root)).toBe("");
  expect(hostParent(root)).toBeNull();
  expect(hostParent(joinHostPath(root, "one"))).toBe(root);
});

test.each([
  ["/tmp/", "a\\b", "/tmp/a\\b/end"],
  ["C:\\Work", "a/b", "C:\\Work\\a\\b\\end"],
  ["c:/Work/", "a\\b", "c:/Work/a/b/end"],
  [longDrive, "Work", longDrive + "Work\\end"],
  [longShare, "Work", longShare + "\\Work\\end"],
])("join keeps the spelling of %s", (folder, part, joined) => {
  expect(joinHostPath(folder, part, "end")).toBe(joined);
  expect(hostBasename(joined + "/")).toBe("end");
  expect(hostParent(joined)).toBe(joined.slice(0, -4));
});

test("a backslash can be part of a POSIX name", () => {
  expect(hostBasename("/work/a\\b/")).toBe("a\\b");
  expect(hostParent("/work/a\\b/")).toBe("/work");
});

test("Windows device names are reserved even before an extension", () => {
  for (const name of [
    "CON",
    "nul.txt",
    "Aux.Tar.gz",
    "PRN",
    "CoM1",
    "LPT9.pdf",
    "COM²",
    "lpt³",
    "conin$",
    "CONOUT$.txt",
    "nul .txt",
  ])
    expect(unusableWindowsName(name), name).toBe(true);
  for (const name of ["console", "lpt10", "com0", "x.nul", ".git", "my file", "é"])
    expect(unusableWindowsName(name), name).toBe(false);
});

test("Windows rejects empty names, forbidden characters and trailing dots or spaces", () => {
  for (const name of ["", ".", "..", "dir.", "dir "]) expect(unusableWindowsName(name)).toBe(true);
  for (const char of '<>:"/\\|?*\0\t\n\u001f')
    expect(unusableWindowsName("a" + char + "b")).toBe(true);
});

test("long drives need a literal prefix and resolved components", () => {
  expect(hostPathKind("\\\\?/C:\\Code")).toBeUndefined();
  expect(hostPathKind(longDrive + "..\\UNC\\s\\h")).toBeUndefined();
  expect(hostPathKind(longDrive + "work/./code")).toBeUndefined();
  expect(hostPathKind("C:\\..\\..")).toBe("drive");
});

test("long paths use backslashes throughout a join", () => {
  expect(joinHostPath("\\\\?\\C:/Code/", "a/b")).toBe(longDrive + "Code\\a\\b");
  expect(joinHostPath(longShare + "/Code", "a/b")).toBe(longShare + "\\Code\\a\\b");
});

test("containment compares unresolved parts literally", () => {
  expect(isInsideHostFolder("C:\\a\\..\\b", "C:\\a")).toBe(true);
  expect(isInsideHostFolder("C:\\a\\..\\b", "C:\\b")).toBe(false);
  expect(isInsideHostFolder("C:\\a\\\\b", "C:\\a\\b")).toBe(false);
  expect(isInsideHostFolder("C:\\a\\\\b", "C:\\a")).toBe(true);
});

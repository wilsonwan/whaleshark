import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { findProgram, pathFolders } from "./agent-program.ts";

let root: string;
let first: string;
let second: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ws-program-"));
  first = join(root, "first");
  second = join(root, "second", ".local", "bin");
  mkdirSync(first);
  mkdirSync(second, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function install(folder: string, name: string, mode = 0o755): string {
  const path = join(folder, name);
  writeFileSync(path, "#!/bin/sh\n");
  chmodSync(path, mode);
  return path;
}

describe("findProgram", () => {
  test("a program on the path is found", () => {
    const path = install(first, "claude");
    expect(findProgram("claude", [first, second])).toBe(path);
  });

  test("a program only in the second folder is found there", () => {
    const path = install(second, "claude");
    expect(findProgram("claude", [first, second])).toBe(path);
  });

  test("a program in neither folder is not found", () => {
    install(first, "other");
    expect(findProgram("claude", [first, second])).toBeUndefined();
  });

  test("a folder named like the program does not count", () => {
    mkdirSync(join(first, "claude"));
    expect(findProgram("claude", [first])).toBeUndefined();
  });

  test("a folder named like the program does not hide a program in a later folder", () => {
    mkdirSync(join(first, "claude"));
    const path = install(second, "claude");
    expect(findProgram("claude", [first, second])).toBe(path);
  });

  test("a file without execute permission does not count", () => {
    install(first, "claude", 0o644);
    expect(findProgram("claude", [first])).toBeUndefined();
  });

  test("a file without execute permission does not hide a program in a later folder", () => {
    install(first, "claude", 0o644);
    const path = install(second, "claude");
    expect(findProgram("claude", [first, second])).toBe(path);
  });

  test("with two candidates the first folder wins", () => {
    const path = install(first, "claude");
    install(second, "claude");
    expect(findProgram("claude", [first, second])).toBe(path);
    expect(findProgram("claude", [second, first])).toBe(join(second, "claude"));
  });

  test("a symbolic link is returned by its own path", () => {
    const target = install(second, "claude-2.1.345");
    const link = join(first, "claude");
    symlinkSync(target, link);
    expect(findProgram("claude", [first])).toBe(link);
  });

  test("a symbolic link to a file that does not exist does not count", () => {
    symlinkSync(join(root, "gone"), join(first, "claude"));
    expect(findProgram("claude", [first])).toBeUndefined();
  });

  test("a folder that does not exist is skipped", () => {
    const path = install(second, "claude");
    expect(findProgram("claude", [join(root, "missing"), second])).toBe(path);
  });
});

describe("pathFolders", () => {
  test("gives the absolute entries in order", () => {
    expect(pathFolders("/usr/bin:/opt/bin:/usr/local/bin")).toEqual([
      "/usr/bin",
      "/opt/bin",
      "/usr/local/bin",
    ]);
  });

  test("leaves out empty and relative entries", () => {
    expect(pathFolders("/usr/bin::bin:./tools:/opt/bin")).toEqual(["/usr/bin", "/opt/bin"]);
  });

  test("gives nothing for no path", () => {
    expect(pathFolders(undefined)).toEqual([]);
    expect(pathFolders("")).toEqual([]);
  });
});

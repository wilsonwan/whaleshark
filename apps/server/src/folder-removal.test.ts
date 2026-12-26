import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { folderBytes, removeFolderTree } from "./folder-removal.ts";

const beforeLstat = vi.hoisted(() => ({ once: undefined as (() => void) | undefined }));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const lstat = ((...args: Parameters<typeof actual.lstat>) => {
    const once = beforeLstat.once;
    beforeLstat.once = undefined;
    once?.();
    return actual.lstat(...args);
  }) as typeof actual.lstat;
  return { ...actual, lstat };
});

let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "ws-removal-")));
});

afterEach(() => {
  execFileSync("chmod", ["-R", "u+rwx", root]);
  rmSync(root, { recursive: true, force: true });
});

function nested(folder: string): void {
  mkdirSync(join(folder, "a", "b", "c"), { recursive: true });
  mkdirSync(join(folder, "empty"));
  writeFileSync(join(folder, "top.txt"), "top");
  writeFileSync(join(folder, "a", "one.txt"), "one");
  writeFileSync(join(folder, "a", "b", "two.txt"), "two");
  writeFileSync(join(folder, "a", "b", "c", "three.txt"), "three");
  writeFileSync(join(folder, ".hidden"), "hidden");
}

describe("removing a folder tree", () => {
  test("removes a nested tree with its files, empty folders and hidden files", async () => {
    const folder = join(root, "tree");
    nested(folder);
    expect(await removeFolderTree(folder)).toBe(true);
    expect(existsSync(folder)).toBe(false);
    expect(readdirSync(root)).toEqual([]);
  });

  test("removes an empty folder", async () => {
    const folder = join(root, "empty");
    mkdirSync(folder);
    expect(await removeFolderTree(folder)).toBe(true);
    expect(existsSync(folder)).toBe(false);
  });

  test("leaves the folders beside it and above it", async () => {
    const folder = join(root, "parent", "tree");
    nested(folder);
    writeFileSync(join(root, "parent", "sibling.txt"), "sibling");
    mkdirSync(join(root, "parent", "other"));
    expect(await removeFolderTree(folder)).toBe(true);
    expect(readdirSync(join(root, "parent")).sort()).toEqual(["other", "sibling.txt"]);
  });

  test("removes a symbolic link to an outside folder and leaves the folder and its files", async () => {
    const outside = join(root, "outside");
    mkdirSync(join(outside, "deep"), { recursive: true });
    writeFileSync(join(outside, "keep.txt"), "keep");
    writeFileSync(join(outside, "deep", "keep-too.txt"), "keep too");
    const folder = join(root, "tree");
    nested(folder);
    symlinkSync(outside, join(folder, "a", "link-to-outside"));
    symlinkSync(outside, join(folder, "top-link"));
    expect(await removeFolderTree(folder)).toBe(true);
    expect(existsSync(folder)).toBe(false);
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("keep");
    expect(readFileSync(join(outside, "deep", "keep-too.txt"), "utf8")).toBe("keep too");
  });

  test("removes a link to an outside file, a dangling link and a link to its own folder", async () => {
    const outsideFile = join(root, "outside.txt");
    writeFileSync(outsideFile, "keep");
    const folder = join(root, "tree");
    mkdirSync(join(folder, "sub"), { recursive: true });
    symlinkSync(outsideFile, join(folder, "file-link"));
    symlinkSync(join(root, "missing"), join(folder, "dangling"));
    symlinkSync(folder, join(folder, "sub", "loop"));
    symlinkSync("sub", join(folder, "relative"));
    expect(await removeFolderTree(folder)).toBe(true);
    expect(existsSync(folder)).toBe(false);
    expect(readFileSync(outsideFile, "utf8")).toBe("keep");
  });

  test("removes files that have no write permission", async () => {
    const folder = join(root, "tree");
    nested(folder);
    chmodSync(join(folder, "top.txt"), 0o400);
    chmodSync(join(folder, "a", "b", "two.txt"), 0o000);
    chmodSync(join(folder, "a", "b", "c", "three.txt"), 0o444);
    expect(await removeFolderTree(folder)).toBe(true);
    expect(existsSync(folder)).toBe(false);
  });

  test("removes names that are not text or that start with a dash", async () => {
    const folder = join(root, "tree");
    mkdirSync(folder);
    writeFileSync(join(folder, "-rf"), "x");
    writeFileSync(join(folder, "two words"), "x");
    const inFolder = (...bytes: number[]) =>
      Buffer.concat([Buffer.from(`${folder}/`), Buffer.from(bytes)]);
    writeFileSync(inFolder(0x62, 0xff, 0x61), "x");
    mkdirSync(inFolder(0x64, 0xfe));
    writeFileSync(Buffer.concat([inFolder(0x64, 0xfe), Buffer.from("/inner")]), "x");
    expect(await removeFolderTree(folder)).toBe(true);
    expect(existsSync(folder)).toBe(false);
  });

  test("a missing folder gives false and makes nothing", async () => {
    expect(await removeFolderTree(join(root, "missing"))).toBe(false);
    expect(readdirSync(root)).toEqual([]);
  });

  test("a folder below a missing one gives false", async () => {
    expect(await removeFolderTree(join(root, "missing", "deeper"))).toBe(false);
  });

  test("removing a folder twice gives true, then false", async () => {
    const folder = join(root, "tree");
    nested(folder);
    expect(await removeFolderTree(folder)).toBe(true);
    expect(await removeFolderTree(folder)).toBe(false);
  });
});

test("keeping contents refuses even an empty folder reached through a link", async () => {
  const parent = join(root, "parent");
  const link = join(root, "link");
  mkdirSync(join(parent, "empty"), { recursive: true });
  symlinkSync(parent, link);
  await expect(removeFolderTree(join(link, "empty"), "keep")).rejects.toThrow();
  expect(existsSync(join(parent, "empty"))).toBe(true);
});
test("a hard link in another directory counts once, but an identical copy counts separately", async () => {
  const file = join(root, "file");
  mkdirSync(join(root, "nested"));
  writeFileSync(file, "same");
  linkSync(file, join(root, "nested", "link"));
  writeFileSync(join(root, "copy"), "same");
  expect(await folderBytes(root)).toBe(8);
});
test("counting a missing folder or a file replaced with a link ignores the target", async () => {
  const tree = join(root, "tree");
  expect(await folderBytes(tree)).toBe(0);
  mkdirSync(tree);
  writeFileSync(join(tree, "file"), "once");
  writeFileSync(join(root, "outside"), "outside");
  beforeLstat.once = () => {
    rmSync(join(tree, "file"));
    symlinkSync(join(root, "outside"), join(tree, "file"));
  };
  expect(await folderBytes(tree)).toBe(0);
  expect(readFileSync(join(root, "outside"), "utf8")).toBe("outside");
});

describe("a folder that is not a real folder at its path", () => {
  test("a symbolic link to a folder is refused and its target is untouched", async () => {
    const target = join(root, "target");
    nested(target);
    const link = join(root, "link");
    symlinkSync(target, link);
    await expect(removeFolderTree(link)).rejects.toThrow();
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(target, "top.txt"), "utf8")).toBe("top");
    expect(readFileSync(join(target, "a", "b", "c", "three.txt"), "utf8")).toBe("three");
    expect(readdirSync(target).sort()).toEqual([".hidden", "a", "empty", "top.txt"]);
  });

  test("a dangling symbolic link is refused", async () => {
    const link = join(root, "link");
    symlinkSync(join(root, "missing"), link);
    await expect(removeFolderTree(link)).rejects.toThrow();
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
  });

  test("a path that goes through a symbolic link to a folder is refused and nothing is removed", async () => {
    const target = join(root, "target");
    nested(join(target, "tree"));
    const link = join(root, "link");
    symlinkSync(target, link);
    await expect(removeFolderTree(join(link, "tree"))).rejects.toThrow(
      "The folder to remove is not at its real path",
    );
    expect(readFileSync(join(target, "tree", "top.txt"), "utf8")).toBe("top");
    expect(readFileSync(join(target, "tree", "a", "one.txt"), "utf8")).toBe("one");
  });

  test("a file is refused and stays", async () => {
    const file = join(root, "file");
    writeFileSync(file, "x");
    await expect(removeFolderTree(file)).rejects.toThrow();
    expect(readFileSync(file, "utf8")).toBe("x");
  });
});

describe("a tree that cannot be emptied", () => {
  test("a folder inside that cannot be written to rejects, and the folder stays", async () => {
    const folder = join(root, "tree");
    nested(folder);
    chmodSync(join(folder, "a", "b"), 0o500);
    await expect(removeFolderTree(folder)).rejects.toMatchObject({ code: "EACCES" });
    expect(existsSync(join(folder, "a", "b", "two.txt"))).toBe(true);
    expect(existsSync(folder)).toBe(true);
  });
});

describe("a folder replaced while it is emptied", () => {
  test("is not removed, and neither is the folder now at its name", async () => {
    const folder = join(root, "target");
    nested(folder);
    const moved = join(root, "moved");
    beforeLstat.once = () => {
      renameSync(folder, moved);
      mkdirSync(folder);
      writeFileSync(join(folder, "new.txt"), "new");
    };
    await expect(removeFolderTree(folder)).rejects.toThrow(
      "The folder to remove was replaced while it was emptied",
    );
    expect(readFileSync(join(folder, "new.txt"), "utf8")).toBe("new");
    expect(existsSync(moved)).toBe(true);
  });
});

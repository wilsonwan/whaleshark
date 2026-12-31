import { errorCode } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { expandHome, Folders, isInside, type FolderReader, type FsPath } from "./folders.ts";

function folderReader(): FolderReader {
  return {
    realPath: async (path) => Buffer.from(path.toString()),
    type: async () => "folder",
    canList: async () => true,
    exists: async () => false,
    entries: vi.fn(),
  };
}

describe("paths", () => {
  test("a leading ~ is the home folder", () => {
    expect(expandHome("~", "/home/ada")).toBe("/home/ada");
    expect(expandHome("~/", "/home/ada")).toBe("/home/ada/");
    expect(expandHome("~/code/x", "/home/ada")).toBe("/home/ada/code/x");
    expect(expandHome("~/code\\x", "/home/ada")).toBe("/home/ada/code\\x");
    expect(expandHome("~\\code\\x", "/home/ada")).toBe("/home/ada/code/x");
    expect(expandHome("~/code", "/")).toBe("//code");
    expect(expandHome("/srv/~/x", "/home/ada")).toBe("/srv/~/x");
  });

  test("both home shorthands follow the separator of a Windows home", () => {
    const home = "C:\\Users\\Ada";
    expect(expandHome("~", home)).toBe(home);
    expect(expandHome("~/code/x", home)).toBe(home + "\\code\\x");
    expect(expandHome("~\\code/x", home)).toBe(home + "\\code\\x");
    expect(expandHome("~\\", home)).toBe(home + "\\");
    expect(expandHome("~\\code\\x", "d:/")).toBe("d:/code/x");
    expect(expandHome("~/code", "D:\\")).toBe("D:\\code");
    expect(expandHome("d:/Code\\x", home)).toBe("d:/Code\\x");
  });

  test("a Windows folder check compares whole names across path spellings", () => {
    expect(isInside("c:/DATA/", "C:\\Data")).toBe(true);
    expect(isInside("\\\\?\\c:\\DATA\\x", "C:/Data")).toBe(true);
    expect(isInside("C:\\Database", "c:/data")).toBe(false);
    expect(isInside("D:/Data/x", "c:/data")).toBe(false);
    expect(isInside("C:/Data/x", "/")).toBe(false);
  });

  test("a path is inside a folder when it is the folder or below it", () => {
    expect(isInside("/home/ada/.whaleshark", "/home/ada/.whaleshark")).toBe(true);
    expect(isInside("/home/ada/.whaleshark/x", "/home/ada/.whaleshark")).toBe(true);
    expect(isInside("/home/ada/.whaleshark2", "/home/ada/.whaleshark")).toBe(false);
    expect(isInside("/home/ada", "/home/ada/.whaleshark")).toBe(false);
    expect(isInside("/anything", "/")).toBe(true);
  });
});

test.each([
  ["linux", "D:\\Code", "POSIX"],
  ["darwin", "d:/Code", "POSIX"],
  ["win32", "/srv/code", "Windows drive"],
  ["win32", "//server/share", "Windows drive"],
  ["win32", "/\\server\\share", "Windows drive"],
] as const)("folder requests on %s reject %s before reading it", async (platform, path, form) => {
  const reader = folderReader();
  const reads: FsPath[] = [];
  reader.realPath = async (value) => {
    reads.push(value);
    return Buffer.from(value.toString());
  };
  const folders = new Folders({
    platform,
    reader,
    home: platform === "win32" ? "C:\\Users\\Ada" : "/home/ada",
    dataDir: platform === "win32" ? "C:\\Data" : "/data",
    projectAt: () => undefined,
  });
  for (const request of [
    () => folders.list({ path }),
    () => folders.checkProjectFolder(path),
    () => folders.checkNamedFolder(path),
    () => folders.make("api", path),
    () => folders.freeName("api", path),
    () => folders.destination("api", path),
    () => folders.checkCloneParent(path, "api", "temp"),
  ]) {
    await expect(request()).rejects.toMatchObject({
      code: errorCode.invalidParams,
      message: expect.stringContaining(form),
    });
  }
  expect(reads).toEqual([]);
});

test("a Windows host expands home and reads drive paths without changing the request spelling", async () => {
  const reader = folderReader();
  const folders = new Folders({
    platform: "win32",
    reader,
    home: "C:\\Users\\Ada",
    dataDir: "D:\\Data",
    projectAt: () => undefined,
  });
  expect(await folders.checkProjectFolder("c:/Code")).toBe("c:/Code");
  expect(await folders.checkProjectFolder("~\\Code")).toBe("C:\\Users\\Ada\\Code");
  await expect(folders.checkProjectFolder("d:/data/logs")).rejects.toMatchObject({
    code: errorCode.notAllowed,
  });
});

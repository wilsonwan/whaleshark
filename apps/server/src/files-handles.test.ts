import { mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errorCode } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { expectNoneOf, failure, useHarness, type Harness } from "./files-test-support.ts";
import type { FilesSystem, OpenFile, OpenFolder } from "./files-system.ts";

vi.setConfig({ testTimeout: 120_000 });

const harness = useHarness();

const outsideMessage = "This path leads outside the working folder.";
const outsideSecret = "OUTSIDE-SECRET";

function withOutsideTwin(h: Harness): { swap: () => void } {
  h.write("sub/notes.txt", "inside\n");
  h.write("sub/deep/a.txt", "a\n");
  const outside = join(h.root, "outside");
  mkdirSync(join(outside, "sub", "deep"), { recursive: true });
  writeFileSync(join(outside, "sub", "notes.txt"), `${outsideSecret} with a longer text\n`);
  writeFileSync(join(outside, "sub", "deep", `${outsideSecret}.txt`), "x");
  return {
    swap: () => {
      renameSync(join(h.project, "sub"), join(h.project, "moved"));
      symlinkSync(join(outside, "sub"), join(h.project, "sub"));
    },
  };
}

function counted(file: OpenFile, closes: { count: number }): OpenFile {
  return {
    ...file,
    close: () => {
      closes.count++;
      return file.close();
    },
  };
}

function countedFolder(folder: OpenFolder, closes: { count: number }): OpenFolder {
  return {
    ...folder,
    close: () => {
      closes.count++;
      return folder.close();
    },
  };
}

describe("what is checked is what is opened", () => {
  test("a read whose folder becomes a link out before the open is outside the folder, and reads nothing", async () => {
    let swap = () => {};
    const reads: number[] = [];
    const closes = { count: 0 };
    const h = harness({
      system: (base): FilesSystem => ({
        ...base,
        open: async (path) => {
          swap();
          const file = await base.open(path);
          return counted(
            {
              ...file,
              read: (...args) => {
                reads.push(args[2]);
                return file.read(...args);
              },
            },
            closes,
          );
        },
      }),
    });
    ({ swap } = withOutsideTwin(h));
    const refused = await failure(h.rawRead("sub/notes.txt"));
    expect(refused).toEqual({ code: errorCode.outsideFolder, message: outsideMessage });
    expect(reads).toEqual([]);
    expect(closes.count).toBe(1);
    expect(expectNoneOf([refused.message, ...h.logs], [outsideSecret, h.root])).toEqual([]);
  });

  test("a listing whose folder becomes a link out before the open is outside the folder, and lists nothing", async () => {
    let swap = () => {};
    const closes = { count: 0 };
    const h = harness({
      system: (base): FilesSystem => ({
        ...base,
        openFolder: async (path) => {
          swap();
          return countedFolder(await base.openFolder(path), closes);
        },
      }),
    });
    ({ swap } = withOutsideTwin(h));
    const refused = await failure(h.rawList("sub/deep"));
    expect(refused).toEqual({ code: errorCode.outsideFolder, message: outsideMessage });
    expect(closes.count).toBe(1);
    expect(h.gitRuns.count).toBe(0);
    expect(expectNoneOf([refused.message, ...h.logs], [outsideSecret, h.root])).toEqual([]);
  });

  test("a listing examines its entries in the folder it opened, after the folder becomes a link out", async () => {
    let swap = () => {};
    const h = harness({
      system: (base): FilesSystem => ({
        ...base,
        openFolder: async (path) => {
          const folder = await base.openFolder(path);
          return {
            ...folder,
            entries: async function* () {
              yield* folder.entries();
              swap();
            },
          };
        },
      }),
    });
    ({ swap } = withOutsideTwin(h));
    const listed = await h.list("sub");
    expect(listed.entries).toEqual([
      { name: "deep", kind: "folder" },
      { name: "notes.txt", kind: "file", size: 7 },
    ]);
  });

  test("a read fails, and logs, when the open file's real path cannot be read", async () => {
    const closes = { count: 0 };
    const h = harness({
      system: (base): FilesSystem => ({
        ...base,
        open: async (path) => {
          const file = await base.open(path);
          return counted(
            {
              ...file,
              realPath: () =>
                Promise.reject(Object.assign(new Error("no /proc"), { code: "ENOENT" })),
            },
            closes,
          );
        },
      }),
    });
    h.write("a.txt", "a\n");
    await expect(h.rawRead("a.txt")).rejects.toThrow(
      "The real path of an open handle cannot be read",
    );
    expect(closes.count).toBe(1);
    expect(h.logs).toHaveLength(1);
    expect(h.logs[0]).toMatch(/^files\.read on project "p" failed with internal after \d+ ms$/);
  });

  test("a listing fails, and logs, when the open folder's real path cannot be read", async () => {
    const closes = { count: 0 };
    const h = harness({
      system: (base): FilesSystem => ({
        ...base,
        openFolder: async (path) => {
          const folder = await base.openFolder(path);
          return countedFolder(
            {
              ...folder,
              realPath: () =>
                Promise.reject(Object.assign(new Error("no /proc"), { code: "ENOENT" })),
            },
            closes,
          );
        },
      }),
    });
    h.write("a.txt", "a\n");
    await expect(h.rawList()).rejects.toThrow("The real path of an open handle cannot be read");
    expect(closes.count).toBe(1);
    expect(h.logs).toHaveLength(1);
    expect(h.logs[0]).toMatch(/^files\.list on project "p" failed with internal after \d+ ms$/);
  });
});

describe("every handle is closed", () => {
  test("after a page, an unchanged file, a folder and a listing", async () => {
    const files = { count: 0 };
    const folders = { count: 0 };
    let opened = 0;
    let openedFolders = 0;
    const h = harness({
      system: (base): FilesSystem => ({
        ...base,
        open: async (path) => {
          opened++;
          return counted(await base.open(path), files);
        },
        openFolder: async (path) => {
          openedFolders++;
          return countedFolder(await base.openFolder(path), folders);
        },
      }),
    });
    h.write("a.txt", "a\n");
    h.mkdir("dir");
    const page = await h.read("a.txt");
    await h.read("a.txt", { known: page.version });
    expect((await failure(h.rawRead("dir"))).code).toBe(errorCode.notAFile);
    await h.list();
    expect(opened).toBe(3);
    expect(files.count).toBe(3);
    expect(openedFolders).toBe(1);
    expect(folders.count).toBe(1);
  });
});

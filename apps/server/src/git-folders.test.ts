import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { systemClock } from "./connection.ts";
import { Folders, systemFolderReader } from "./folders.ts";
import {
  findGitFolders,
  searchTimeMs,
  windowsSearchTimeMs,
  type GitFolderSearch,
} from "./git-folders.ts";
import { FakeClock } from "./test-connection.ts";

let home: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "whaleshark-git-folders-")));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function repository(path: string, used = 0) {
  const git = join(home, path, ".git");
  mkdirSync(git, { recursive: true });
  if (used) {
    writeFileSync(join(git, "HEAD"), "");
    utimesSync(join(git, "HEAD"), used, used);
  }
}

const search = (changes: Partial<GitFolderSearch> = {}) =>
  findGitFolders({
    reader: systemFolderReader,
    start: home,
    platform: "linux",
    clock: systemClock,
    leaveOut: () => false,
    ...changes,
  });

const paths = async (changes?: Partial<GitFolderSearch>) =>
  (await search(changes)).folders.map(({ path }) => path.slice(home.length + 1)).sort();

test("it finds repositories in the home folder and up to three levels below the usual places", async () => {
  for (const path of ["dotted", "code/a", "Projects/team/b", "src/x/y/c", "Documents/d"])
    repository(path);
  for (const path of ["src/x/y/z/deep", "holiday/photos", "code/node_modules/dep", ".cache/e"])
    repository(path);
  expect(await paths()).toEqual([
    "Documents/d",
    "Projects/team/b",
    "code/a",
    "dotted",
    "src/x/y/c",
  ]);
});

test("it looks in no repository, follows no link, and leaves out worktrees, submodules and what it is told", async () => {
  repository("code/a");
  repository("code/a/inside");
  repository("elsewhere/b");
  symlinkSync(join(home, "elsewhere"), join(home, "code/link"));
  mkdirSync(join(home, "code/worktree/sub"), { recursive: true });
  writeFileSync(join(home, "code/worktree/.git"), "gitdir: /x");
  repository("code/worktree/sub");
  repository("code/project/part");
  expect(await paths({ leaveOut: (path) => path === join(home, "code/project") })).toEqual([
    "code/a",
  ]);
});

test("the ones worked in last come first, and one without a time comes last", async () => {
  repository("code/old", 1000);
  repository("code/none");
  repository("code/new", 2000);
  expect(await search()).toEqual({
    folders: [
      { path: join(home, "code/new"), used: 2_000_000 },
      { path: join(home, "code/old"), used: 1_000_000 },
      { path: join(home, "code/none"), used: null },
    ],
    complete: true,
  });
});

test("on macOS it never reads the folders that the system guards", async () => {
  repository("Documents/d");
  repository("code/a");
  const read: string[] = [];
  const found = await paths({
    platform: "darwin",
    reader: {
      ...systemFolderReader,
      entries(path) {
        read.push(path);
        return systemFolderReader.entries(path);
      },
    },
  });
  expect(found).toEqual(["code/a"]);
  expect(read).not.toContain(join(home, "Documents"));
});

test("it asks for a type that the file system did not give", async () => {
  repository("code/a");
  const reader: GitFolderSearch["reader"] = {
    type: (path, follow) => systemFolderReader.type(path, follow),
    async *entries(path) {
      for await (const entry of systemFolderReader.entries(path))
        yield { ...entry, type: "unknown" };
    },
  };
  expect(await paths({ reader })).toEqual(["code/a"]);
});

test("after a second it gives what it has found, also when a folder never answers", async () => {
  repository("code/a");
  const clock = new FakeClock();
  let reached = () => {};
  const waiting = new Promise<void>((resolve) => (reached = resolve));
  const reader: GitFolderSearch["reader"] = {
    type: (path, follow) => systemFolderReader.type(path, follow),
    async *entries(path) {
      if (path === join(home, "code/b")) {
        reached();
        await new Promise(() => {});
      }
      yield* systemFolderReader.entries(path);
    },
  };
  mkdirSync(join(home, "code/b"));
  let counted = () => {};
  const timed = new Promise<void>((resolve) => (counted = resolve));
  const running = search({
    reader,
    clock,
    changedAt: () => {
      counted();
      return Promise.resolve(5);
    },
  });
  await Promise.all([waiting, timed]);
  await new Promise((resolve) => setImmediate(resolve));
  clock.advance(searchTimeMs);
  expect(await running).toEqual({
    folders: [{ path: join(home, "code/a"), used: 5 }],
    complete: false,
  });
});

test("the server leaves out projects, its data folder and the worktree folder", async () => {
  for (const path of [
    "code/free",
    "code/project",
    "code/project/part",
    "code/trees/t",
    "work/data/d",
  ])
    repository(path);
  const folders = new Folders({
    home,
    dataDir: join(home, "work/data"),
    worktreeFolder: () => join(home, "code/trees"),
    projectAt: (path) => (path === join(home, "code/project") ? "p1" : undefined),
  });
  expect(await folders.repositories()).toEqual({
    home,
    folders: [{ path: join(home, "code/free"), used: null }],
    complete: true,
  });
});

test("in Windows it looks in every home folder and in OneDrive, and not in what Windows keeps there", async () => {
  for (const path of [
    "ada/source/repos/shop",
    "ada/Documents/notes",
    "ada/OneDrive - Contoso/Desktop/plan",
    "ben/dotted",
  ])
    repository(path);
  for (const path of ["Public/Documents/a", "Default/code/b", "ada/AppData/c", "ada/Music/x/d"])
    repository(path);
  repository("elsewhere/Documents/e");
  mkdirSync(join(home, "cy"));
  symlinkSync(join(home, "elsewhere"), join(home, "cy/Documents"));
  expect(
    await paths({ platform: "windows drive", leaveOut: (path) => path.endsWith("/elsewhere") }),
  ).toEqual([
    "ada/Documents/notes",
    "ada/OneDrive - Contoso/Desktop/plan",
    "ada/source/repos/shop",
    "ben/dotted",
  ]);
});

test("the search in Windows has its own limit of time", async () => {
  const clock = new FakeClock();
  const reader: GitFolderSearch["reader"] = {
    ...systemFolderReader,
    entries: () => ({ [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }) }),
  };
  let ended = false;
  const running = search({ reader, clock, platform: "windows drive" }).finally(
    () => (ended = true),
  );
  clock.advance(windowsSearchTimeMs - 1);
  await new Promise((resolve) => setImmediate(resolve));
  expect(ended).toBe(false);
  clock.advance(1);
  expect(await running).toEqual({ folders: [], complete: false });
});

test("a server in Linux on Windows says so, and looks there only when it is asked to", async () => {
  repository("linux/code/a");
  repository("Users/ada/source/repos/shop");
  const options = { home: join(home, "linux"), dataDir: "/none", projectAt: () => undefined };
  const inWsl = new Folders({ ...options, windowsHomes: join(home, "Users") });
  expect(await inWsl.repositories()).toEqual({
    home: join(home, "linux"),
    folders: [{ path: join(home, "linux/code/a"), used: null }],
    complete: true,
    windows: true,
  });
  expect((await inWsl.repositories({ place: "windows" })).folders).toEqual([
    { path: join(home, "Users/ada/source/repos/shop"), used: null },
  ]);
  expect(await new Folders(options).repositories({ place: "windows" })).toEqual({
    home: join(home, "linux"),
    folders: [],
    complete: true,
  });
});

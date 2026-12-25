import { spawnSync } from "node:child_process";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import type { FilesSystem, OpenFile, OpenFolder } from "./files-system.ts";
import { systemFiles } from "./files-system.ts";
import {
  commitAll,
  initRepository,
  testGitEnvironment,
  write,
  git,
  type GitEnvironment,
} from "./git-test-support.ts";
import { TestClock } from "./test-sessions.ts";
import {
  changedIgnored,
  type ChangedIgnored,
  copyIgnored,
  type CopyResult,
  type IgnoredPaths,
  maxCopyDepth,
} from "./worktree-copy.ts";

vi.setConfig({ testTimeout: 120_000 });

const mebibyte = 1024 * 1024;
const hundredMebibytes = 100 * mebibyte;

let root: string;
let env: GitEnvironment;
let project: string;
let target: string;
let logs: string[];

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "ws-")));
  env = testGitEnvironment(root);
  project = join(root, "project");
  target = join(root, "target");
  mkdirSync(target);
  logs = [];
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function repository(dir: string, ...patterns: string[]): void {
  initRepository(env, dir);
  write(dir, ".gitignore", patterns.map((pattern) => `${pattern}\n`).join(""));
}

function gitIgnored(cwd: string, batches?: number[]): IgnoredPaths {
  return (paths) => {
    batches?.push(paths.length);
    const input = Buffer.concat(paths.flatMap((path) => [path, Buffer.from([0])]));
    const result = spawnSync("git", ["check-ignore", "-z", "--stdin"], {
      cwd,
      env,
      input,
      maxBuffer: 64 * mebibyte,
    });
    if (result.status !== 0 && result.status !== 1) {
      return Promise.reject(new Error(result.stderr.toString()));
    }
    const ignored = result.stdout.toString("latin1").split("\0");
    return Promise.resolve(new Set(ignored.filter((path) => path !== "")));
  };
}

function systemError(code: string): Error {
  return Object.assign(new Error(`failed with ${code}`), { code });
}

function fakeFiles(patch: Partial<FilesSystem>): FilesSystem {
  return { ...systemFiles, ...patch };
}

function endsWith(path: Buffer, name: string): boolean {
  return path.toString("latin1").endsWith(`/${name}`);
}

function patchedFile(file: OpenFile, patch: Partial<OpenFile>): OpenFile {
  return { ...file, ...patch };
}

function patchedFolder(folder: OpenFolder, patch: Partial<OpenFolder>): OpenFolder {
  return {
    path: folder.path,
    realPath: () => folder.realPath(),
    entries: () => folder.entries(),
    close: () => folder.close(),
    ...patch,
  };
}

function copy(
  entries: string[],
  extra: {
    files?: FilesSystem;
    clock?: TestClock;
    ignored?: IgnoredPaths;
    target?: string;
  } = {},
): Promise<CopyResult> {
  return copyIgnored({
    files: extra.files ?? systemFiles,
    clock: extra.clock ?? new TestClock(),
    log: (line) => logs.push(line),
    source: project,
    target: extra.target ?? target,
    entries,
    ignored: extra.ignored ?? gitIgnored(project),
  });
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((path) => !lstatSync(join(dir, path)).isDirectory())
    .toSorted();
}

function sparse(dir: string, path: string, size: number): void {
  write(dir, path);
  truncateSync(join(dir, path), size);
}

describe("copyIgnored", () => {
  test("copies the ignored files an entry matches, with their content", async () => {
    repository(project, ".env", ".env.*");
    write(project, ".env", "SECRET=1");
    write(project, ".env.local", "LOCAL=2");
    write(project, ".env.empty");
    write(project, "other.txt", "not listed");
    const result = await copy([".env", ".env.*"]);
    expect(result).toEqual({ files: 3, bytes: 15, skipped: [], skippedCount: 0, limit: null });
    expect(filesUnder(target)).toEqual([".env", ".env.empty", ".env.local"]);
    expect(readFileSync(join(target, ".env"), "utf8")).toBe("SECRET=1");
    expect(logs).toEqual([]);
  });

  test("copies a file that is longer than one chunk, byte for byte", async () => {
    repository(project, "big.bin");
    const content = Buffer.alloc(3 * 64 * 1024 + 5);
    for (let at = 0; at < content.length; at++) content[at] = (at * 31) % 251;
    write(project, "big.bin", content);
    const result = await copy(["big.bin"]);
    expect(result.bytes).toBe(content.length);
    expect(readFileSync(join(target, "big.bin")).equals(content)).toBe(true);
  });

  test("`*` matches within one part and not across a slash", async () => {
    repository(project, ".env*", "config/");
    write(project, ".env", "none");
    write(project, ".env.a", "a");
    write(project, ".env.ab", "ab");
    write(project, "config/.env.deep", "deep");
    const result = await copy([".env.*"]);
    expect(result.skipped).toEqual([]);
    expect(filesUnder(target)).toEqual([".env.a", ".env.ab"]);
  });

  test("a pattern never matches a .git folder, so it is not walked", async () => {
    repository(project, ".gitignore");
    const opened: string[] = [];
    const files = fakeFiles({
      async openFolder(path) {
        opened.push(path.toString("latin1"));
        return systemFiles.openFolder(path);
      },
    });
    const result = await copy([".g*"], { files });
    expect(result).toEqual({ files: 1, bytes: 11, skipped: [], skippedCount: 0, limit: null });
    expect(opened.filter((path) => path.endsWith("/.git"))).toEqual([]);
  });

  test("copies a folder with every ignored regular file in it, and no file Git does not ignore", async () => {
    repository(project, "/secrets/*", "!/secrets/public.txt");
    write(project, "secrets/key", "k");
    write(project, "secrets/inner/token", "t");
    write(project, "secrets/public.txt", "visible");
    const result = await copy(["secrets"]);
    expect(result).toEqual({ files: 2, bytes: 2, skipped: [], skippedCount: 0, limit: null });
    expect(filesUnder(target)).toEqual(["secrets/inner/token", "secrets/key"]);
  });

  test("an entry for a file that Git tracks copies nothing and is reported as not_ignored", async () => {
    repository(project, ".env");
    write(project, ".env", "tracked");
    git(env, project, "add", "-f", ".env");
    commitAll(env, project);
    const result = await copy([".env"]);
    expect(result).toEqual({
      files: 0,
      bytes: 0,
      skipped: [{ path: ".env", reason: "not_ignored" }],
      skippedCount: 1,
      limit: null,
    });
    expect(filesUnder(target)).toEqual([]);
  });

  describe("links", () => {
    test("a symbolic link .env to a file outside is skipped as link and the file is untouched", async () => {
      repository(project, ".env");
      const outside = join(root, "outside.env");
      writeFileSync(outside, "OUTSIDE");
      symlinkSync(outside, join(project, ".env"));
      const before = statSync(outside);
      const result = await copy([".env"]);
      expect(result).toEqual({
        files: 0,
        bytes: 0,
        skipped: [{ path: ".env", reason: "link" }],
        skippedCount: 1,
        limit: null,
      });
      expect(filesUnder(target)).toEqual([]);
      expect(readFileSync(outside, "utf8")).toBe("OUTSIDE");
      expect(statSync(outside).mtimeMs).toBe(before.mtimeMs);
    });

    test("a link met inside a folder is skipped and what it points at is not copied", async () => {
      repository(project, "/vault/*");
      const outside = join(root, "outside-data");
      write(outside, "leak.txt", "LEAK");
      write(project, "vault/real", "real");
      symlinkSync(outside, join(project, "vault/evil"));
      symlinkSync(join(outside, "leak.txt"), join(project, "vault/leak"));
      const result = await copy(["vault"]);
      expect(result.files).toBe(1);
      expect(result.skippedCount).toBe(2);
      expect(result.skipped.toSorted((a, b) => a.path.localeCompare(b.path))).toEqual([
        { path: "vault/evil", reason: "link" },
        { path: "vault/leak", reason: "link" },
      ]);
      expect(filesUnder(target)).toEqual(["vault/real"]);
    });
  });

  describe("outside", () => {
    test("a folder whose open handle's real path is outside the project is skipped as outside", async () => {
      repository(project, "/vault/*");
      write(project, "vault/key", "k");
      const files = fakeFiles({
        async openFolder(path) {
          const folder = await systemFiles.openFolder(path);
          return endsWith(path, "vault")
            ? patchedFolder(folder, {
                realPath: () => Promise.resolve(Buffer.from("/elsewhere/vault")),
              })
            : folder;
        },
      });
      const result = await copy(["vault"], { files });
      expect(result.files).toBe(0);
      expect(result.skipped).toEqual([{ path: "vault", reason: "outside" }]);
      expect(filesUnder(target)).toEqual([]);
    });

    test("a folder whose real path only shares a prefix with the project's is outside", async () => {
      repository(project, "/vault/*");
      write(project, "vault/key", "k");
      const sibling = Buffer.from(`${project}-sibling/vault`);
      const files = fakeFiles({
        async openFolder(path) {
          const folder = await systemFiles.openFolder(path);
          return endsWith(path, "vault")
            ? patchedFolder(folder, { realPath: () => Promise.resolve(sibling) })
            : folder;
        },
      });
      const result = await copy(["vault"], { files });
      expect(result.skipped).toEqual([{ path: "vault", reason: "outside" }]);
    });
  });

  describe("exists", () => {
    test("a file already in the target is not overwritten and is skipped as exists", async () => {
      repository(project, ".env*");
      write(project, ".env", "from project");
      write(project, ".env.b", "b");
      write(target, ".env", "already here");
      const result = await copy([".env", ".env.b"]);
      expect(result.files).toBe(1);
      expect(result.skipped).toEqual([{ path: ".env", reason: "exists" }]);
      expect(readFileSync(join(target, ".env"), "utf8")).toBe("already here");
    });

    test("a link in the target at the file's path is not followed", async () => {
      repository(project, ".env");
      write(project, ".env", "from project");
      const outside = join(root, "outside.env");
      writeFileSync(outside, "OUTSIDE");
      symlinkSync(outside, join(target, ".env"));
      const result = await copy([".env"]);
      expect(result.skipped).toEqual([{ path: ".env", reason: "exists" }]);
      expect(readFileSync(outside, "utf8")).toBe("OUTSIDE");
    });
  });

  describe("unreadable", () => {
    test("a file that cannot be read is skipped, the rest is copied, and one log line says how many", async () => {
      repository(project, ".env*");
      write(project, ".env.a", "a");
      write(project, ".env.b", "b");
      write(project, ".env.c", "c");
      const files = fakeFiles({
        async open(path) {
          if (endsWith(path, ".env.a") || endsWith(path, ".env.b")) throw systemError("EACCES");
          return systemFiles.open(path);
        },
      });
      const result = await copy([".env.*"], { files });
      expect(result.files).toBe(1);
      expect(result.skippedCount).toBe(2);
      expect(result.skipped.toSorted((a, b) => a.path.localeCompare(b.path))).toEqual([
        { path: ".env.a", reason: "unreadable" },
        { path: ".env.b", reason: "unreadable" },
      ]);
      expect(logs).toEqual([
        "Ignored files not copied because they could not be read or written: 2.",
      ]);
      expect(filesUnder(target)).toEqual([".env.c"]);
    });

    test("a file that fails while it is read leaves no partial file", async () => {
      repository(project, ".env");
      write(project, ".env", "content");
      const files = fakeFiles({
        async open(path) {
          const file = await systemFiles.open(path);
          return patchedFile(file, { read: () => Promise.reject(systemError("EIO")) });
        },
      });
      const result = await copy([".env"], { files });
      expect(result.skipped).toEqual([{ path: ".env", reason: "unreadable" }]);
      expect(filesUnder(target)).toEqual([]);
    });

    test("Git failing to answer makes the files of that call unreadable", async () => {
      repository(project, ".env*");
      write(project, ".env.a", "a");
      const result = await copy([".env.*"], { ignored: () => Promise.reject(new Error("no git")) });
      expect(result.skipped).toEqual([{ path: ".env.a", reason: "unreadable" }]);
      expect(result.files).toBe(0);
    });
  });

  test("lists at most 20 skipped paths and counts them all", async () => {
    repository(project, "/vault/*");
    for (let at = 0; at < 25; at++) {
      write(project, `vault/f${String(at).padStart(2, "0")}`, "x");
      write(target, `vault/f${String(at).padStart(2, "0")}`, "there");
    }
    const result = await copy(["vault"]);
    expect(result.skippedCount).toBe(25);
    expect(result.skipped).toHaveLength(20);
    expect(new Set(result.skipped.map((skip) => skip.reason))).toEqual(new Set(["exists"]));
  });

  describe("permissions", () => {
    test("keeps each file's permission bits exactly, whatever the umask", async () => {
      repository(project, "/vault/*");
      const modes = { "vault/a": 0o600, "vault/b": 0o666, "vault/c": 0o777, "vault/d": 0o400 };
      for (const [path, mode] of Object.entries(modes)) {
        write(project, path, "x");
        chmodSync(join(project, path), mode);
      }
      const result = await copy(["vault"]);
      expect(result.files).toBe(4);
      for (const [path, mode] of Object.entries(modes)) {
        expect(statSync(join(target, path)).mode & 0o7777).toBe(mode);
      }
    });
  });

  describe("depth", () => {
    test("walks 8 folders below a matched folder and no deeper", async () => {
      repository(project, "/deep/");
      let dir = "deep";
      write(project, `${dir}/f0`, "0");
      for (let level = 1; level <= 10; level++) {
        dir += `/d${level}`;
        write(project, `${dir}/f${level}`, String(level));
      }
      const result = await copy(["deep"]);
      const expected = Array.from({ length: 9 }, (_, level) =>
        level === 0
          ? "deep/f0"
          : `deep/${Array.from({ length: level }, (_, at) => `d${at + 1}`).join("/")}/f${level}`,
      );
      expect(filesUnder(target)).toEqual(expected.toSorted());
      expect(result.files).toBe(9);
      expect(result.skipped).toEqual([]);
    });
  });

  describe("limits", () => {
    test("stops after 1,000 files, keeps them, and says files", async () => {
      repository(project, "/data/");
      for (let at = 0; at < 1001; at++) write(project, `data/f${at}`, "x");
      const result = await copy(["data"]);
      expect(result.files).toBe(1000);
      expect(result.limit).toBe("files");
      expect(filesUnder(target)).toHaveLength(1000);
    });

    test("copies what fits and leaves out the file that does not", async () => {
      repository(project, "/data/");
      sparse(project, "data/a", 60 * mebibyte);
      sparse(project, "data/b", 60 * mebibyte);
      const result = await copy(["data"]);
      expect(result.files).toBe(1);
      expect(result.bytes).toBe(60 * mebibyte);
      expect(result.limit).toBe("bytes");
      expect(filesUnder(target)).toHaveLength(1);
    });

    test("a file that grows past the budget while it is copied is not left half written", async () => {
      repository(project, "/data/");
      sparse(project, "data/a", hundredMebibytes + mebibyte);
      const files = fakeFiles({
        async open(path) {
          const file = await systemFiles.open(path);
          return patchedFile(file, {
            stat: async () => ({ ...(await file.stat()), size: 1n }),
          });
        },
      });
      const result = await copy(["data"], { files });
      expect(result.files).toBe(0);
      expect(result.bytes).toBe(0);
      expect(result.limit).toBe("bytes");
      expect(filesUnder(target)).toEqual([]);
    });

    test.each([
      { step: 29_999, files: 1, limit: "time" },
      { step: 30_000, files: 0, limit: "time" },
    ])(
      "stops 30 seconds after copying starts, counted by the clock ($step ms for each open)",
      async ({ step, files, limit }) => {
        repository(project, "/data/");
        for (const name of ["a", "b", "c"]) write(project, `data/${name}`, "x");
        const clock = new TestClock();
        const slow = fakeFiles({
          async open(path) {
            clock.advance(step);
            return systemFiles.open(path);
          },
        });
        const result = await copy(["data"], { files: slow, clock });
        expect(result.files).toBe(files);
        expect(result.limit).toBe(limit);
        expect(filesUnder(target)).toHaveLength(files);
      },
    );
  });
});

describe("changedIgnored", () => {
  let worktree: string;

  beforeEach(() => {
    worktree = join(root, "worktree");
  });

  function prepare(...patterns: string[]): void {
    repository(project, ...patterns);
    repository(worktree, ...patterns);
  }

  function compare(
    entries: string[],
    extra: {
      files?: FilesSystem;
      clock?: TestClock;
      deadline?: number;
      ignored?: IgnoredPaths;
      visit?: (path: Buffer) => void;
    } = {},
  ): Promise<ChangedIgnored> {
    const clock = extra.clock ?? new TestClock();
    return changedIgnored({
      files: extra.files ?? systemFiles,
      clock,
      deadline: extra.deadline ?? clock.now() + 60_000,
      worktree,
      project,
      entries,
      ignored: extra.ignored ?? gitIgnored(worktree),
      visit: extra.visit ?? (() => {}),
    });
  }

  test("reports the ignored files that are missing or differ, and not the same ones", async () => {
    prepare(".env*", "/vault/*");
    write(project, ".env", "same");
    write(worktree, ".env", "same");
    write(project, ".env.differs", "aaaa");
    write(worktree, ".env.differs", "aaab");
    write(project, ".env.longer", "short");
    write(worktree, ".env.longer", "much longer");
    write(worktree, ".env.missing", "new");
    write(worktree, "vault/key", "in a missing folder");
    write(project, ".env.kind/inner", "a folder in the project");
    write(worktree, ".env.kind", "a file in the worktree");
    const visited: string[] = [];
    const result = await compare([".env", ".env.*", "vault"], {
      visit: (path) => visited.push(path.toString()),
    });
    expect(result).toEqual({
      count: 5,
      paths: [".env.differs", ".env.kind", ".env.longer", ".env.missing", "vault/key"],
      complete: true,
    });
    expect(visited.toSorted()).toEqual(result.paths);
  });

  test("a file that Git does not ignore is not reported, however it differs", async () => {
    prepare(".env");
    write(project, "notes.txt", "a");
    write(worktree, "notes.txt", "b");
    write(worktree, "fresh.txt", "c");
    const result = await compare(["notes.txt", "fresh.txt"]);
    expect(result).toEqual({ count: 0, paths: [], complete: true });
  });

  test("a difference after the first chunk is found, and equal files of whole chunks are equal", async () => {
    prepare("*.bin");
    const chunk = 64 * 1024;
    const content = Buffer.alloc(3 * chunk, 7);
    write(project, "equal.bin", content);
    write(worktree, "equal.bin", content);
    write(project, "early.bin", content);
    write(worktree, "early.bin", Buffer.concat([Buffer.from([8]), content.subarray(1)]));
    write(project, "late.bin", content);
    write(
      worktree,
      "late.bin",
      Buffer.concat([content.subarray(0, content.length - 1), Buffer.from([9])]),
    );
    const result = await compare(["*.bin"]);
    expect(result.paths).toEqual(["early.bin", "late.bin"]);
  });

  test("an unreadable ignored directory leaves the comparison incomplete", async () => {
    prepare("/vault/");
    write(worktree, "vault/key", "keep");
    const files = fakeFiles({
      async openFolder(path) {
        if (endsWith(path, "vault")) throw systemError("EACCES");
        return systemFiles.openFolder(path);
      },
    });
    expect((await compare(["vault"], { files })).complete).toBe(false);
  });

  test("a link in the worktree is not compared", async () => {
    prepare(".env");
    write(root, "elsewhere", "x");
    symlinkSync(join(root, "elsewhere"), join(worktree, ".env"));
    const result = await compare([".env"]);
    expect(result).toEqual({ count: 0, paths: [], complete: true });
  });

  test("a folder below the depth that is walked leaves the comparison incomplete", async () => {
    prepare("/deep/");
    const levels = Array.from({ length: maxCopyDepth + 2 }, () => "d").join("/");
    write(worktree, `deep/${levels}/key`, "keep");
    expect((await compare(["deep"])).complete).toBe(false);
  });

  test("stops incomplete after 1,000 files compared", async () => {
    prepare("/data/");
    for (let at = 0; at < 1001; at++) write(worktree, `data/f${at}`, "x");
    const result = await compare(["data"]);
    expect(result.complete).toBe(false);
    expect(result.count).toBe(1000);
  });

  test("stops incomplete when the bytes compared would pass 100 MiB", async () => {
    prepare("/data/");
    for (const name of ["a", "b"]) {
      sparse(project, `data/${name}`, 60 * mebibyte);
      sparse(worktree, `data/${name}`, 60 * mebibyte);
    }
    const result = await compare(["data"]);
    expect(result.complete).toBe(false);
    expect(result.count).toBe(0);
  });

  test("a worktree file whose open handle's real path is outside is not compared", async () => {
    prepare(".env");
    write(worktree, ".env", "x");
    let opened = 0;
    const files = fakeFiles({
      async open(path) {
        const file = await systemFiles.open(path);
        return opened++ === 0
          ? patchedFile(file, { realPath: () => Promise.resolve(Buffer.from("/elsewhere/.env")) })
          : file;
      },
    });
    const result = await compare([".env"], { files });
    expect(result).toEqual({ count: 0, paths: [], complete: true });
  });

  test.each([
    { name: "at the deadline", step: 1000, complete: false },
    { name: "just before the deadline", step: 999, complete: true },
  ])("is incomplete when the clock reaches the deadline: $name", async ({ step, complete }) => {
    prepare("/data/");
    write(worktree, "data/a", "x");
    write(project, "data/a", "x");
    const clock = new TestClock();
    const deadline = clock.now() + 1000;
    let opened = 0;
    const slow = fakeFiles({
      async open(path) {
        if (opened++ === 0) clock.advance(step);
        return systemFiles.open(path);
      },
    });
    const result = await compare(["data"], { files: slow, clock, deadline });
    expect(result.complete).toBe(complete);
  });

  test("Git failing to answer leaves the comparison incomplete", async () => {
    prepare(".env");
    write(worktree, ".env", "x");
    const result = await compare([".env"], { ignored: () => Promise.reject(new Error("no git")) });
    expect(result).toEqual({ count: 0, paths: [], complete: false });
  });
});

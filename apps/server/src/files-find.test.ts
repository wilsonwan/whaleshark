import { mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errorCode } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { FileCall } from "./files-call.ts";
import { listFiles, maxListedBytes, maxListedPaths } from "./files-find.ts";
import { expectNoneOf, failure, useHarness, type Harness } from "./files-test-support.ts";
import { systemFiles, type FilesSystem, type FolderEntryName } from "./files-system.ts";
import { commitAll, git, initRepository, pathWith, writeGitWrapper } from "./git-test-support.ts";
import { gitRunner, type GitCommand } from "./git-run.ts";
import { MethodError } from "./method-error.ts";
import { systemSessionClock } from "./timeline.ts";

vi.setConfig({ testTimeout: 120_000 });

const harness = useHarness();

const fellBackLine = (reason: string) =>
  `files.find on project "p" listed the folder without Git: ${reason}`;

function sorted(paths: readonly string[]): string[] {
  return [...paths].sort();
}

function withGitScript(script: string) {
  return {
    environment: (base: Record<string, string>, root: string) => {
      const bin = join(root, "bin");
      writeGitWrapper(bin, base, script);
      return { ...base, PATH: pathWith(base, bin) };
    },
  };
}

function withoutGit() {
  return {
    environment: (base: Record<string, string>, root: string) => {
      const bin = join(root, "empty-bin");
      mkdirSync(bin, { recursive: true });
      return { ...base, PATH: bin };
    },
  };
}

function plainFolder(h: Harness): void {
  h.write("README.md", "r");
  h.write("src/app.ts", "a");
  h.write("node_modules/left/index.js", "x");
  h.write("lib/node_modules/also/index.js", "x");
  h.write("src/.GIT/hidden.txt", "x");
  h.write(".git/config", "x");
  h.write("docs/node_modules", "a file, not a folder");
}

const plainListing = ["README.md", "docs/node_modules", "src/app.ts"];

describe("in a Git work tree", () => {
  test("lists tracked and untracked files, and nothing ignored", async () => {
    const h = harness();
    initRepository(h.env, h.project);
    h.write(".gitignore", "build/\n");
    h.write("build/out.js", "x");
    h.write("src/app.ts", "a");
    commitAll(h.env, h.project);
    h.write("src/new.ts", "n");
    const found = await h.find("");
    expect(sorted(found.paths)).toEqual([".gitignore", "src/app.ts", "src/new.ts"]);
    expect(found.complete).toBe(true);
    expect(h.logs).toEqual([]);
  });

  test("lists only below the root when the root is a folder inside the work tree", async () => {
    const h = harness();
    initRepository(h.env, h.project);
    h.write("top.txt", "t");
    h.write("inner/a.txt", "a");
    commitAll(h.env, h.project);
    h.write("inner/b.txt", "b");
    h.folders.set("inner", join(h.project, "inner"));
    expect(sorted((await h.find("", "inner")).paths)).toEqual(["a.txt", "b.txt"]);
  });

  test("leaves out a submodule, a nested repository and a folder named .GIT", async () => {
    const h = harness();
    initRepository(h.env, h.project);
    h.write("a.txt", "a");
    const nested = join(h.project, "nested");
    initRepository(h.env, nested);
    h.write("nested/inside.txt", "n");
    commitAll(h.env, nested);
    git(h.env, h.project, "add", "a.txt", "nested");
    git(h.env, h.project, "commit", "-q", "-m", "with a submodule");
    const other = join(h.project, "other");
    initRepository(h.env, other);
    h.write("other/x.txt", "x");
    h.write("src/.GIT/hidden.txt", "x");
    expect((await h.find("")).paths).toEqual(["a.txt"]);
  });

  test("lists a file in conflict once", async () => {
    const h = harness();
    initRepository(h.env, h.project);
    h.write("c.txt", "base\n");
    commitAll(h.env, h.project);
    git(h.env, h.project, "checkout", "-q", "-b", "side");
    h.write("c.txt", "side\n");
    commitAll(h.env, h.project);
    git(h.env, h.project, "checkout", "-q", "main");
    h.write("c.txt", "main\n");
    commitAll(h.env, h.project);
    expect(() => git(h.env, h.project, "merge", "-q", "side")).toThrow();
    expect((await h.find("")).paths).toEqual(["c.txt"]);
  });

  test("skips a name that is not UTF-8", async () => {
    const h = harness();
    initRepository(h.env, h.project);
    h.write("ok.txt", "a");
    writeFileSync(Buffer.from(`${h.project}/bad-\xff.txt`, "latin1"), "b");
    expect((await h.find("")).paths).toEqual(["ok.txt"]);
  });
});

describe("outside a Git work tree", () => {
  test("walks every folder but .git in any case and node_modules", async () => {
    const h = harness();
    plainFolder(h);
    const found = await h.find("");
    expect(sorted(found.paths)).toEqual(plainListing);
    expect(found.complete).toBe(true);
    expect(h.logs).toEqual([]);
  });

  test("lists a link to a file by its own path and enters no link to a folder", async () => {
    const h = harness();
    const outside = join(h.root, "outside");
    mkdirSync(join(outside, "secret"), { recursive: true });
    writeFileSync(join(outside, "secret", "key.txt"), "k");
    writeFileSync(join(outside, "loose.txt"), "l");
    h.write("real/inner.txt", "i");
    symlinkSync(join(h.project, "real", "inner.txt"), join(h.project, "to-inner"));
    symlinkSync(join(outside, "loose.txt"), join(h.project, "to-loose"));
    symlinkSync(join(h.project, "real"), join(h.project, "to-real"));
    symlinkSync(join(outside, "secret"), join(h.project, "to-secret"));
    symlinkSync(join(h.project, "gone"), join(h.project, "broken"));
    expect(sorted((await h.find("")).paths)).toEqual(["real/inner.txt", "to-inner", "to-loose"]);
  });

  test("skips a name that is not UTF-8", async () => {
    const h = harness();
    h.write("ok.txt", "a");
    writeFileSync(Buffer.from(`${h.project}/bad-\xff.txt`, "latin1"), "b");
    mkdirSync(Buffer.from(`${h.project}/dir-\xff`, "latin1"));
    writeFileSync(Buffer.from(`${h.project}/dir-\xff/inside.txt`, "latin1"), "c");
    expect((await h.find("")).paths).toEqual(["ok.txt"]);
  });

  test("reads nothing outside the root when a folder is swapped for a link before it is opened", async () => {
    const outside = { path: "" };
    let swap = () => {};
    const h = harness({
      system: (base): FilesSystem => ({
        ...base,
        openFolder: (path) => {
          if (path.toString().endsWith("/sub") || path.toString().endsWith("/top/deep")) swap();
          return base.openFolder(path);
        },
      }),
    });
    outside.path = join(h.root, "outside");
    mkdirSync(join(outside.path, "sub"), { recursive: true });
    mkdirSync(join(outside.path, "top", "deep"), { recursive: true });
    writeFileSync(join(outside.path, "sub", "secret.txt"), "s");
    writeFileSync(join(outside.path, "top", "deep", "secret.txt"), "s");
    h.write("sub/mine.txt", "m");
    h.write("top/deep/mine.txt", "m");
    h.write("keep.txt", "k");
    swap = () => {
      swap = () => {};
      renameSync(join(h.project, "sub"), join(h.project, "moved-sub"));
      symlinkSync(join(outside.path, "sub"), join(h.project, "sub"));
      renameSync(join(h.project, "top"), join(h.project, "moved-top"));
      symlinkSync(join(outside.path, "top"), join(h.project, "top"));
    };
    const found = await h.find("");
    expect(found.paths.filter((path) => path.includes("secret"))).toEqual([]);
    expect(found.paths).toContain("keep.txt");
  });
});

describe("when Git fails", () => {
  test.each([
    [
      "exits with an error",
      withGitScript('case "$*" in *ls-files*) exit 3;; esac'),
      errorCode.gitFailed,
    ],
    ["is missing", withoutGit(), errorCode.gitUnavailable],
  ])("lists the folder without Git when it %s, and logs one line", async (_, options, reason) => {
    const h = harness(options);
    plainFolder(h);
    const found = await h.find("");
    expect(sorted(found.paths)).toEqual(plainListing);
    expect(h.logs).toEqual([fellBackLine(reason)]);
  });

  test("lists the folder without Git when the runner is busy, and logs one line", async () => {
    const h = harness({
      wrapGit: () => () =>
        Promise.reject(
          new MethodError(errorCode.gitBusy, "The server is running too many Git commands."),
        ),
    });
    plainFolder(h);
    expect(sorted((await h.find("")).paths)).toEqual(plainListing);
    expect(h.logs).toEqual([fellBackLine(errorCode.gitBusy)]);
  });

  test("lists the folder without Git when only the untracked listing fails", async () => {
    const h = harness(withGitScript('case "$*" in *--others*) exit 3;; esac'));
    initRepository(h.env, h.project);
    h.write("tracked.txt", "t");
    commitAll(h.env, h.project);
    h.write("untracked.txt", "u");
    expect(sorted((await h.find("")).paths)).toEqual(["tracked.txt", "untracked.txt"]);
    expect(h.logs).toEqual([fellBackLine(errorCode.gitFailed)]);
  });

  test("logs no path, query or name", async () => {
    const h = harness(
      withGitScript('case "$*" in *ls-files*) echo "fatal: $PWD" >&2; exit 3;; esac'),
    );
    h.write("secret-name.txt", "s");
    await h.find("secret-query");
    expect(h.logs).toHaveLength(1);
    expect(expectNoneOf(h.logs, [h.root, "secret-name", "secret-query"])).toEqual([]);
  });
});

describe("the working folder", () => {
  test("that no longer exists gives not_found with no path", async () => {
    const h = harness();
    rmSync(h.project, { recursive: true });
    expect(await failure(h.rawFind(""))).toEqual({
      code: errorCode.notFound,
      message: "The working folder no longer exists.",
    });
    expect(h.files.running).toBe(0);
  });

  test("that cannot be entered gives permission_denied with no path", async () => {
    const h = harness();
    h.deny(h.project);
    const refused = await failure(h.rawFind(""));
    expect(refused.code).toBe(errorCode.permissionDenied);
    expect(expectNoneOf([refused.message], [h.root])).toEqual([]);
  });
});

function fileCallWith(runGit: (command: GitCommand) => void): FileCall {
  return new FileCall({
    root: Buffer.from("/"),
    system: systemFiles,
    runGit: async (command) => {
      runGit(command);
      return { code: 0, stdout: Buffer.alloc(0), cut: false, stderr: "" };
    },
    startedAt: 0,
    abandon: { abandoned: false },
  });
}

describe("FileCall.git", () => {
  test("fails past its output limit unless asked to cut", async () => {
    const commands: GitCommand[] = [];
    const call = fileCallWith((command) => commands.push(command));
    await call.git("/", ["status"], 10);
    await call.git("/", ["status"], 10, { overflow: "cut" });
    expect(commands.map((command) => command.overflow)).toEqual(["fail", "cut"]);
  });
});

function fakeRoot(base: FilesSystem, root: string, entries: () => AsyncIterable<FolderEntryName>) {
  const fake: FilesSystem = {
    ...base,
    openFolder: async (path) => {
      const opened = await base.openFolder(path);
      if (path.toString() !== root) return opened;
      return { ...opened, entries };
    },
  };
  return fake;
}

async function* fileEntries(count: number, name: (index: number) => string) {
  for (let index = 0; index < count; index++) {
    yield { name: Buffer.from(name(index)), kind: "file" as const };
  }
}

function heldBytes(paths: readonly string[]): number {
  return paths.reduce((total, path) => total + Buffer.byteLength(path), 0);
}

function listingOf(h: Harness, system: FilesSystem = systemFiles) {
  const fellBack: string[] = [];
  const listing = listFiles(
    new FileCall({
      root: Buffer.from(h.project),
      system,
      runGit: gitRunner({ environment: () => Promise.resolve(h.env), clock: systemSessionClock }),
      startedAt: systemSessionClock.now(),
      abandon: { abandoned: false },
    }),
    (reason) => fellBack.push(reason),
  );
  return { listing, fellBack };
}

const longPath = (index: number) => `${index}`.padStart(4000, "n");

describe("the limits of a listing", () => {
  test("a walk reads at most 200,000 paths, holds each, and is not complete past them", async () => {
    const h = harness();
    const walk = (count: number) =>
      listingOf(
        h,
        fakeRoot(systemFiles, h.project, () => fileEntries(count, (index) => `f${index}`)),
      );
    const atLimit = await walk(maxListedPaths).listing;
    expect([atLimit.paths.length, atLimit.complete]).toEqual([200_000, true]);
    const past = await walk(maxListedPaths + 1).listing;
    expect([past.paths.length, past.complete]).toEqual([200_000, false]);
  });

  test("a walk holds at most 32 MiB of paths, and is not complete past them", async () => {
    const h = harness();
    const { listing } = listingOf(
      h,
      fakeRoot(systemFiles, h.project, () => fileEntries(12_000, longPath)),
    );
    const found = await listing;
    expect(found.complete).toBe(false);
    expect(heldBytes(found.paths)).toBeLessThanOrEqual(32 * 1024 * 1024);
    expect(heldBytes(found.paths)).toBeGreaterThan(32 * 1024 * 1024 - 4000);
    expect(maxListedBytes).toBe(32 * 1024 * 1024);
  });

  test("Git's listing reads at most 200,000 paths, and is not complete past them", async () => {
    const h = harness(
      withGitScript(
        `case "$*" in *--stage*) awk 'BEGIN { for (i = 1; i <= ${maxListedPaths + 1}; i++) printf "100644 e69de29bb2d1d6434b8b29ae775ad8c2e48c5391 0\\tf%d\\n", i }' | tr '\\n' '\\0'; exit 0;; *--others*) exit 0;; esac`,
      ),
    );
    const { listing, fellBack } = listingOf(h);
    const found = await listing;
    expect([found.paths.length, found.complete]).toEqual([200_000, false]);
    expect(found.paths.at(-1)).toBe("f200000");
    expect(fellBack).toEqual([]);
  });

  test("Git's listing holds at most 32 MiB of output, and is not complete past it", async () => {
    const h = harness(
      withGitScript(
        `case "$*" in *--stage*) exit 0;; *--others*) awk 'BEGIN { p = sprintf("%3996s", ""); gsub(/ /, "p", p); for (i = 1; i <= 12000; i++) printf "%04d%s\\n", i, p }' | tr '\\n' '\\0'; exit 0;; esac`,
      ),
    );
    const { listing, fellBack } = listingOf(h);
    const found = await listing;
    expect(found.complete).toBe(false);
    expect(found.paths.length * 4001).toBeLessThanOrEqual(32 * 1024 * 1024);
    expect(found.paths.length * 4001).toBeGreaterThan(32 * 1024 * 1024 - 4001);
    expect(fellBack).toEqual([]);
  });

  test("Git's untracked listing has only what the tracked listing left of the 32 MiB", async () => {
    const h = harness(
      withGitScript(
        `case "$*" in *--stage*) awk 'BEGIN { p = sprintf("%3996s", ""); gsub(/ /, "t", p); for (i = 1; i <= 6000; i++) printf "100644 e69de29bb2d1d6434b8b29ae775ad8c2e48c5391 0\\t%04d%s\\n", i, p }' | tr '\\n' '\\0'; exit 0;; *--others*) awk 'BEGIN { p = sprintf("%3996s", ""); gsub(/ /, "u", p); for (i = 1; i <= 6000; i++) printf "%04d%s\\n", i, p }' | tr '\\n' '\\0'; exit 0;; esac`,
      ),
    );
    const { listing } = listingOf(h);
    const found = await listing;
    expect(found.complete).toBe(false);
    const tracked = found.paths.filter((path) => path.endsWith("t"));
    expect(tracked).toHaveLength(6000);
    const output = 6000 * 4051 + (found.paths.length - 6000) * 4001;
    expect(output).toBeLessThanOrEqual(32 * 1024 * 1024);
    expect(output).toBeGreaterThan(32 * 1024 * 1024 - 4001);
  });
});

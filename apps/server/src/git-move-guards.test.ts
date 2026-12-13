import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  existsSync,
  readdirSync,
  realpathSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { beforeEach, afterEach, test, vi, expect, describe } from "vite-plus/test";
import { MoveFiles } from "./git-move-files.ts";
import { listedMovePaths } from "./git-move.ts";
import { inspect, MoveGit, replaceIndex, save } from "./git-move-trees.ts";
import { cleanScratch, createScratch, inventory } from "./git-move-scratch.ts";
import { MethodError } from "./method-error.ts";

let root: string;
const commit = "1".repeat(40);
const base = { oid: "2".repeat(40), mode: "100644" };
const staged = { oid: "3".repeat(40), mode: "100644" };
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "guards-")));
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

function fakeGit() {
  return new MoveGit(async () => {
    throw new Error("unexpected Git command");
  }, root);
}
function inspectPaths(paths: number, bytes?: number) {
  const git = fakeGit();
  const names = Array.from({ length: paths }, (_, i) => "path" + i);
  vi.spyOn(git, "entries").mockResolvedValue(
    new Map(bytes === undefined ? names.map((name) => [name, base]) : []),
  );
  vi.spyOn(git, "records").mockResolvedValue(bytes === undefined ? [] : names);
  const files = new MoveFiles(commit, () => {});
  vi.spyOn(files, "size").mockResolvedValue(bytes ?? 0);
  vi.spyOn(files, "read").mockResolvedValue(staged);
  const dir = join(root, ".git");
  return inspect(
    git,
    { root, gitDir: dir, common: dir, folder: root, sessionPath: "", folders: [] },
    commit,
    join(root, "data"),
    files,
  );
}

test("10,000 changed tracked files fit and one more fails", async () => {
  expect((await inspectPaths(10000)).changes).toHaveLength(10000);
  await expect(inspectPaths(10001)).rejects.toMatchObject({ code: "too_large" });
});
test("the inventory allows exactly 1 GiB of untracked files", async () => {
  expect((await inspectPaths(1, 1024 ** 3)).untrackedBytes).toBe(1024 ** 3);
  await expect(inspectPaths(1, 1024 ** 3 + 1)).rejects.toMatchObject({ code: "too_large" });
});
test.each([1024 ** 2, 1024 ** 2 + 1])(
  "a %i byte stream reads at most a MiB per chunk and enforces the remaining copy budget",
  async (size) => {
    writeFileSync(join(root, "large"), Buffer.alloc(size));
    const check = vi.fn();
    const files = new MoveFiles(commit, check);
    await files.read(root, "large", join(root, "copy"), size);
    expect(readFileSync(join(root, "copy")).length).toBe(size);
    expect(check).toHaveBeenCalledTimes(size === 1024 ** 2 ? 3 : 4);
    await expect(files.read(root, "large", join(root, "over"), size - 1)).rejects.toMatchObject({
      code: "too_large",
    });
    expect(existsSync(join(root, "over"))).toBe(false);
  },
);
test.each([true, false])(
  "a move requests fail-on-overflow for Git replies at the byte boundary, listing %s",
  async (listing) => {
    const limit = listing ? 32 * 1024 ** 2 : 1024 ** 2;
    let length = limit;
    const git = new MoveGit(async ({ maxStdout, overflow }) => {
      expect(overflow).toBe("fail");
      if (length > maxStdout) throw new MethodError("too_large", "output");
      return { stdout: Buffer.alloc(length), stderr: "", code: 0, cut: false };
    }, root);
    expect((await git.command(["read"], undefined, undefined, listing)).length).toBe(limit);
    length++;
    await expect(git.command(["read"], undefined, undefined, listing)).rejects.toMatchObject({
      code: "too_large",
    });
  },
);
test("only twenty paths of 4096 characters are displayed", () => {
  const full = "p".repeat(4096);
  const result = listedMovePaths([full, full + "x", ...Array<string>(19).fill("s")]);
  expect(result.count).toBe(21);
  expect(result.paths).toHaveLength(20);
  expect(result.paths.slice(0, 2)).toEqual([full, full]);
});

describe("move index guards", () => {
  test.each([
    "scratch",
    "lock",
    "index",
    "contents",
    "after check",
    "scratch lock",
    "existing scratch",
  ])("preserve a replacement %s", async (kind) => {
    const git = fakeGit();
    const index = join(root, "index");
    const scratch = join(root, "scratch");
    writeFileSync(index, "before");
    const name =
      kind === "scratch" || kind === "existing scratch"
        ? scratch
        : kind === "lock"
          ? index + ".lock"
          : kind === "scratch lock"
            ? scratch + ".lock"
            : index;
    if (kind === "existing scratch") writeFileSync(name, "later");
    vi.spyOn(git, "entries")
      .mockResolvedValueOnce(new Map([["file", staged]]))
      .mockResolvedValue(new Map([["file", base]]));
    vi.spyOn(git, "update").mockResolvedValue();
    const replace = () => {
      if (kind === "contents") writeFileSync(name, "later");
      else {
        writeFileSync(name + ".other", "later");
        renameSync(name + ".other", name);
      }
    };
    const snapshot = {
      head: { commit, branch: null },
      submodules: [],
      untrackedBytes: 0,
      changes: [{ path: "file", base, index: staged, clean: base, work: staged }],
    };
    const run = replaceIndex(
      git,
      root,
      snapshot,
      "base",
      "",
      () => {
        expect(existsSync(index + ".lock")).toBe(true);
        if (kind === "after check" || kind === "lock") replace();
      },
      scratch,
      async () => {
        if (!["after check", "lock", "existing scratch"].includes(kind)) replace();
      },
    );
    if (kind === "scratch lock") await run;
    else await expect(run).rejects.toThrow();
    expect(readFileSync(name, "utf8")).toBe("later");
    if (!["lock", "index", "after check", "contents"].includes(kind))
      expect(readFileSync(index, "utf8")).toBe("before");
  });
});

test.each(["move", "clear"] as const)(
  "a %s scratch inventory preserves replaced files",
  async (kind) => {
    const scratch = await createScratch(root, kind);
    const path = join(scratch.temp, "source-index");
    writeFileSync(path, "original");
    await inventory(scratch, () => {});
    renameSync(path, path + "-away");
    writeFileSync(path, "later");
    await expect(cleanScratch(root, scratch)).rejects.toThrow();
    expect(readFileSync(path, "utf8")).toBe("later");
  },
);

test.each(["root", "parent", "nested"])(
  "a changed %s cannot lead a file read out of the checkout",
  async (kind) => {
    const files = new MoveFiles(commit, () => {});
    const outside = join(root, "other");
    mkdirSync(outside);
    writeFileSync(join(outside, "file"), "private");
    symlinkSync(outside, join(root, "link"));
    if (kind === "root") await expect(files.read(join(root, "link"), "file")).rejects.toThrow();
    if (kind === "parent") expect(await files.read(root, "link/file")).toBeNull();
    if (kind === "nested") {
      mkdirSync(join(outside, ".git"));
      await expect(files.read(root, "other/file")).rejects.toThrow();
    }
  },
);
test.each([1, 2, 3])("recheck the open parent at confirmation %i", async (when) => {
  const folder = join(root, "folder");
  mkdirSync(folder);
  writeFileSync(join(folder, "file"), "owned");
  const files = new MoveFiles(commit, () => {});
  const entry = await files.read(root, "folder/file");
  let at = 0;
  await expect(
    files.replace(root, "folder/file", entry, null, "", false, false, undefined, async () => {
      if (++at === when) {
        renameSync(folder, folder + "-away");
        mkdirSync(folder);
        writeFileSync(join(folder, "file"), "other");
      }
    }),
  ).rejects.toMatchObject({ code: "changed" });
  expect(at).toBe(when);
  expect(readFileSync(join(folder + "-away", "file"), "utf8")).toBe("owned");
  expect(readFileSync(join(folder, "file"), "utf8")).toBe("other");
});
test.each([1, 2])(
  "the displaced bytes are compared before confirmation %i can advance",
  async (when) => {
    const path = join(root, "file");
    writeFileSync(path, "before");
    const files = new MoveFiles(commit, () => {});
    const entry = await files.read(root, "file");
    let at = 0;
    await expect(
      files.replace(root, "file", entry, null, "", false, false, undefined, async () => {
        if (++at !== when) return;
        const held = readdirSync(root).find((p) => p.endsWith(".old"));
        writeFileSync(held ? join(root, held) : path, "edited");
      }),
    ).rejects.toMatchObject({ code: "changed" });
    expect(at).toBe(when);
    expect(readFileSync(path, "utf8")).toBe("edited");
  },
);

test("a symlink above the checkout root cannot redirect a file read", async () => {
  const files = new MoveFiles(commit, () => {});
  const real = join(root, "real");
  mkdirSync(join(real, "checkout"), { recursive: true });
  writeFileSync(join(real, "checkout", "file"), "later");
  symlinkSync(real, join(root, "alias"));
  await expect(files.read(join(root, "alias", "checkout"), "file")).rejects.toMatchObject({
    code: "git_failed",
  });
});

test("an unrecorded recovery scratch file stays in place", async () => {
  const scratch = await createScratch(root, "clear");
  const path = join(scratch.temp, "other");
  writeFileSync(path, "later");
  await expect(cleanScratch(root, scratch)).rejects.toThrow();
  expect(readFileSync(path, "utf8")).toBe("later");
});

test("saving each untracked blob consumes the remaining copy budget", async () => {
  const git = fakeGit();
  const files = new MoveFiles(commit, () => {});
  const dir = join(root, ".git");
  const temp = join(root, "scratch");
  mkdirSync(temp);
  writeFileSync(join(root, "first"), "one");
  writeFileSync(join(root, "second"), "two");
  vi.spyOn(git, "entries").mockResolvedValue(new Map());
  vi.spyOn(git, "records").mockResolvedValue(["first", "second"]);
  const read = vi.spyOn(files, "read");
  vi.spyOn(git, "command").mockImplementation(async (args) => {
    if (args[0] === "read-tree") return Buffer.alloc(0);
    throw new Error("saved");
  });
  await expect(
    save(
      git,
      { root, gitDir: dir, common: dir, folder: root, sessionPath: "", folders: [] },
      join(root, "data"),
      temp,
      files,
      { commit, branch: null },
    ),
  ).rejects.toThrow("saved");
  const copies = read.mock.calls.filter((args) => args[2]);
  expect(copies.map((args) => args[3])).toEqual([1024 ** 3, 1024 ** 3 - 3]);
});

test.each(["wrong entry", "added entry"])(
  "a scratch index with a %s fails before publication",
  async (kind) => {
    const git = fakeGit();
    const index = join(root, "index");
    const scratch = join(root, "scratch");
    writeFileSync(index, "before");
    const before = new Map([["file", staged]]);
    vi.spyOn(git, "entries")
      .mockResolvedValueOnce(before)
      .mockResolvedValueOnce(
        kind === "wrong entry"
          ? new Map(before)
          : new Map([
              ["file", base],
              ["other", staged],
            ]),
      );
    vi.spyOn(git, "update").mockImplementation(async () => {
      writeFileSync(scratch, "incorrect");
    });
    await expect(
      replaceIndex(
        git,
        root,
        {
          head: { commit, branch: null },
          submodules: [],
          untrackedBytes: 0,
          changes: [{ path: "file", base, index: staged, clean: base, work: staged }],
        },
        "base",
        "",
        () => {},
        scratch,
      ),
    ).rejects.toMatchObject({ code: "git_failed" });
    expect(readFileSync(index, "utf8")).toBe("before");
    expect(existsSync(index + ".lock")).toBe(false);
  },
);

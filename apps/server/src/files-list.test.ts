import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { errorCode, methods } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import {
  expectNoneOf,
  failure,
  hasMkfifo,
  makeFifo,
  names,
  useHarness,
} from "./files-test-support.ts";
import { initRepository } from "./git-test-support.ts";

vi.setConfig({ testTimeout: 120_000 });

const harness = useHarness();

describe("files.list", () => {
  test("lists the root with no path, and a folder by its path", async () => {
    const h = harness();
    h.write("a.txt", "abc");
    h.write("sub/b.txt", "hello");
    const root = await h.list();
    expect(root.path).toBe("");
    expect(root.entries).toEqual([
      { name: "sub", kind: "folder" },
      { name: "a.txt", kind: "file", size: 3 },
    ]);
    expect(root).toMatchObject({
      truncated: false,
      total: 2,
      complete: true,
      unlisted: 0,
      ignored: "none",
    });
    const sub = await h.list("sub");
    expect(sub.path).toBe("sub");
    expect(sub.entries).toEqual([{ name: "b.txt", kind: "file", size: 5 }]);
  });

  test("lists an empty folder", async () => {
    const h = harness();
    expect(await h.list()).toMatchObject({ entries: [], total: 0, complete: true });
  });

  test("lists names with awkward characters exactly, and each is readable by its path", async () => {
    const h = harness();
    const awkward = [
      "a b",
      "new\nline",
      "tab\tname",
      'quo"te',
      "back\\slash",
      "-lead",
      "‮evil",
      "héllo ☃ 日本",
    ];
    for (const name of awkward) h.write(name, `content of ${name}`);
    const listed = await h.list();
    expect(names(listed).toSorted()).toEqual(awkward.toSorted());
    for (const name of awkward) {
      const page = await h.read(name);
      expect(page.content).toEqual({ kind: "text", text: `content of ${name}` });
    }
  });

  test("counts a name that is not valid UTF-8 in unlisted and leaves it out", async () => {
    const h = harness();
    h.write("ok.txt", "x");
    writeFileSync(
      Buffer.concat([Buffer.from(`${h.project}/`), Buffer.from([0x66, 0xff, 0x67])]),
      "",
    );
    const listed = await h.list();
    expect(names(listed)).toEqual(["ok.txt"]);
    expect(listed).toMatchObject({ unlisted: 1, total: 2, complete: true });
  });

  test("never lists .git in any case, a folder or a file, in a repository or not", async () => {
    const h = harness();
    initRepository(h.baseEnv, h.project);
    h.write("keep.txt", "x");
    h.write("sub/.GIT/config", "x");
    h.write("sub/other.txt", "x");
    h.write("wt/.git", "gitdir: /nowhere\n");
    h.write("wt/other.txt", "x");
    expect(names(await h.list())).toEqual(["sub", "wt", "keep.txt"]);
    expect(names(await h.list("sub"))).toEqual(["other.txt"]);
    expect(names(await h.list("wt"))).toEqual(["other.txt"]);
  });

  test("refuses a path with a .git part before reading anything", () => {
    const params = methods["files.read"].params;
    for (const path of [".git/config", "sub/.GIT/x", ".Git"]) {
      expect(params.safeParse({ target: { project: "p" }, path }).success).toBe(false);
      expect(
        methods["files.list"].params.safeParse({ target: { project: "p" }, path }).success,
      ).toBe(false);
    }
  });

  test("sorts folders first, then by name ignoring case, with ties in byte order", async () => {
    const h = harness();
    for (const folder of ["b", "A", "a", "Zed"]) h.mkdir(folder);
    for (const file of ["c", "B", "a.txt", "bb", "Bb", "_x"]) h.write(file);
    symlinkSync("a", join(h.project, "bl"));
    expect(names(await h.list())).toEqual([
      "A",
      "a",
      "b",
      "Zed",
      "_x",
      "a.txt",
      "B",
      "Bb",
      "bb",
      "bl",
      "c",
    ]);
  });

  test("gives each entry its kind, and a size for a file only", async () => {
    const h = harness();
    h.write("file.txt", "12345");
    h.mkdir("folder");
    symlinkSync("file.txt", join(h.project, "link"));
    const listed = await h.list();
    expect(listed.entries).toEqual([
      { name: "folder", kind: "folder" },
      { name: "file.txt", kind: "file", size: 5 },
      { name: "link", kind: "link", link: { to: "file", target: "file.txt" } },
    ]);
  });

  test.skipIf(!hasMkfifo)(
    "lists a named pipe and a socket as other (skipped without mkfifo)",
    async () => {
      const h = harness();
      makeFifo(join(h.project, "pipe"));
      const socketPath = join(h.project, "sock");
      const server = createServer();
      await new Promise<void>((resolve) => server.listen(socketPath, resolve));
      try {
        const listed = await h.list();
        expect(listed.entries).toEqual([
          { name: "pipe", kind: "other" },
          { name: "sock", kind: "other" },
        ]);
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    },
  );

  test("refuses a file, a missing path and a folder the server cannot list", async () => {
    const h = harness();
    h.write("secret-file.txt", "x");
    const locked = h.mkdir("locked-folder");
    h.deny(locked);
    expect(await failure(h.list("secret-file.txt"))).toEqual({
      code: errorCode.notAFolder,
      message: "This is not a folder.",
    });
    expect(await failure(h.list("missing-folder"))).toEqual({
      code: errorCode.notFound,
      message: "This folder does not exist.",
    });
    expect(await failure(h.list("locked-folder"))).toEqual({
      code: errorCode.permissionDenied,
      message: "The server cannot list this folder.",
    });
    expect(
      expectNoneOf(h.logs, ["secret-file.txt", "missing-folder", "locked-folder", h.project]),
    ).toEqual([]);
    expect(h.logs).toHaveLength(2);
    for (const line of h.logs) {
      expect(line).toMatch(/^files\.list on project "p" failed with [a-z_]+ after \d+ ms$/);
    }
  });

  test("refuses an unknown id and a working folder that was removed", async () => {
    const h = harness();
    expect(await failure(h.list(undefined, "nobody"))).toEqual({
      code: errorCode.notFound,
      message: "No project has this id.",
    });
    const gone = join(h.root, "gone");
    mkdirSync(gone);
    h.folders.set("g", gone);
    await h.list(undefined, "g");
    rmSync(gone, { recursive: true });
    expect(await failure(h.list(undefined, "g"))).toEqual({
      code: errorCode.notFound,
      message: "The working folder no longer exists.",
    });
    expect(h.logs).toEqual([]);
  });

  test("returns 5,000 entries whole, and truncates at 5,001", async () => {
    const h = harness();
    const folder = h.mkdir("five");
    for (let index = 0; index < 5000; index++) writeFileSync(join(folder, `f${index}`), "");
    expect(await h.list("five")).toMatchObject({ truncated: false, total: 5000, complete: true });
    writeFileSync(join(folder, "extra"), "");
    const over = await h.list("five");
    expect(over.entries).toHaveLength(5000);
    expect(over).toMatchObject({ truncated: true, total: 5001, complete: true });
  });

  test("reads at most 20,000 entries and returns at most 5,000, with complete false only past 20,000", async () => {
    const h = harness();
    const folder = h.mkdir("many");
    const make = (from: number, to: number) => {
      for (let index = from; index < to; index++) {
        writeFileSync(join(folder, `f${String(index).padStart(5, "0")}`), "");
      }
    };
    make(0, 20_000);
    const exact = await h.list("many");
    expect(exact).toMatchObject({ total: 20_000, complete: true, truncated: true });
    expect(exact.entries).toHaveLength(5000);
    make(20_000, 20_001);
    const past = await h.list("many");
    expect(past).toMatchObject({ total: 20_000, complete: false, truncated: true });
    expect(past.entries).toHaveLength(5000);
    make(20_001, 30_000);
    const thirty = await h.list("many");
    expect(thirty).toMatchObject({ total: 20_000, complete: false, truncated: true });
    expect(thirty.entries).toHaveLength(5000);
  });
});

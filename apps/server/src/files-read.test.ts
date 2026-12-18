import { rmSync, renameSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { errorCode, maxFilePageBytes, type FilesReadResult } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import {
  expectNoneOf,
  failure,
  hasMkfifo,
  makeFifo,
  releasePipe,
  useHarness,
  type Harness,
} from "./files-test-support.ts";
import type { FilesSystem } from "./files-system.ts";
import { withTimeout } from "./test-support.ts";

vi.setConfig({ testTimeout: 120_000 });

const harness = useHarness();

const mib = 1024 * 1024;

function textOf(page: FilesReadResult): string {
  if (page.content.kind !== "text") throw new Error(`The page is ${page.content.kind}`);
  return page.content.text;
}

async function allPages(h: Harness, path: string): Promise<FilesReadResult[]> {
  const pages: FilesReadResult[] = [];
  let offset = 0;
  for (;;) {
    const page = await h.read(path, { offset });
    pages.push(page);
    if (page.next === null) return pages;
    offset = page.next;
  }
}

describe("files.read pages", () => {
  test("reads an empty file as an empty text page", async () => {
    const h = harness();
    h.write("empty");
    const page = await h.read("empty");
    expect(page).toMatchObject({
      size: 0,
      start: 0,
      next: null,
      content: { kind: "text", text: "" },
    });
    expect(page.version.length).toBeLessThanOrEqual(200);
  });

  test("reads a 3 MiB text file in three pages, each ending at a line end", async () => {
    const h = harness();
    const line = `${"x".repeat(1023)}\n`;
    const content = line.repeat((3 * mib) / line.length);
    h.write("big.txt", content);
    const pages = await allPages(h, "big.txt");
    expect(pages).toHaveLength(3);
    expect(pages.map((page) => page.next)).toEqual([mib, 2 * mib, null]);
    let joined = "";
    let expectedStart = 0;
    for (const page of pages) {
      expect(page.start).toBe(expectedStart);
      const text = textOf(page);
      expect(Buffer.byteLength(text)).toBeLessThanOrEqual(maxFilePageBytes);
      if (page.next !== null) {
        expect(text.endsWith("\n")).toBe(true);
        expect(page.next).toBe(page.start + Buffer.byteLength(text));
        expectedStart = page.next;
      }
      joined += text;
    }
    expect(joined).toBe(content);
  });

  test("ends a page at the last line end within 1 MiB when lines do not divide it", async () => {
    const h = harness();
    const content = "0123456789abcdef\n".repeat(70_000);
    h.write("odd.txt", content);
    const pages = await allPages(h, "odd.txt");
    expect(pages[0]!.next).toBe(Math.floor(maxFilePageBytes / 17) * 17);
    expect(pages.map(textOf).join("")).toBe(content);
  });

  test("splits one 3 MiB line at whole characters", async () => {
    const h = harness();
    const content = "€".repeat(mib);
    h.write("line.txt", content);
    const pages = await allPages(h, "line.txt");
    expect(pages.length).toBeGreaterThan(3);
    expect(pages[0]!.next).toBe(349_525 * 3);
    expect(pages.map(textOf).join("")).toBe(content);
    for (const page of pages) {
      expect(Buffer.byteLength(textOf(page))).toBeLessThanOrEqual(maxFilePageBytes);
    }
  });

  test("moves start to the next character when offset falls inside one", async () => {
    const h = harness();
    h.write("euro.txt", "€€€");
    expect(await h.read("euro.txt", { offset: 3 })).toMatchObject({
      start: 3,
      content: { kind: "text", text: "€€" },
    });
    for (const offset of [1, 2]) {
      expect(await h.read("euro.txt", { offset })).toMatchObject({
        start: 3,
        next: null,
        content: { kind: "text", text: "€€" },
      });
    }
    expect(await h.read("euro.txt", { offset: 7 })).toMatchObject({
      start: 9,
      content: { kind: "text", text: "" },
    });
  });

  test("gives an empty page with no next for an offset past the end", async () => {
    const h = harness();
    h.write("short.txt", "0123456789");
    for (const offset of [10, 11, 5000]) {
      const page = await h.read("short.txt", { offset });
      expect(page).toMatchObject({ size: 10, next: null, content: { kind: "text", text: "" } });
    }
  });

  test("a page is at most 1 MiB, and one more byte makes two pages", async () => {
    const h = harness();
    h.write("exact", "x".repeat(mib));
    expect(await h.read("exact")).toMatchObject({ next: null });
    h.write("over", "x".repeat(mib + 1));
    const over = await h.read("over");
    expect(over.next).toBe(mib);
    expect(Buffer.byteLength(textOf(over))).toBe(mib);
    expect(await h.read("over", { offset: mib })).toMatchObject({
      start: mib,
      next: null,
      content: { kind: "text", text: "x" },
    });
  });

  test("checks a page after the first for a NUL byte", async () => {
    const h = harness();
    const first = "line\n".repeat(mib / 5 + 10);
    h.write(
      "late-nul",
      Buffer.concat([Buffer.from(first), Buffer.from([0]), Buffer.from("tail\n")]),
    );
    const pages = await allPages(h, "late-nul");
    expect(pages[0]!.content.kind).toBe("text");
    expect(pages.at(-1)!.content).toEqual({ kind: "binary" });
  });
});

describe("files.read content", () => {
  test("says binary for a PNG, with no text", async () => {
    const h = harness();
    h.write("a.png", Buffer.from("89504e470d0a1a0a0000000d4948445200000001", "hex"));
    expect(await h.read("a.png")).toMatchObject({
      start: 0,
      next: null,
      content: { kind: "binary" },
    });
  });

  test("says not-utf8 for Latin-1 text", async () => {
    const h = harness();
    h.write("latin1.txt", Buffer.from("caf\xe9 cr\xe8me\n", "latin1"));
    expect((await h.read("latin1.txt")).content).toEqual({ kind: "not-utf8" });
  });

  test("keeps a byte order mark and Windows line ends byte for byte", async () => {
    const h = harness();
    const bytes = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from("one\r\ntwo\ttab\r\n\u0001end"),
    ]);
    h.write("bom.txt", bytes);
    const page = await h.read("bom.txt");
    expect(Buffer.from(textOf(page))).toEqual(bytes);
    expect(textOf(page).startsWith("﻿")).toBe(true);
    expect(page.size).toBe(bytes.length);
  });

  test("says unchanged for a known version without reading, and text again after a change", async () => {
    const reads: number[] = [];
    const h = harness({
      system: (base): FilesSystem => ({
        ...base,
        open: async (path) => {
          const file = await base.open(path);
          return {
            ...file,
            read: (...args) => {
              reads.push(args[2]);
              return file.read(...args);
            },
          };
        },
      }),
    });
    h.write("note.txt", "first");
    const first = await h.read("note.txt");
    expect(reads.length).toBeGreaterThan(0);
    reads.length = 0;
    const same = await h.read("note.txt", { known: first.version, offset: 2 });
    expect(same).toEqual({
      version: first.version,
      size: 5,
      start: 2,
      next: null,
      content: { kind: "unchanged" },
    });
    expect(reads).toEqual([]);
    writeFileSync(join(h.project, "note.txt"), "second");
    utimesSync(join(h.project, "note.txt"), 1_000_000, 1_000_000);
    const changed = await h.read("note.txt", { known: first.version });
    expect(changed.version).not.toBe(first.version);
    expect(changed.content).toEqual({ kind: "text", text: "second" });
  });

  test("keeps version within 200 characters", async () => {
    const h = harness();
    h.write("v", "x");
    expect((await h.read("v")).version.length).toBeLessThanOrEqual(200);
  });
});

describe("files.read changes", () => {
  test("gives another version for a file replaced between two pages", async () => {
    const h = harness();
    h.write("moving.txt", "0123456789\n".repeat(200_000));
    const first = await h.read("moving.txt");
    expect(first.next).not.toBeNull();
    h.write("moving.txt.new", "ABCDEFGHIJ\n".repeat(200_000));
    renameSync(join(h.project, "moving.txt.new"), join(h.project, "moving.txt"));
    const second = await h.read("moving.txt", { offset: first.next! });
    expect(second.version).not.toBe(first.version);
    expect(textOf(second).startsWith("ABCDEFGHIJ")).toBe(true);
  });

  test("gives another version for a file rewritten in place", async () => {
    const h = harness();
    h.write("same-size", "aaaa");
    const first = await h.read("same-size");
    writeFileSync(join(h.project, "same-size"), "bbbb");
    utimesSync(join(h.project, "same-size"), 2_000_000, 2_000_000);
    expect((await h.read("same-size")).version).not.toBe(first.version);
  });

  test("gives an empty page and the new size for a file shrunk below the offset", async () => {
    const h = harness();
    h.write("shrink.txt", "0123456789\n".repeat(200_000));
    const first = await h.read("shrink.txt");
    truncateSync(join(h.project, "shrink.txt"), 100);
    const second = await h.read("shrink.txt", { offset: first.next! });
    expect(second).toMatchObject({ size: 100, next: null, content: { kind: "text", text: "" } });
  });

  test("refuses a file deleted after it was listed", async () => {
    const h = harness();
    h.write("gone-file.txt", "x");
    await h.list();
    rmSync(join(h.project, "gone-file.txt"));
    expect(await failure(h.read("gone-file.txt"))).toEqual({
      code: errorCode.notFound,
      message: "This file does not exist.",
    });
    expect(h.logs).toEqual([]);
  });

  test("refuses a file the user cannot read", async () => {
    const h = harness();
    h.write("locked-file.txt", "x");
    h.deny(join(h.project, "locked-file.txt"));
    expect(await failure(h.read("locked-file.txt"))).toEqual({
      code: errorCode.permissionDenied,
      message: "The server cannot read this file.",
    });
    expect(expectNoneOf(h.logs, ["locked-file", h.root])).toEqual([]);
    expect(h.logs).toHaveLength(1);
  });
});

describe("files.read special files", () => {
  test("refuses a folder", async () => {
    const h = harness();
    h.mkdir("folder-here");
    expect(await failure(h.read("folder-here"))).toEqual({
      code: errorCode.notAFile,
      message: "This is a folder, not a file.",
    });
  });

  test.skipIf(!hasMkfifo)(
    "answers not_a_file at once for a named pipe with no writer (skipped without mkfifo)",
    async () => {
      const h = harness();
      const pipe = join(h.project, "pipe");
      makeFifo(pipe);
      try {
        expect(await withTimeout(failure(h.read("pipe")), 3000, "reading a named pipe")).toEqual({
          code: errorCode.notAFile,
          message: "This is not a regular file, so it cannot be shown.",
        });
      } finally {
        releasePipe(pipe);
      }
    },
  );

  test("answers not_a_file for a Unix socket", async () => {
    const h = harness();
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(join(h.project, "sock"), resolve));
    try {
      expect(await withTimeout(failure(h.read("sock")), 3000, "reading a socket")).toEqual({
        code: errorCode.notAFile,
        message: "This is not a regular file, so it cannot be shown.",
      });
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test.skipIf(!hasMkfifo)(
    "answers not_a_file with no wait for a file swapped for a named pipe before the open (skipped without mkfifo)",
    async () => {
      let swap: (() => void) | undefined;
      const h = harness({
        system: (base): FilesSystem => ({
          ...base,
          open: (path) => {
            swap?.();
            return base.open(path);
          },
        }),
      });
      h.write("swapped", "was a file");
      const target = join(h.project, "swapped");
      swap = () => {
        rmSync(target);
        makeFifo(target);
      };
      try {
        expect(
          await withTimeout(failure(h.read("swapped")), 3000, "reading a swapped file"),
        ).toEqual({
          code: errorCode.notAFile,
          message: "This is not a regular file, so it cannot be shown.",
        });
      } finally {
        releasePipe(target);
      }
    },
  );
});

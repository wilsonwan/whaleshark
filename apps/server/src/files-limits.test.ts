import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { encodeMessage, errorCode, methods } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { expectNoneOf, failure, names, useHarness } from "./files-test-support.ts";
import type { FilesSystem, OpenFile } from "./files-system.ts";
import { withTimeout } from "./test-support.ts";

vi.setConfig({ testTimeout: 120_000 });

const harness = useHarness();

const mib = 1024 * 1024;
const listedLimit = 8 * mib;

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const plainControls = [1, 2, 3, 4, 5, 6, 7, 11, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25];

function sixByteControlText(length: number): string {
  return Array.from({ length }, (_, index) =>
    String.fromCharCode(plainControls[index % plainControls.length]!),
  ).join("");
}

function frameOf(id: number, result: unknown): Uint8Array {
  return encodeMessage({ type: "reply", id, result } as Parameters<typeof encodeMessage>[0]);
}

describe("the 8 MiB bound of a listing", () => {
  test("stops before the encoded entries pass 8 MiB, and fills them exactly when it can", async () => {
    const h = harness();
    const part = sixByteControlText(255);
    const deepParts = ["deep", ...Array.from({ length: 14 }, () => part)];
    const deep = join(h.project, ...deepParts);
    mkdirSync(deep, { recursive: true });
    const links = h.mkdir("links");
    const target = deepParts.join("/");
    const linkName = (index: number) =>
      `${String(index).padStart(4, "0")}${sixByteControlText(251)}`;
    const linkEntry = (index: number) =>
      JSON.stringify({ name: linkName(index), kind: "link", link: { to: "folder", target } });
    const linkSize = Buffer.byteLength(linkEntry(0));
    const folderBase = JSON.stringify({ name: "", kind: "folder" }).length;
    let linkCount = Math.floor((listedLimit - 1) / (linkSize + 1));
    let remainder = listedLimit - 1 - linkCount * (linkSize + 1);
    if (remainder < folderBase + 5) {
      linkCount -= 1;
      remainder += linkSize + 1;
    }
    const tuners = Math.ceil(remainder / (folderBase + 1 + 255));
    const characters = remainder - tuners * (folderBase + 1);
    for (let index = 0; index < tuners; index++) {
      const length = Math.floor(characters / tuners) + (index < characters % tuners ? 1 : 0);
      mkdirSync(join(links, `t${String(index).padStart(3, "0")}${"a".repeat(length - 4)}`));
    }
    for (let index = 0; index <= linkCount; index++) {
      symlinkSync(deep, join(links, linkName(index)));
    }

    const listed = await h.list("links");
    const encoded = Buffer.byteLength(JSON.stringify(listed.entries));

    expect(encoded).toBe(listedLimit);
    expect(listed.entries).toHaveLength(tuners + linkCount);
    expect(listed.truncated).toBe(true);
    expect(listed.complete).toBe(true);
    expect(encoded + 1 + linkSize).toBeGreaterThan(listedLimit);
    expect(listed.total).toBe(tuners + linkCount + 1);
    expect(names(listed).at(-1)).toBe(linkName(linkCount - 1));
    expect(frameOf(1, listed).length).toBeLessThan(16 * mib);
  });
});

describe("the 1 MiB bound of a page", () => {
  test("the largest page encodes as one reply frame", async () => {
    const h = harness();
    h.write("controls", Buffer.alloc(mib + mib / 2, 1));
    const page = await h.read("controls");
    expect(page.next).toBe(mib);
    expect(page.content.kind === "text" && page.content.text.length).toBe(mib);
    expect(Buffer.byteLength(JSON.stringify(page))).toBeGreaterThan(5 * mib);
    expect(frameOf(1, page).length).toBeLessThan(16 * mib);
    methods["files.read"].result.parse(page);
  });
});

describe("the time limit of ten seconds", () => {
  test("times a listing out from its arrival, and starts no file system call or Git command after", async () => {
    const calls: string[] = [];
    const gate = deferred();
    const atEnd = deferred();
    const finished = deferred();
    const h = harness({
      clock: "fake",
      system: (base): FilesSystem => ({
        realPath: (path) => {
          calls.push("realPath");
          return base.realPath(path);
        },
        lstat: (path) => {
          calls.push("lstat");
          return base.lstat(path);
        },
        open: (path) => {
          calls.push("open");
          return base.open(path);
        },
        openFolder: async (path) => {
          calls.push("openFolder");
          const folder = await base.openFolder(path);
          return {
            ...folder,
            realPath: () => folder.realPath(),
            entries: async function* () {
              try {
                yield* folder.entries();
                atEnd.resolve();
                await gate.promise;
              } finally {
                finished.resolve();
              }
            },
            close: () => {
              calls.push("close");
              return folder.close();
            },
          };
        },
      }),
    });
    h.write("a.txt", "x");
    h.write("b.txt", "y");
    const outcome = failure(h.rawList());
    await withTimeout(atEnd.promise, 5000, "the listing to hold its last file system call");
    h.fakeClock!.advance(10_000);
    expect(await withTimeout(outcome, 5000, "the listing to time out")).toEqual({
      code: errorCode.timedOut,
      message: "The folder took longer than 10 seconds to list.",
    });
    const before = [...calls];
    gate.resolve();
    await withTimeout(finished.promise, 5000, "the held call to return");
    await vi.waitFor(() => expect(h.files.running).toBe(0), { timeout: 5000 });
    expect(calls).toEqual([...before, "close"]);
    expect(h.gitRuns.count).toBe(0);
    expect(h.logs).toEqual(['files.list on project "p" failed with timed_out after 10000 ms']);
  });

  test("times a read out, closes its handle and reads nothing after", async () => {
    const handleCalls: string[] = [];
    const gate = deferred();
    const entered = deferred();
    const closed = deferred();
    const h = harness({
      clock: "fake",
      system: (base): FilesSystem => ({
        ...base,
        open: async (path) => {
          entered.resolve();
          await gate.promise;
          const file = await base.open(path);
          const wrapped: OpenFile = {
            realPath: () => {
              handleCalls.push("realPath");
              return file.realPath();
            },
            stat: () => {
              handleCalls.push("stat");
              return file.stat();
            },
            read: (...args) => {
              handleCalls.push("read");
              return file.read(...args);
            },
            close: () => {
              handleCalls.push("close");
              closed.resolve();
              return file.close();
            },
          };
          return wrapped;
        },
      }),
    });
    h.write("a.txt", "x");
    const outcome = failure(h.rawRead("a.txt"));
    await withTimeout(entered.promise, 5000, "the read to reach the held open");
    h.fakeClock!.advance(10_000);
    expect(await withTimeout(outcome, 5000, "the read to time out")).toEqual({
      code: errorCode.timedOut,
      message: "The file took longer than 10 seconds to read.",
    });
    gate.resolve();
    await withTimeout(closed.promise, 5000, "the handle to be closed");
    await vi.waitFor(() => expect(h.files.running).toBe(0), { timeout: 5000 });
    expect(handleCalls).toEqual(["close"]);
  });

  test("times out a call that waits, and never starts it", async () => {
    let entered = 0;
    const gate = deferred();
    const eight = deferred();
    const h = harness({
      clock: "fake",
      system: (base): FilesSystem => ({
        ...base,
        realPath: async (path) => {
          entered++;
          if (entered === 8) eight.resolve();
          await gate.promise;
          return base.realPath(path);
        },
      }),
    });
    h.write("a.txt", "x");
    const running = Array.from({ length: 8 }, () => failure(h.rawRead("a.txt")));
    await withTimeout(eight.promise, 5000, "eight calls to run");
    h.fakeClock!.advance(5000);
    const waiting = failure(h.rawRead("a.txt"));
    expect(h.files.waiting).toBe(1);
    h.fakeClock!.advance(5000);
    for (const outcome of running) {
      expect((await withTimeout(outcome, 5000, "a running call to time out")).code).toBe(
        errorCode.timedOut,
      );
    }
    h.fakeClock!.advance(5000);
    expect(await withTimeout(waiting, 5000, "the waiting call to time out")).toEqual({
      code: errorCode.timedOut,
      message: "The file took longer than 10 seconds to read.",
    });
    expect(h.files.waiting).toBe(0);
    expect(entered).toBe(8);
    gate.resolve();
    await withTimeout(h.read("a.txt"), 5000, "a fresh read to finish");
    expect(entered).toBe(8 + 2);
  });

  test("starts no file system call when the limit passes while the working folder is resolved", async () => {
    const gate = deferred();
    let calls = 0;
    const h = harness({
      clock: "fake",
      folderGate: gate.promise,
      system: (base): FilesSystem => ({
        ...base,
        realPath: (path) => {
          calls++;
          return base.realPath(path);
        },
      }),
    });
    h.write("a.txt", "x");
    const outcome = failure(h.rawRead("a.txt"));
    h.fakeClock!.advance(10_000);
    expect((await withTimeout(outcome, 5000, "the read to time out")).code).toBe(
      errorCode.timedOut,
    );
    gate.resolve();
    await vi.waitFor(() => expect(h.files.running).toBe(0), { timeout: 5000 });
    expect(calls).toBe(0);
  });
});

describe("how many calls run and wait", () => {
  test("runs 8 at once, lets 64 wait, and refuses the other 28 at once", async () => {
    let entered = 0;
    const gate = deferred();
    const eight = deferred();
    const h = harness({
      system: (base): FilesSystem => ({
        ...base,
        realPath: async (path) => {
          entered++;
          if (entered === 8) eight.resolve();
          await gate.promise;
          return base.realPath(path);
        },
      }),
    });
    h.write("secret-name.txt", "x");
    const calls = Array.from({ length: 100 }, () => h.rawRead("secret-name.txt"));
    const refused = await withTimeout(
      Promise.allSettled(calls.slice(72)),
      5000,
      "the calls past the waiting bound to be refused",
    );
    await withTimeout(eight.promise, 5000, "eight calls to run");
    expect([h.files.running, h.files.waiting]).toEqual([8, 64]);
    expect(entered).toBe(8);
    expect(refused).toHaveLength(28);
    for (const outcome of refused) {
      expect(outcome.status).toBe("rejected");
      const reason = (outcome as PromiseRejectedResult).reason as { code: string; message: string };
      expect({ code: reason.code, message: reason.message }).toEqual({
        code: errorCode.filesBusy,
        message: "The server is reading too many files at once. Try again in a moment.",
      });
    }
    expect(h.logs).toHaveLength(28);
    for (const line of h.logs) {
      expect(line).toMatch(/^files\.read on project "p" failed with files_busy after \d+ ms$/);
    }
    gate.resolve();
    const finished = await withTimeout(
      Promise.allSettled(calls.slice(0, 72)),
      30_000,
      "the running and waiting calls to finish",
    );
    expect(finished.every((outcome) => outcome.status === "fulfilled")).toBe(true);
    expect(entered).toBe(72 * 2);
    expect(expectNoneOf(h.logs, ["secret-name", h.root])).toEqual([]);
  });
});

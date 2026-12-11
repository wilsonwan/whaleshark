import { spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, rmSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  encodeMessage,
  maxSearchBytes,
  maxSearchFiles,
  maxSearchLines,
  maxSearchLinesPerFile,
} from "@whaleshark/protocol";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { useHarness, type Harness } from "./files-test-support.ts";
import { maxSearchOutputBytes } from "./files-search.ts";

vi.setConfig({ testTimeout: 300_000 });

const harness = useHarness();

const mib = 1024 * 1024;

/** The characters that JSON writes as six bytes: control characters with no short escape. */
const plainControls = [1, 2, 3, 4, 5, 6, 7, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25];

function controls(length: number): string {
  return Array.from({ length }, (_, index) =>
    String.fromCharCode(plainControls[index % plainControls.length]!),
  ).join("");
}

function reply(result: unknown): Uint8Array {
  return encodeMessage({ type: "reply", id: 1, result } as Parameters<typeof encodeMessage>[0]);
}

/**
 * Runs a shell script in the folder, which it reads on standard input so that it may be longer than
 * one argument can be.
 */
function shell(folder: string, script: string): void {
  const run = spawnSync("sh", ["-e"], { cwd: folder, input: script, encoding: "utf8" });
  if (run.status !== 0) throw new Error(`The script failed: ${run.stderr}`);
}

const partLength = 255;
const folderDepth = 15;
/** The longest path made of 15 parts of 255 characters, which Git can open. */
const longestPathLength = folderDepth * (partLength + 1) + partLength;

/**
 * Makes 15 nested folders with names of 255 control characters, so that a file's path is 4,095
 * characters, and then runs `inside` in the deepest. A path that long cannot be given to one file
 * system call, so the script walks down.
 */
function deep(h: Harness, inside: string): void {
  shell(
    h.project,
    `part='${controls(partLength)}'
for level in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do mkdir "$part"; cd "$part"; done
${inside}
`,
  );
}

function writeLines(h: Harness, path: string, count: number, text = "needle"): void {
  h.write(path, `${text}\n`.repeat(count));
}

describe("the limit of 2,000 lines", () => {
  test("keeps 2,000 of 4,500 matching lines, and says the search is not complete", async () => {
    const h = harness();
    for (let file = 0; file < 45; file++) {
      writeLines(h, `f${String(file).padStart(2, "0")}.txt`, 100);
    }
    const found = await h.search("needle");
    expect(maxSearchLines).toBe(2000);
    expect(found.files.flatMap((file) => file.lines)).toHaveLength(2000);
    expect(found.files).toHaveLength(20);
    expect(found.complete).toBe(false);
  });

  test("2,000 lines in all, and no more, is a complete result", async () => {
    const h = harness();
    for (let file = 0; file < 20; file++) {
      writeLines(h, `f${String(file).padStart(2, "0")}.txt`, 100);
    }
    const found = await h.search("needle");
    expect(found.files.flatMap((file) => file.lines)).toHaveLength(2000);
    expect(found.complete).toBe(true);
  });
});

describe("the limit of 100 lines in a file", () => {
  test("a file of 5,000 matching lines gives 100 and counts the other 4,900 in more", async () => {
    const h = harness();
    writeLines(h, "many.txt", 5000);
    const found = await h.search("needle");
    expect(maxSearchLinesPerFile).toBe(100);
    expect(found.files).toHaveLength(1);
    expect(found.files[0]!.lines.map((line) => line.line)).toEqual(
      Array.from({ length: 100 }, (_, index) => index + 1),
    );
    expect(found.files[0]!.more).toBe(4900);
    expect(found.complete).toBe(true);
  });

  test("a file of exactly 100 lines has none in more", async () => {
    const h = harness();
    writeLines(h, "hundred.txt", 100);
    const found = await h.search("needle");
    expect([found.files[0]!.lines.length, found.files[0]!.more]).toEqual([100, 0]);
  });
});

describe("the limit of 500 files", () => {
  test("3,000 files with one match each give 500, and the search is not complete", async () => {
    const h = harness();
    for (let file = 0; file < 3000; file++) {
      h.write(`d${String(file % 10)}/f${String(file).padStart(4, "0")}.txt`, "needle\n");
    }
    const found = await h.search("needle");
    expect(maxSearchFiles).toBe(500);
    expect(found.files).toHaveLength(500);
    expect(found.complete).toBe(false);
    const names = found.files.map((file) => file.path);
    expect(names).toEqual(names.toSorted());
  });

  test("500 files, and no more, is a complete result", async () => {
    const h = harness();
    for (let file = 0; file < 500; file++)
      h.write(`f${String(file).padStart(3, "0")}.txt`, "needle\n");
    const found = await h.search("needle");
    expect(found.files).toHaveLength(500);
    expect(found.complete).toBe(true);
  });
});

describe("the limit of 8 MiB of encoded files", () => {
  test("the largest result, of paths of 4,095 control characters and lines of 400, fits one frame under 9 MiB", async () => {
    const h = harness();
    deep(
      h,
      `tail='${controls(partLength - 4)}'
text='${controls(394)}'
i=0
while [ $i -lt ${maxSearchFiles} ]; do
  printf 'needle%s\\n' "$text" > "$(printf '%04d' $i)$tail"
  i=$((i + 1))
done`,
    );
    const found = await h.search("needle");
    const [file] = found.files;
    expect(Array.from(file!.path)).toHaveLength(longestPathLength);
    expect(Array.from(file!.lines[0]!.text)).toHaveLength(400);
    const encoded = Buffer.byteLength(JSON.stringify(found.files));
    const oneMore = Buffer.byteLength(JSON.stringify(found.files.at(-1)!)) + 1;
    expect(found.complete).toBe(false);
    expect(found.files.length).toBeLessThan(maxSearchFiles);
    expect(encoded).toBeLessThanOrEqual(maxSearchBytes);
    expect(encoded + oneMore).toBeGreaterThan(maxSearchBytes);
    const frame = reply(found);
    expect(frame.length).toBeLessThan(9 * mib);
    expect(frame.length).toBeGreaterThan(8 * mib - 64 * 1024);
  });
});

describe("the limit of 16 MiB of Git's output", () => {
  test("a small file with a long path and many short lines is read up to 16 MiB, no further", async () => {
    const h = harness();
    deep(
      h,
      `name='${controls(partLength)}'
i=0
while [ $i -lt 20000 ]; do echo needle; i=$((i + 1)); done > "$name"`,
    );
    const found = await h.search("needle");
    expect(maxSearchOutputBytes).toBe(16 * mib);
    const recordSize = (line: number) =>
      longestPathLength + String(line).length + 5 + "needle".length;
    let read = 0;
    let records = 0;
    while (read + recordSize(records + 1) <= maxSearchOutputBytes) {
      read += recordSize(records + 1);
      records++;
    }
    expect(records).toBeGreaterThan(3000);
    expect(found.files).toHaveLength(1);
    expect(found.files[0]!.lines).toHaveLength(100);
    expect(Math.abs(found.files[0]!.more + 100 - records)).toBeLessThanOrEqual(1);
    expect(found.complete).toBe(false);
  });
});

describe("a file of 200 MiB", () => {
  let large: string | undefined;

  afterEach(() => {
    if (large !== undefined) rmSync(large, { recursive: true, force: true });
    large = undefined;
  });

  test("every line a match: Git is ended by the 16 MiB limit, within the time limit, and the result is not complete", async () => {
    const h = harness();
    large = mkdtempSync(join(process.env.WHALESHARK_LARGE_TMPDIR ?? tmpdir(), "ws-search-large-"));
    const chunk = Buffer.from("a line that holds the needle, again and again\n".repeat(1500));
    const file = openSync(join(large, "huge.txt"), "w");
    try {
      for (let written = 0; written < 200 * mib; written += chunk.length) writeSync(file, chunk);
    } finally {
      closeSync(file);
    }
    h.folders.set("p", large);
    const started = Date.now();
    const found = await h.search("needle");
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(found.complete).toBe(false);
    expect(found.files).toHaveLength(1);
    expect(found.files[0]!.lines).toHaveLength(100);
    expect(found.files[0]!.more).toBeGreaterThan(100_000);
    expect(h.logs).toEqual([]);
  });
});

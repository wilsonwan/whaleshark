import { mkdtemp, open, rm, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeMessage, methods, type ForgeLogLine } from "@whaleshark/protocol";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { blockSize, logCapacity, LogWriter } from "./forge-log-file.ts";
import { TestClock } from "./test-sessions.ts";
import { logRange, logSearch } from "./forge-log-lines.ts";

vi.setConfig({ testTimeout: 30000 });
let dir: string;
let file: FileHandle;
beforeEach(async () => {
  dir = await mkdtemp(join(process.env.TEMP ?? tmpdir(), "job-log-"));
  file = await open(join(dir, "tail"), "wx+", 0o600);
});
afterEach(async () => {
  await file.close();
  await rm(dir, { recursive: true });
});
const check = () => {};
async function write(value: string | Buffer, capacity = logCapacity) {
  const writer = new LogWriter(file, check, check, capacity);
  await writer.write(Buffer.from(value));
  return writer.finish();
}

test.each([
  ["", 0, []],
  ["\n", 0, [""]],
  ["one\n\n", 0, ["one", ""]],
  ["a\nb\nc", 0, ["a", "b", "c"]],
  ["abcde", 0, ["abcde"]],
  ["abcdef", 1, []],
  ["abcde\n", 1, []],
  ["\nabcde", 1, ["abcde"]],
  ["🌊\nabc", 1, ["abc"]],
  ["1\n2\n3\n4\n\n5\n", 3, ["4", "", "5"]],
  ["a\nb🌊\nx\n", 2, ["x"]],
] as const)("a five byte window keeps complete lines of %j", async (value, dropped, expected) => {
  const index = await write(value, 5);
  const page = await logRange(file, index, -200, 200, check);
  expect(page).toMatchObject({
    total: expected.length,
    dropped,
    complete: dropped === 0,
    more: false,
  });
  expect(page.lines.map((line) => line.text)).toEqual(expected);
  expect(page.lines.map((line) => line.line)).toEqual(expected.map((_, i) => i + 1));
});

test("64 MiB and one further byte retain all but one empty line, with bounded offsets", async () => {
  expect(logCapacity).toBe(64 * 1024 * 1024);
  const writer = new LogWriter(file, check, check);
  const chunk = Buffer.alloc(65536, 10);
  for (let i = 0; i < 1024; i++) await writer.write(chunk);
  await writer.write(Buffer.from("x"));
  const index = await writer.finish();
  expect((await file.stat()).size).toBe(logCapacity);
  expect(index.total).toBe(logCapacity);
  expect(index.dropped).toBe(1);
  expect(index.offsets).toHaveLength(Math.ceil(logCapacity / 1000));
  expect(index.offsets.length).toBeLessThan(100000);
  expect((await logRange(file, index, -1, 1, check)).lines[0]).toMatchObject({
    line: logCapacity,
    text: "x",
  });
});

test("a 300 MiB stream scaled to KiB drops a single enormous line even at EOF", async () => {
  const writer = new LogWriter(file, check, check, 64 * 1024);
  for (let i = 0; i < 300; i++) await writer.write(Buffer.alloc(1024, 65));
  expect(await writer.finish()).toMatchObject({ dropped: 1, total: 0, offsets: [] });
  await writer.write(Buffer.from("\nmatch\nx\nMATCH\n"));
  const index = await writer.finish();
  expect(index).toMatchObject({ dropped: 1, total: 3 });
  expect(await logSearch(file, index, "Match", check, new TestClock())).toEqual({
    matches: [1, 3],
    more: false,
  });
});

test("five million lines have 5,000 offsets and a middle range reads from the nearest one", async () => {
  const writer = new LogWriter(file, check, check);
  const chunk = Buffer.from("x\n".repeat(25000));
  for (let i = 0; i < 200; i++) await writer.write(chunk);
  const index = await writer.finish();
  expect(index.offsets).toHaveLength(5000);
  const read = vi.spyOn(file, "read");
  const page = await logRange(file, index, 2500999, 3, check);
  expect(read).toHaveBeenNthCalledWith(1, expect.any(Buffer), 0, blockSize, 5000000);
  expect(page.lines.map((row) => row.line)).toEqual([2500999, 2501000, 2501001]);
  expect(page.more).toBe(true);
  expect((await logRange(file, index, -7, 2, check)).lines.map((row) => row.line)).toEqual([
    4999994, 4999995,
  ]);
  expect(await logRange(file, index, 5000001, 2, check)).toMatchObject({ lines: [], more: false });
});

test.each(["🌊", "\x1b[31mx\x1b[0m", "\x1b]8;;link\x1b\\x", "ghp_example", "github_pat_demo"])(
  "decoding and cleaning across a block split (%#)",
  async (value) => {
    const expected = value.startsWith("g") ? "***" : value.startsWith("\x1b") ? "x" : value;
    for (let split = 1; split < Buffer.byteLength(value); split++) {
      const prefix = "\0".repeat(blockSize - split);
      const index = await write(prefix + value + " tail\n");
      expect((await logRange(file, index, 1, 1, check)).lines[0]?.text).toBe(expected + " tail");
    }
  },
);

test("timestamps, invalid bytes, long tokens and cuts produce the same display and search text", async () => {
  const wave = "🌊".repeat(2000);
  const index = await write(
    Buffer.concat([
      Buffer.from(
        "\uFEFF2025-05-18T11:10:00.1234567Z \x1b[32mError\tHERE\r\x1b[m\n" +
          "1969-01-01T00:00:00Z ghp_" +
          "a".repeat(200000) +
          "!\n" +
          wave +
          "\n" +
          wave +
          "hidden\n" +
          "a".repeat(100000) +
          "\n",
      ),
      Buffer.from([0xff, 65, 0xf0]),
    ]),
  );
  const page = await logRange(file, index, 1, 10, check);
  expect(page.lines).toEqual([
    { line: 1, time: Date.parse("2025-05-18T11:10:00.123Z"), text: "Error\tHERE", cut: false },
    { line: 2, time: null, text: "***!", cut: false },
    { line: 3, time: null, text: wave, cut: false },
    { line: 4, time: null, text: wave, cut: true },
    { line: 5, time: null, text: "a".repeat(2000), cut: true },
    { line: 6, time: null, text: "�A�", cut: false },
  ]);
  for (const query of ["2025", "hidden", "ghp_", "31m", ".*"])
    expect(await logSearch(file, index, query, check, new TestClock())).toEqual({
      matches: [],
      more: false,
    });
  expect(await logSearch(file, index, "***", check, new TestClock())).toEqual({
    matches: [2],
    more: false,
  });
});

test.each([200, 201])("a line counts once and only match 201 sets more (%i)", async (n) => {
  const index = await write("ABC abc\n".repeat(n));
  const result = await logSearch(file, index, "aBc", check, new TestClock());
  expect(result).toEqual({
    matches: Array.from({ length: 200 }, (_, i) => i + 1),
    more: n === 201,
  });
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(8192);
});

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
test.each([false, true])(
  "a page fits exactly one MiB including escaped text and metadata (suffix %s)",
  async (suffix) => {
    const limit = 1024 * 1024;
    const rows: ForgeLogLine[] = Array.from({ length: 132 }, (_, i) => ({
      line: i + 1,
      text: "",
      time: null,
      cut: false,
    }));
    const expected = {
      lines: suffix ? rows.slice(1) : rows.slice(0, -1),
      total: 132,
      dropped: 0,
      complete: true,
      more: !suffix,
    };
    let left = limit - bytes(expected);
    for (const row of expected.lines) {
      const n = Math.min(1997, Math.floor((left - 6) / 4));
      row.text = '"\\\t' + "🌊".repeat(n);
      left -= 4 * n + 6;
    }
    expected.lines.at(-1)!.text += "x".repeat(left);
    expect(bytes(expected)).toBe(limit);
    const start = suffix ? -132 : 1;
    for (const extra of ["", "x"]) {
      expected.lines.at(-1)!.text += extra;
      const index = await write(rows.map((row) => row.text + "\n").join(""));
      const result = methods["forge.log"].result.parse(
        await logRange(file, index, start, 132, check),
      );
      expect(bytes(result)).toBeLessThanOrEqual(limit);
      if (!extra) expect(result).toEqual(expected);
      else
        expect(result.lines).toEqual(
          suffix ? expected.lines.slice(1) : expected.lines.slice(0, -1),
        );
      expect(
        encodeMessage({ type: "reply", id: Number.MAX_SAFE_INTEGER, result }).length,
      ).toBeLessThan(16 * 1024 * 1024);
    }
  },
);

test.each([9999, 10000])(
  "the search deadline starts with the scan and never returns partial matches at %i ms",
  async (elapsed) => {
    const clock = new TestClock();
    const index = await write("match\n" + "x".repeat(blockSize * 2));
    clock.advance(90000);
    let checks = 0;
    const search = logSearch(
      file,
      index,
      "match",
      () => {
        if (++checks === 3) clock.jump(elapsed);
      },
      clock,
    );
    if (elapsed === 9999) expect(await search).toEqual({ matches: [1], more: false });
    else await expect(search).rejects.toMatchObject({ code: "timed_out" });
  },
);

test("a short file or a zero-length write cannot turn into a complete result", async () => {
  const index = await write("a\nb\n");
  await file.truncate(2);
  await expect(logRange(file, index, 1, 2, check)).rejects.toMatchObject({ code: "forge_failed" });
  vi.spyOn(file, "write").mockResolvedValue({ bytesWritten: 0, buffer: "" });
  await expect(write("x")).rejects.toMatchObject({ code: "forge_failed" });
});

test("literal search for Σ matches the final character of ΟΣ", async () => {
  const index = await write("ΟΣ\nx\n");
  expect(await logSearch(file, index, "Σ", check, new TestClock())).toEqual({
    matches: [1],
    more: false,
  });
});

test("the 2,001st ASCII character is cut and cannot match a search", async () => {
  const text = "a".repeat(2000);
  const index = await write(text + "\n" + text + "z");
  expect((await logRange(file, index, 1, 2, check)).lines).toMatchObject([
    { text, cut: false },
    { text, cut: true },
  ]);
  expect(await logSearch(file, index, "z", check, new TestClock())).toEqual({
    matches: [],
    more: false,
  });
});

import { maxSearchBytes, maxSearchFiles, maxSearchLines } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { parseSearchOutput, type SearchOutputOptions } from "./files-search.ts";

const options = (fields: Partial<SearchOutputOptions> = {}): SearchOutputOptions => ({
  prefix: Buffer.alloc(0),
  base: Buffer.alloc(0),
  query: "needle",
  regex: false,
  caseSensitive: true,
  ...fields,
});

function record(
  path: string | Buffer,
  line: number,
  column: number,
  text: string | Buffer = "needle",
): Buffer {
  return Buffer.concat([
    Buffer.from(path),
    Buffer.of(0),
    Buffer.from(`${line}\0${column}\0`),
    Buffer.from(text),
    Buffer.of(0x0a),
  ]);
}

const parse = (records: Buffer[], fields: Partial<SearchOutputOptions> = {}) =>
  parseSearchOutput(Buffer.concat(records), options(fields));

describe("the records of Git's output", () => {
  test("a path loses the folder's prefix and gains the folder's own path", () => {
    const found = parse([record("pkg/src/a.ts", 3, 3, "x needle")], {
      prefix: Buffer.from("pkg/"),
      base: Buffer.from("pkg"),
    });
    expect(found.files).toEqual([
      {
        path: "pkg/src/a.ts",
        lines: [{ line: 3, text: "x needle", cut: "none", column: 2, length: 6 }],
        more: 0,
      },
    ]);
    const below = parse([record("pkg/sub/src/a.ts", 1, 1)], {
      prefix: Buffer.from("pkg/sub/"),
      base: Buffer.from("sub"),
    });
    expect(below.files[0]!.path).toBe("sub/src/a.ts");
  });

  test("a path outside the prefix is left out, uncounted", () => {
    const found = parse(
      [record("other/a.ts", 1, 1), record("pkg/b.ts", 1, 1), record("pkg", 1, 1)],
      {
        prefix: Buffer.from("pkg/"),
      },
    );
    expect(found.files.map((file) => file.path)).toEqual(["b.ts"]);
    expect(found.skipped).toBe(0);
  });

  test("a part named .git in any case, and a path over 4,096 characters, are left out, uncounted", () => {
    const longest = `${"a".repeat(2047)}/${"b".repeat(2048)}`;
    expect(Array.from(longest)).toHaveLength(4096);
    const found = parse([
      record(".GIT/f", 1, 1),
      record("a/.Git/f", 1, 1),
      record("a/.git", 1, 1),
      record(`${longest}x`, 1, 1),
      record("é".repeat(4096), 1, 1),
      record(longest, 1, 1),
    ]);
    expect(found.files.map((file) => Array.from(file.path).length)).toEqual([4096, 4096]);
    expect(found.skipped).toBe(0);
    expect(found.complete).toBe(true);
  });

  test("a path that is not valid UTF-8 skips each of its lines, and the next file is read", () => {
    const bad = Buffer.from("bad-\xff.txt", "latin1");
    const found = parse([record(bad, 1, 1), record(bad, 2, 1), record("ok.txt", 1, 1)]);
    expect(found.skipped).toBe(2);
    expect(found.files.map((file) => file.path)).toEqual(["ok.txt"]);
    const folder = parse([record(Buffer.from("odd-\xff/in.txt", "latin1"), 1, 1)], {
      base: Buffer.from("odd-\xff", "latin1"),
      prefix: Buffer.from("odd-\xff/", "latin1"),
    });
    expect(folder).toEqual({ files: [], skipped: 1, complete: true });
  });

  test("a line that is not valid UTF-8 is skipped, and the lines around it are kept", () => {
    const found = parse([
      record("a.txt", 1, 1),
      record("a.txt", 2, 1, Buffer.from("needle \xff", "latin1")),
      record("a.txt", 3, 1, Buffer.from([0xc3])),
      record("a.txt", 4, 1),
    ]);
    expect(found.skipped).toBe(2);
    expect(found.files[0]!.lines.map((line) => line.line)).toEqual([1, 4]);
  });

  test("a line of a full file is counted in more without being read", () => {
    const full = Array.from({ length: 100 }, (_, index) => record("a.txt", index + 1, 1));
    const found = parse([
      ...full,
      record("a.txt", 101, 1),
      record("a.txt", 102, 1, Buffer.from("\xff", "latin1")),
      record("b.txt", 1, 1),
    ]);
    expect(found.files.map((file) => [file.path, file.lines.length, file.more])).toEqual([
      ["a.txt", 100, 2],
      ["b.txt", 1, 0],
    ]);
    expect(found.skipped).toBe(0);
    expect(found.complete).toBe(true);
  });

  test("a path may hold a line end, and a text may hold a NUL and a carriage return", () => {
    const found = parse([record("a\nb.txt", 7, 3, "x\u0000needle\r")]);
    expect(found.files).toEqual([
      {
        path: "a\nb.txt",
        lines: [{ line: 7, text: "x\u0000needle\r", cut: "none", column: 2, length: 6 }],
        more: 0,
      },
    ]);
  });

  test("an incomplete last record is dropped at every point it can be cut", () => {
    const whole = Buffer.concat([record("a.txt", 1, 1), record("b.txt", 22, 3, "ab needle")]);
    const first = record("a.txt", 1, 1).length;
    for (let end = first; end < whole.length; end++) {
      const found = parseSearchOutput(whole.subarray(0, end), options());
      expect(found.files.map((file) => file.path)).toEqual(["a.txt"]);
      expect(found.complete).toBe(true);
    }
    expect(parseSearchOutput(whole, options()).files).toHaveLength(2);
    expect(parseSearchOutput(Buffer.alloc(0), options())).toEqual({
      files: [],
      skipped: 0,
      complete: true,
    });
  });

  test("a record with a line number that is not a positive integer is left out", () => {
    const found = parse([record("a.txt", 0, 1), record("a.txt", 2, 1)]);
    expect(found.files[0]!.lines.map((line) => line.line)).toEqual([2]);
  });
});

describe("the column", () => {
  const columnOf = (text: string, column: number) =>
    parse([record("a.txt", 1, column, text)]).files[0]!.lines[0]!;

  test("counts bytes from 1 in Git and UTF-16 units from 0 in the line", () => {
    expect(columnOf("needle", 1)).toMatchObject({ column: 0 });
    expect(columnOf("é needle", 4)).toMatchObject({ column: 2 });
    expect(columnOf("日本 needle", 8)).toMatchObject({ column: 3 });
    expect(columnOf("😀 needle", 6)).toMatchObject({ column: 3 });
    expect(columnOf("a😀😀needle", 10)).toMatchObject({ column: 5 });
  });

  test("is clamped into the line", () => {
    expect(columnOf("abc", 0)).toMatchObject({ column: 0, length: 3 });
    expect(columnOf("abc", -5)).toMatchObject({ column: 0 });
    expect(columnOf("abc", 4)).toMatchObject({ column: 3, length: 0 });
    expect(columnOf("abc", 99)).toMatchObject({ column: 3, length: 0 });
    expect(columnOf("", 1)).toMatchObject({ column: 0, length: 0 });
    expect(columnOf("", 5)).toMatchObject({ column: 0, length: 0 });
    expect(columnOf("日本", 2)).toMatchObject({ column: 1 });
  });
});

describe("the length", () => {
  const lengthOf = (
    text: string,
    column: number,
    fields: Partial<SearchOutputOptions>,
  ): number | null => parse([record("a.txt", 1, column, text)], fields).files[0]!.lines[0]!.length;

  test("is null for a regular expression, whatever else is set", () => {
    expect(lengthOf("a needle", 3, { regex: true })).toBeNull();
    expect(lengthOf("a needle", 3, { regex: true, caseSensitive: false })).toBeNull();
  });

  test("is the query's own for a case-sensitive search, clipped at the end of the text", () => {
    expect(lengthOf("a needle", 3, {})).toBe(6);
    expect(lengthOf("a nee", 3, {})).toBe(3);
    expect(lengthOf("a 😀", 3, { query: "😀" })).toBe(2);
  });

  test("is the length of the text that folds to the query when case is ignored", () => {
    const ignoring = { caseSensitive: false };
    expect(lengthOf("a NEEDLE", 3, ignoring)).toBe(6);
    expect(lengthOf("a Needle", 3, ignoring)).toBe(6);
    expect(lengthOf("a ß", 3, { ...ignoring, query: "ss" })).toBe(1);
    expect(lengthOf("a ss", 3, { ...ignoring, query: "ß" })).toBe(2);
    expect(lengthOf("a 😀", 3, { ...ignoring, query: "😀" })).toBe(2);
  });

  test("is the query's own when the text from the column does not fold to the query", () => {
    const ignoring = { caseSensitive: false };
    expect(lengthOf("a İstanbul", 3, { ...ignoring, query: "istanbul" })).toBe(8);
    expect(lengthOf("a xeedle", 3, ignoring)).toBe(6);
    expect(lengthOf("a nee", 3, ignoring)).toBe(3);
  });

  test("keeps the match inside a cut text", () => {
    const line = `${"a".repeat(50)}${"b".repeat(395)}`;
    const found = parse([record("a.txt", 1, 399, `${line.slice(0, 398)}needle`)], {
      query: "needle",
      caseSensitive: false,
    }).files[0]!.lines[0]!;
    expect(found.column + found.length!).toBeLessThanOrEqual(found.text.length);
  });
});

describe("the limits of a result", () => {
  const lines = (count: number, path = "a.txt", from = 1) =>
    Array.from({ length: count }, (_, index) => record(path, from + index, 1));
  const files = (count: number, perFile: number) =>
    Array.from({ length: count }, (_, index) =>
      lines(perFile, `f${String(index).padStart(4, "0")}.txt`),
    ).flat();
  const total = (found: ReturnType<typeof parse>) =>
    found.files.reduce((sum, file) => sum + file.lines.length, 0);

  test("stops at the 2,001st line, and keeps 2,000", () => {
    expect(maxSearchLines).toBe(2000);
    const exact = parse(files(20, 100));
    expect(total(exact)).toBe(2000);
    expect(exact.complete).toBe(true);
    const over = parse(files(21, 100));
    expect(total(over)).toBe(2000);
    expect(over.complete).toBe(false);
    expect(over.files).toHaveLength(20);
    const spread = parse(files(500, 4));
    expect(total(spread)).toBe(2000);
    expect(spread.files).toHaveLength(500);
    expect(spread.complete).toBe(true);
  });

  test("lines past a file's 100th are counted while the output is read, and never stop it", () => {
    const found = parse([...files(19, 100), ...lines(5000, "z.txt")]);
    const last = found.files.at(-1)!;
    expect(last.lines).toHaveLength(100);
    expect(last.more).toBe(4900);
    expect(found.complete).toBe(true);
    expect(total(found)).toBe(2000);
  });

  test("stops at the 501st file, and keeps 500", () => {
    expect(maxSearchFiles).toBe(500);
    const exact = parse(files(500, 1));
    expect(exact.files).toHaveLength(500);
    expect(exact.complete).toBe(true);
    const over = parse(files(501, 1));
    expect(over.files).toHaveLength(500);
    expect(over.complete).toBe(false);
    expect(over.files.at(-1)!.path).toBe("f0499.txt");
  });

  test("a skipped line does not make a file, and a file of skipped lines does not count", () => {
    const bad = Buffer.from("\xff", "latin1");
    const found = parse([
      ...Array.from({ length: 600 }, (_, index) => record(`f${index}.txt`, 1, 1, bad)),
      record("kept.txt", 1, 1),
    ]);
    expect(found.files.map((file) => file.path)).toEqual(["kept.txt"]);
    expect(found.skipped).toBe(600);
    expect(found.complete).toBe(true);
  });

  const wholeFile = (path: string, lineCount: number) =>
    JSON.stringify({
      path,
      lines: Array.from({ length: lineCount }, (_, index) => ({
        line: index + 1,
        text: "needle",
        cut: "none",
        column: 0,
        length: 6,
      })),
      more: Number.MAX_SAFE_INTEGER,
    });
  const fillerPath = (control: number, index: number) =>
    `${"\u0001".repeat(control)}${String(index).padStart(3, "0")}`;

  /**
   * Files of control characters, then one more file of `finalLines` lines whose path is as long as
   * the 8 MiB limit allows, `longest` characters, when each file's `more` is at its largest.
   */
  function atTheLimit(finalLines: number): { fillers: Buffer[]; longest: number } {
    const base = Buffer.byteLength(wholeFile("", finalLines));
    for (let control = 3900; control > 0; control--) {
      const size = Buffer.byteLength(wholeFile(fillerPath(control, 0), 1));
      for (let count = 300; count < 400; count++) {
        const used = 2 + count * size + (count - 1);
        const longest = maxSearchBytes - used - 1 - base;
        if (longest >= 100 && longest <= 3500) {
          const fillers = Array.from({ length: count }, (_, index) =>
            record(fillerPath(control, index), 1, 1),
          );
          return { fillers, longest };
        }
      }
    }
    throw new Error("No files fill 8 MiB to within a path of 3,500 characters");
  }

  test.each([
    ["a file of one line", 1],
    ["a file of three lines", 3],
  ])(
    "fills 8 MiB exactly when its last file is %s, and stops before the last line at one byte more",
    (_, finalLines) => {
      const { fillers, longest } = atTheLimit(finalLines);
      const final = (path: string) =>
        Array.from({ length: finalLines }, (_, index) => record(path, index + 1, 1));
      const fits = parse([...fillers, ...final("a".repeat(longest))]);
      expect(fits.complete).toBe(true);
      expect(fits.files).toHaveLength(fillers.length + 1);
      for (const file of fits.files) file.more = Number.MAX_SAFE_INTEGER;
      expect(Buffer.byteLength(JSON.stringify(fits.files))).toBe(maxSearchBytes);
      const over = parse([...fillers, ...final("a".repeat(longest + 1))]);
      expect(over.complete).toBe(false);
      expect(total(over)).toBe(fillers.length + finalLines - 1);
    },
  );
});

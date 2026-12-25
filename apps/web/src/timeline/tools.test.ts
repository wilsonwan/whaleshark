import { describe, expect, test, vi } from "vite-plus/test";
import type { Tool } from "./model";
import {
  changeVerb,
  cleanOutput,
  formatDuration,
  lastLines,
  resultCount,
  toolDetails,
  toolSubject,
  toolVerb,
} from "./tools";

const esc = "\u001b";

describe("durations", () => {
  test('read "0.4s" under 10 seconds, "12s" under a minute "2m 05s" under an hour and "1h 02m" from there', () => {
    expect(formatDuration(400)).toBe("0.4s");
    expect(formatDuration(0)).toBe("0.0s");
    expect(formatDuration(9_999)).toBe("9.9s");
    expect(formatDuration(10_000)).toBe("10s");
    expect(formatDuration(12_700)).toBe("12s");
    expect(formatDuration(59_999)).toBe("59s");
    expect(formatDuration(60_000)).toBe("1m 00s");
    expect(formatDuration(125_000)).toBe("2m 05s");
    expect(formatDuration(3_599_999)).toBe("59m 59s");
    expect(formatDuration(3_725_000)).toBe("1h 02m");
  });
});

describe("result counts", () => {
  test('read "12 results", "1 result" or "No results"', () => {
    expect(resultCount(12)).toBe("12 results");
    expect(resultCount(1)).toBe("1 result");
    expect(resultCount(0)).toBe("No results");
    expect(resultCount(1240)).toBe("1,240 results");
  });
});

describe("verbs and subjects", () => {
  test("each kind has a verb while running and another after; other tools show their name", () => {
    const command: Tool = { kind: "command", command: "ls", output: null, exitCode: null };
    expect(toolVerb(command, "running")).toBe("Running");
    for (const status of ["done", "failed"] as const) {
      expect(toolVerb(command, status)).toBe("Ran");
    }
    expect(toolVerb(command, "cancelled")).toBe("Cancelled");
    expect(toolVerb(command, "declined")).toBe("Declined");
    expect(toolVerb(command, "waiting")).toBe("Wants to run");
    const edit: Tool = { kind: "edit", changes: [] };
    expect(toolVerb(edit, "declined")).toBe("Declined");
    const other: Tool = {
      kind: "other",
      name: "update_plan",
      summary: null,
      input: null,
      output: null,
    };
    expect(toolVerb(other, "running")).toBe("update_plan");
    expect(toolVerb(other, "done")).toBe("update_plan");
    expect(toolVerb(other, "waiting")).toBe("Wants to use update_plan");
    expect(changeVerb("renamed", "running")).toBe("Renaming");
    expect(changeVerb("deleted", "failed")).toBe("Deleted");
  });

  test("a subject on many lines shows its first", () => {
    const parts = toolSubject({
      kind: "command",
      command: "echo one \\\n  two",
      output: null,
      exitCode: null,
    });
    expect(parts).toEqual([{ text: "echo one \\", code: true }]);
  });
});

describe("output", () => {
  test("terminal colour and cursor codes are removed", () => {
    expect(cleanOutput(`${esc}[32m✓${esc}[39m passed ${esc}[1;31mred${esc}[0m`)).toBe(
      "✓ passed red",
    );
    expect(cleanOutput(`${esc}[?25lhidden cursor${esc}[?25h${esc}[2K${esc}[1G done`)).toBe(
      "hidden cursor done",
    );
    expect(
      cleanOutput(`${esc}]0;title${esc}\\text${esc}]8;;https://x${esc}\\link${esc}]8;;\u0007`),
    ).toBe("textlink");
    expect(cleanOutput(`\u009b31mred${esc}(B plain${esc}7`)).toBe("red plain");
  });

  test("a carriage return or a backspace from a progress bar leaves plain lines", () => {
    expect(cleanOutput("start\r\n[#.] 10%\r[##] 100%\nnext |\b/\b-\b\\\nend\r")).toBe(
      "start\n[##] 100%\nnext \\\nend",
    );
  });

  test("8-bit strings are skipped whole, up to their terminator", () => {
    expect(cleanOutput("a\u0090q$q\u009cb")).toBe("ab");
    expect(cleanOutput("a\u009d0;title\u0007b\u009d8;;x\u001b\\c")).toBe("abc");
    expect(cleanOutput("a\u0098sos\u009cb\u009eprivate\u009cc\u009fapp\u009cd")).toBe("abcd");
    expect(cleanOutput("a\u009dunterminated")).toBe("a");
  });

  test("a backspace removes one character as drawn, even after an emoji", () => {
    expect(cleanOutput("ok 👍🏽\b!")).toBe("ok !");
    expect(cleanOutput("café\b\be")).toBe("cae");
    expect(cleanOutput("\b\bstart")).toBe("start");
  });

  test.each([
    ["a long line, then backspaces", "A".repeat(500) + "B\b".repeat(250), "A".repeat(500)],
    ["a backspace after every two characters", "AB\b".repeat(350), "A".repeat(350)],
    ["a line erased one character at a time", "A".repeat(500) + "\b".repeat(500), ""],
    ["a non-ASCII line erased", "é".repeat(500) + "\b".repeat(500), ""],
    ["a progress bar redrawn on one line", "\r[####] 40%".repeat(100), "[####] 40%"],
  ])("cleaning %s does linear work", (_name, input, expected) => {
    let work = 0;
    const joins = vi.spyOn(Array.prototype, "join");
    const slices = vi.spyOn(String.prototype, "slice");
    const segments = vi.spyOn(Intl.Segmenter.prototype, "segment");
    const arrays = [
      vi.spyOn(Array.prototype, "slice"),
      vi.spyOn(Array.prototype, "concat"),
      vi.spyOn(Array.prototype, "filter"),
      vi.spyOn(Array.prototype, "map"),
    ];
    const push = Array.prototype.push;
    const iterate = Array.prototype[Symbol.iterator];
    let result;
    try {
      Array.prototype[Symbol.iterator] = function () {
        if (typeof this[0] === "string") work += this.length;
        return iterate.call(this);
      };
      Array.prototype.push = function (...items) {
        if (typeof items[0] === "string") work += items.length;
        return push.apply(this, items);
      };
      result = cleanOutput(input);
      Array.prototype.push = push;
      Array.prototype[Symbol.iterator] = iterate;
      for (const array of arrays) {
        for (const call of array.mock.results) {
          if (call.type === "return") work += call.value.length;
        }
      }
      for (const call of [...joins.mock.results, ...slices.mock.results]) {
        if (call.type === "return") work += call.value.length;
      }
      for (const [value] of segments.mock.calls) work += value.length;
    } finally {
      Array.prototype[Symbol.iterator] = iterate;
      Array.prototype.push = push;
      for (const array of arrays) array.mockRestore();
      segments.mockRestore();
      slices.mockRestore();
      joins.mockRestore();
    }
    expect(result).toBe(expected);
    expect(work).toBeLessThanOrEqual(5 * input.length);
  });

  test("other control characters are removed, tabs are kept, and a final line break is dropped", () => {
    expect(cleanOutput("a\tb\u0007c\u0000\n")).toBe("a\tbc");
    expect(cleanOutput("")).toBe("");
    expect(cleanOutput("a\n\n")).toBe("a\n");
  });

  test("an output longer than 2,000 lines keeps its last 2,000", () => {
    const text = Array.from({ length: 2500 }, (_, index) => `line ${index + 1}`).join("\n");
    const { text: shown, hidden } = lastLines(text);
    expect(hidden).toBe(500);
    expect(shown.split("\n")).toHaveLength(2000);
    expect(shown.startsWith("line 501\n")).toBe(true);
    expect(lastLines("a\nb")).toEqual({ text: "a\nb", hidden: 0 });
  });
});

describe("details", () => {
  test("only a tool line with input or output to show has details", () => {
    expect(toolDetails({ kind: "command", command: "true", output: null, exitCode: 0 })).toBeNull();
    expect(
      toolDetails({ kind: "command", command: "true", output: `${esc}[0m`, exitCode: 0 }),
    ).toBeNull();
    expect(
      toolDetails({ kind: "command", command: "a \\\n b", output: null, exitCode: 0 }),
    ).toEqual({
      input: "a \\\n b",
      output: null,
      outputCut: false,
    });
    expect(toolDetails({ kind: "read", path: "a.ts", lines: null })).toBeNull();
    expect(
      toolDetails({ kind: "search", query: "x", path: null, results: 0, output: null }),
    ).toBeNull();
    expect(
      toolDetails({ kind: "search", query: "x", path: "src", results: 1, output: "src/a.ts:1" }),
    ).toEqual({
      input: "x\nin src",
      output: "src/a.ts:1",
      outputCut: false,
    });
    expect(toolDetails({ kind: "fetch", url: "https://x", output: "ok" })).toEqual({
      input: "https://x",
      output: "ok",
      outputCut: false,
    });
    expect(
      toolDetails({ kind: "other", name: "t", summary: null, input: "{}", output: null }),
    ).toEqual({
      input: "{}",
      output: null,
      outputCut: false,
    });
    expect(
      toolDetails({ kind: "other", name: "t", summary: null, input: "", output: "" }),
    ).toBeNull();
  });

  test("output whose start the server dropped says so, and only when output shows", () => {
    const cut = { outputTruncated: true, exitCode: 0 } as const;
    expect(toolDetails({ kind: "command", command: "make", output: "done", ...cut })).toEqual({
      input: "make",
      output: "done",
      outputCut: true,
    });
    expect(
      toolDetails({ kind: "fetch", url: "https://x", output: "ok", outputTruncated: true }),
    ).toMatchObject({ outputCut: true });
    expect(
      toolDetails({ kind: "command", command: "a \\\n b", output: null, ...cut }),
    ).toMatchObject({ outputCut: false });
  });
});

import { describe, expect, test } from "vite-plus/test";
import { countLines, hunksBetween, linesOf } from "./line-diff";

const numbered = (count: number, change: Record<number, string> = {}) =>
  Array.from({ length: count }, (_, index) => `${change[index + 1] ?? `line ${index + 1}`}\n`).join(
    "",
  );

describe("hunksBetween", () => {
  test("gives no hunks for the same lines", () => {
    expect(hunksBetween("a\nb\n", "a\nb\n")).toEqual([]);
    expect(hunksBetween("", "")).toEqual([]);
  });

  test("starts a new file at 0 on the old side, and a removed file at 0 on the new side", () => {
    expect(hunksBetween("", "a\nb\n")).toEqual([
      {
        oldStart: 0,
        newStart: 1,
        lines: [
          { kind: "added", text: "a" },
          { kind: "added", text: "b" },
        ],
      },
    ]);
    expect(hunksBetween("a\n", "")).toEqual([
      { oldStart: 1, newStart: 0, lines: [{ kind: "removed", text: "a" }] },
    ]);
  });

  test("keeps three lines of context, and numbers a hunk by its first line on each side", () => {
    const hunks = hunksBetween(numbered(20), numbered(20, { 10: "ten" }));
    expect(hunks).toHaveLength(1);
    expect(hunks[0]).toMatchObject({ oldStart: 7, newStart: 7 });
    expect(hunks[0]!.lines.map((line) => line.kind)).toEqual([
      "context",
      "context",
      "context",
      "removed",
      "added",
      "context",
      "context",
      "context",
    ]);
  });

  test("splits changes more than six lines apart, and joins nearer ones", () => {
    const far = hunksBetween(numbered(30), numbered(30, { 5: "five", 25: "twenty-five" }));
    expect(far.map((hunk) => [hunk.oldStart, hunk.newStart])).toEqual([
      [2, 2],
      [22, 22],
    ]);
    const near = hunksBetween(numbered(30), numbered(30, { 5: "five", 11: "eleven" }));
    expect(near).toHaveLength(1);
  });

  test("follows inserted and removed lines in the numbers of each side", () => {
    const before = numbered(12);
    const after = before.replace("line 3\n", "line 3\ninserted\n").replace("line 11\n", "");
    const hunks = hunksBetween(before, after);
    expect(hunks.map((hunk) => [hunk.oldStart, hunk.newStart])).toEqual([
      [1, 1],
      [8, 9],
    ]);
    expect(countLines(hunks)).toEqual({ added: 1, removed: 1 });
  });

  test("a text with no final line break has the same lines", () => {
    expect(linesOf("a\nb")).toEqual(["a", "b"]);
    expect(linesOf("a\nb\n")).toEqual(["a", "b"]);
    expect(hunksBetween("a\nb", "a\nb\n")).toEqual([]);
  });
});

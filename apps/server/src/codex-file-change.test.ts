import { fileChangeSchema } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { maxItemLines, readFileChange, type LineBudget } from "./codex-file-change.ts";
import { jsonBytes, maxContentBytes } from "./item-size.ts";

function read(value: unknown, left = maxItemLines) {
  const budget: LineBudget = { left };
  return { result: readFileChange(value, budget), budget };
}

const update = (diff: string, movePath: string | null = null, path = "src/a.ts") => ({
  path,
  kind: { type: "update", move_path: movePath },
  diff,
});

describe("a file that was added or deleted", () => {
  test("an added file is one hunk of added lines from line 1, whatever the file ends with", () => {
    const { result } = read({ path: "new.txt", kind: { type: "add" }, diff: "one\ntwo\n\nfour" });
    expect(result).toEqual({
      readable: true,
      change: {
        change: "added",
        path: "new.txt",
        binary: false,
        linesOmitted: 0,
        hunks: [
          {
            oldStart: 0,
            newStart: 1,
            lines: [
              { kind: "added", text: "one" },
              { kind: "added", text: "two" },
              { kind: "added", text: "" },
              { kind: "added", text: "four" },
            ],
          },
        ],
      },
    });
  });

  test("a deleted file is one hunk of removed lines", () => {
    const { result } = read({ path: "old.txt", kind: { type: "delete" }, diff: "gone\nlines\n" });
    expect(result).toEqual({
      readable: true,
      change: {
        change: "deleted",
        path: "old.txt",
        binary: false,
        linesOmitted: 0,
        hunks: [
          {
            oldStart: 1,
            newStart: 0,
            lines: [
              { kind: "removed", text: "gone" },
              { kind: "removed", text: "lines" },
            ],
          },
        ],
      },
    });
  });

  test("an empty file gives a change with no hunks", () => {
    const { result } = read({ path: "empty", kind: { type: "add" }, diff: "" });
    expect(result?.change).toMatchObject({ change: "added", hunks: [], linesOmitted: 0 });
    expect(result?.readable).toBe(true);
  });

  test("a line that looks like a hunk header in an added file is only content", () => {
    const { result } = read({ path: "p", kind: { type: "add" }, diff: "@@ -1 +1 @@\n+x" });
    expect(result?.change.hunks?.[0]?.lines).toEqual([
      { kind: "added", text: "@@ -1 +1 @@" },
      { kind: "added", text: "+x" },
    ]);
  });
});

describe("a file that was updated", () => {
  test("a unified diff gives its hunks, each line's first character giving its kind", () => {
    const diff = "@@ -1,3 +1,3 @@\n a\n-b\n+c\n d\n@@ -10,2 +10,3 @@\n x\n+y\n z\n";
    const { result } = read(update(diff));
    expect(result).toEqual({
      readable: true,
      change: {
        change: "modified",
        path: "src/a.ts",
        binary: false,
        linesOmitted: 0,
        hunks: [
          {
            oldStart: 1,
            newStart: 1,
            lines: [
              { kind: "context", text: "a" },
              { kind: "removed", text: "b" },
              { kind: "added", text: "c" },
              { kind: "context", text: "d" },
            ],
          },
          {
            oldStart: 10,
            newStart: 10,
            lines: [
              { kind: "context", text: "x" },
              { kind: "added", text: "y" },
              { kind: "context", text: "z" },
            ],
          },
        ],
      },
    });
    expect(fileChangeSchema.safeParse(result?.change).success).toBe(true);
  });

  test("a header without counts means one line, and the note about a missing line feed is skipped", () => {
    const { result } = read(update("@@ -1 +1 @@\n-old\n\\ No newline at end of file\n+new\n"));
    expect(result?.readable).toBe(true);
    expect(result?.change.hunks).toEqual([
      {
        oldStart: 1,
        newStart: 1,
        lines: [
          { kind: "removed", text: "old" },
          { kind: "added", text: "new" },
        ],
      },
    ]);
  });

  test("a blank line inside a hunk is a context line with no text", () => {
    const { result } = read(update("@@ -1,3 +1,3 @@\n a\n\n b\n"));
    expect(result?.change.hunks?.[0]?.lines).toEqual([
      { kind: "context", text: "a" },
      { kind: "context", text: "" },
      { kind: "context", text: "b" },
    ]);
  });

  test("lines before the first header, such as a file header, are not part of a hunk", () => {
    const { result } = read(update("--- a/f\n+++ b/f\n@@ -1 +1 @@\n-a\n+b\n"));
    expect(result?.readable).toBe(true);
    expect(result?.change.hunks?.[0]?.lines).toHaveLength(2);
  });

  test("a diff with nothing in it is readable and has no hunks", () => {
    const { result } = read(update(""));
    expect(result).toMatchObject({ readable: true, change: { hunks: [] } });
  });

  test.each([
    ["text that is no diff", "this is not a diff\nat all\n"],
    ["a line of no kind in a hunk", "@@ -1,2 +1,2 @@\n a\n?b\n"],
    ["a hunk shorter than its header says", "@@ -1,5 +1,5 @@\n a\n b\n"],
    ["a hunk longer than its header says", "@@ -1,1 +1,3 @@\n a\n+b\n c\n"],
    ["a header with a count too long to read", "@@ -1,1234567890 +1,1 @@\n a\n"],
  ])("%s cannot be read: the change is kept with no hunks", (_name, diff) => {
    const { result } = read(update(diff, null, "kept.ts"));
    expect(result).toEqual({
      readable: false,
      change: { change: "modified", path: "kept.ts", binary: false, linesOmitted: 0, hunks: [] },
    });
  });
});

describe("a file that was moved", () => {
  test("the change is renamed, at the new path, with the old path, and the move note is not a line", () => {
    const diff = "@@ -1 +1 @@\n-a\n+b\n\nMoved to: new/place.ts";
    const { result } = read(update(diff, "new/place.ts", "old/place.ts"));
    expect(result).toEqual({
      readable: true,
      change: {
        change: "renamed",
        path: "new/place.ts",
        oldPath: "old/place.ts",
        binary: false,
        linesOmitted: 0,
        hunks: [
          {
            oldStart: 1,
            newStart: 1,
            lines: [
              { kind: "removed", text: "a" },
              { kind: "added", text: "b" },
            ],
          },
        ],
      },
    });
    expect(fileChangeSchema.safeParse(result?.change).success).toBe(true);
  });

  test("a move with no edit has no hunks, and is still readable", () => {
    const { result } = read(update("\n\nMoved to: b.ts", "b.ts", "a.ts"));
    expect(result).toMatchObject({
      readable: true,
      change: { change: "renamed", path: "b.ts", oldPath: "a.ts", hunks: [] },
    });
  });

  test("text after the last hunk is never a line", () => {
    const { result } = read(update("@@ -1 +1 @@\n-a\n+b\n\nMoved to: other", "b.ts", "a.ts"));
    expect(result?.change.hunks?.[0]?.lines).toEqual([
      { kind: "removed", text: "a" },
      { kind: "added", text: "b" },
    ]);
  });
});

describe("an entry that does not match", () => {
  test.each([
    ["not an object", "text"],
    ["no kind", { path: "p", diff: "" }],
    ["a kind that is not an object", { path: "p", kind: "add", diff: "" }],
    ["no path", { kind: { type: "add" }, diff: "" }],
    ["a path that is not text", { path: 1, kind: { type: "add" }, diff: "" }],
    ["no diff", { path: "p", kind: { type: "add" } }],
    ["a diff that is not text", { path: "p", kind: { type: "add" }, diff: null }],
    ["a kind it does not know", { path: "p", kind: { type: "chmod" }, diff: "" }],
    ["a move path that is not text", update("", 5 as unknown as string)],
  ])("%s gives nothing", (_name, value) => {
    expect(read(value).result).toBeUndefined();
  });
});

describe("the line budget", () => {
  test("a budget is shared by the changes that take from it, and the lines left out are counted", () => {
    const budget: LineBudget = { left: 3 };
    const first = readFileChange({ path: "a", kind: { type: "add" }, diff: "1\n2" }, budget);
    const second = readFileChange({ path: "b", kind: { type: "add" }, diff: "1\n2\n3\n4" }, budget);
    expect(first?.change.hunks?.[0]?.lines).toHaveLength(2);
    expect(second?.change.hunks?.[0]?.lines).toEqual([{ kind: "added", text: "1" }]);
    expect(second?.change.linesOmitted).toBe(3);
    expect(budget.left).toBe(0);
    const third = readFileChange({ path: "c", kind: { type: "add" }, diff: "1" }, budget);
    expect(third?.change).toMatchObject({ hunks: [], linesOmitted: 1 });
  });

  test("a diff past the budget keeps its first lines in the hunk and counts the rest", () => {
    const { result } = read(update("@@ -1,4 +1,4 @@\n a\n b\n c\n d\n"), 2);
    expect(result?.readable).toBe(true);
    expect(result?.change.hunks?.[0]?.lines).toHaveLength(2);
    expect(result?.change.linesOmitted).toBe(2);
  });

  test("the most lines an item takes is what its JSON limit allows for the shortest line", () => {
    expect(maxItemLines).toBe(Math.floor(maxContentBytes / jsonBytes({ kind: "added", text: "" })));
  });

  describe("a diff of 16 MiB", () => {
    const hunkLines = 8 * 1024 * 1024;

    test("an updated file keeps at most the most lines an item can hold, and counts the rest", () => {
      const diff = `@@ -0,0 +1,${hunkLines} @@\n${"+\n".repeat(hunkLines)}`;
      expect(diff.length).toBeGreaterThan(16 * 1024 * 1024);
      const { result, budget } = read(update(diff));
      const lines = result?.change.hunks?.[0]?.lines ?? [];
      expect(result?.readable).toBe(true);
      expect(lines).toHaveLength(maxItemLines);
      expect(result?.change.linesOmitted).toBe(hunkLines - maxItemLines);
      expect(budget.left).toBe(0);
    });

    test("an added file of 16 MiB of lines does the same", () => {
      const lines = 16 * 1024 * 1024;
      const { result } = read({ path: "big", kind: { type: "add" }, diff: "\n".repeat(lines) });
      expect(result?.change.hunks?.[0]?.lines).toHaveLength(maxItemLines);
      expect(result?.change.linesOmitted).toBe(lines - maxItemLines);
    });
  });
});

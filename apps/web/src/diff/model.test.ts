import { describe, expect, test } from "vite-plus/test";
import { diffLength, hunkHeader, lineCounts, type FileChange, type Hunk } from "./model";

const hunk: Hunk = {
  oldStart: 84,
  newStart: 84,
  lines: [
    { kind: "context", text: "a" },
    { kind: "removed", text: "b" },
    { kind: "removed", text: "c" },
    { kind: "added", text: "d" },
    { kind: "added", text: "e" },
    { kind: "added", text: "f" },
    { kind: "context", text: "g" },
  ],
};

describe("file changes", () => {
  test("the lines added and removed are counted from the hunks", () => {
    expect(lineCounts([hunk, hunk])).toEqual({ added: 6, removed: 4 });
    expect(lineCounts([])).toEqual({ added: 0, removed: 0 });
    expect(lineCounts(undefined)).toEqual({ added: 0, removed: 0 });
  });

  test("a hunk's header gives its starts and the lines on each side", () => {
    expect(hunkHeader(hunk)).toBe("@@ -84,4 +84,5 @@");
    expect(diffLength([hunk, hunk])).toBe(14);
  });

  test("the types allow an old path only on a rename, and no hunks on a binary change", () => {
    const valid: FileChange[] = [
      { change: "modified", path: "a.ts", binary: false, hunks: [hunk] },
      { change: "renamed", oldPath: "a.ts", path: "b.ts", binary: false, hunks: [] },
      { change: "added", path: "logo.png", binary: true },
    ];
    expect(valid).toHaveLength(3);

    // @ts-expect-error An old path on a change that is not a rename.
    const oldPathOnEdit: FileChange = {
      change: "modified",
      oldPath: "a.ts",
      path: "b.ts",
      binary: false,
      hunks: [],
    };
    // @ts-expect-error A rename without an old path.
    const renameWithoutOldPath: FileChange = {
      change: "renamed",
      path: "b.ts",
      binary: false,
      hunks: [],
    };
    // @ts-expect-error Hunks on a binary change.
    const binaryWithHunks: FileChange = {
      change: "added",
      path: "logo.png",
      binary: true,
      hunks: [hunk],
    };
    expect([oldPathOnEdit, renameWithoutOldPath, binaryWithHunks]).toHaveLength(3);
  });
});

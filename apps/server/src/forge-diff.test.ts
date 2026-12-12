import { encodeMessage, methods, type ForgeChangedFile } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { fileDiff, fitDiff } from "./forge-diff.ts";

const file: ForgeChangedFile = {
  path: "a",
  change: "modified",
  additions: 1,
  deletions: 1,
  binary: false,
};
const max = Number.MAX_SAFE_INTEGER;
const header = "@@ -1 +1 @@";
const patch = header + "\n-old\n+new";
const bytes = (value: object) => Buffer.byteLength(JSON.stringify(value));

test("hunk starts, tabs and line boundaries survive cleaning and newline markers", () => {
  const result = fileDiff(
    { ...file, additions: 2 },
    "@@ -9,2 +9,2 @@ suffix\n same\n-old\u0000\r\n+\tghp_exa\u0001mple\n@@ -30,0 +31 @@\n+last\n\\ No newline at end of file\n",
  );
  expect(result).toEqual({
    shown: true,
    added: 2,
    removed: 1,
    diff: {
      path: "a",
      change: "modified",
      binary: false,
      linesOmitted: 0,
      hunks: [
        {
          oldStart: 9,
          newStart: 9,
          lines: [
            { kind: "context", text: "same" },
            { kind: "removed", text: "old" },
            { kind: "added", text: "\t***" },
          ],
        },
        { oldStart: 30, newStart: 31, lines: [{ kind: "added", text: "last" }] },
      ],
    },
  });
  expect(fileDiff(file, patch.replace(header, `@@ -${max} +${max} @@`)).shown).toBe(true);
});

test("no partial hunks survive malformed input, truncation, overlap, unsafe numbering or count mismatches", () => {
  for (const bad of [
    null,
    undefined,
    1,
    "",
    "not a patch",
    patch + "\n...",
    patch + "\n\\ unknown",
    "extra\n" + patch,
    patch + "\n" + header,
    patch + "\n@@ malformed",
    patch.replace(header, "@@@ -1 -1 +1 @@@"),
    patch.replace(header, "@@ -0 +1 @@"),
    patch.replace(header, "@@ -1 +1,2 @@"),
    patch.replace(header, "@@ -1,2 +1 @@"),
    patch.replace(header, `@@ -${max + 1} +1 @@`),
    patch.replace(header, `@@ -1 +${max + 1} @@`),
    patch.replace(header, `@@ -${max},2 +1,2 @@`) + "\n same",
    patch + "\n@@ -1 +1 @@\n same",
    "@@ -1 +0,0 @@\n-old\n@@ -0,0 +1 @@\n+new",
    "@@ -0,0 +1 @@\n+new\n@@ -1 +0,0 @@\n-old",
    "@@ -1 +1 @@\n same",
    "@@ -0,0 +1 @@\n+added",
    "@@ -1 +0,0 @@\n-old",
  ]) {
    expect(fileDiff(file, bad)).toEqual({
      diff: { path: "a", change: "modified", linesOmitted: 0, binary: true },
      shown: "unavailable",
      added: 1,
      removed: 1,
    });
  }
  expect(fileDiff({ ...file, additions: 0, deletions: 0 }, header + "\n context").shown).toBe(
    "unavailable",
  );
  expect(fileDiff(file, patch.replaceAll("\n", "\r\n")).shown).toBe(true);
  expect(fileDiff(file, patch + "\ud800").shown).toBe("not-utf8");
  expect(fileDiff(file, patch + "�").shown).toBe(true);
  for (const binary of ["Binary files a/x and b/x differ", "GIT binary patch\nliteral 1"]) {
    expect(fileDiff(file, binary)).toMatchObject({ shown: "binary", added: null, removed: null });
  }
  expect(fileDiff({ ...file, binary: true }, undefined)).toMatchObject({
    shown: "binary",
    added: null,
    removed: null,
  });
});

test("patch limits include headers, prefixes and all UTF-8 bytes", () => {
  const prefix = "@@ -1,19998 +1,19998 @@\n-old\n+";
  const context = "\n ".repeat(19_997);
  const atLimit = prefix + "🌊".repeat(9999) + context;
  expect(fileDiff(file, atLimit).shown).toBe(true);
  for (const tooLarge of [
    atLimit + "\n ",
    atLimit.replace("🌊", "🌊x"),
    patch.replace(header, header.padEnd(10001)),
  ])
    expect(fileDiff(file, tooLarge).shown).toBe("too-large");
  expect(fileDiff(file, patch.replace(header, header.padEnd(10000))).shown).toBe(true);
  const start = "@@ -1,19998 +1,19998 @@\n-old\n+🌊" + "\\".repeat(9000);
  const content = ("\n " + '"'.repeat(9000)).repeat(111) + "\n ".repeat(19_886);
  const large = (start + content).padEnd(1024 * 1024 - 2, '"');
  expect(Buffer.byteLength(large)).toBe(1024 * 1024);
  const result = fileDiff(
    { ...file, change: "renamed", path: '"'.repeat(4096), oldPath: "\\".repeat(4096) },
    large,
  );
  expect(result.shown).toBe(true);
  expect(bytes(result)).toBeLessThan(4 * 1024 * 1024);
  expect(encodeMessage({ type: "reply", id: max, result }).length).toBeLessThan(16 * 1024 * 1024);
  expect(fileDiff(file, large + "x")).toEqual({
    shown: "too-large",
    added: 1,
    removed: 1,
    diff: { path: "a", change: "modified", binary: true, linesOmitted: 0 },
  });
});

test("a mapped result reaching four MiB of escaped JSON loses every hunk", () => {
  const value = fileDiff(file, patch);
  const line = value.diff.hunks![0]!.lines[0]!;
  line.text = "🌊" + '"'.repeat(2_000_000);
  line.text += "a".repeat(4 * 1024 * 1024 - 1 - bytes(value));
  expect(bytes(value)).toBe(4 * 1024 * 1024 - 1);
  expect(fitDiff(value).shown).toBe(true);
  line.text += "x";
  const result = fitDiff(value);
  expect(result.shown).toBe("too-large");
  expect(result.diff).not.toHaveProperty("hunks");
  expect(methods["forge.fileDiff"].result.parse(result)).toMatchObject({ added: 1, removed: 1 });
});

test.each([
  [1, "@@ -1 +40 @@\n-old\n+new"],
  [2, patch + "\n@@ -10 +20 @@\n-old\n+new"],
  [2, patch + "\n@@ -10 +9 @@\n-old\n+new"],
])("unequal unchanged spans hide the entire patch (case %#)", (count, input) => {
  expect(fileDiff({ ...file, additions: count, deletions: count }, input)).toEqual({
    shown: "unavailable",
    added: count,
    removed: count,
    diff: { path: "a", change: "modified", binary: true, linesOmitted: 0 },
  });
});

test("zero-length ranges account for earlier additions and removals", () => {
  expect(fileDiff(file, "@@ -0,0 +1 @@\n+first\n@@ -9 +9,0 @@\n-last").shown).toBe(true);
  expect(fileDiff(file, "@@ -1 +0,0 @@\n-first\n@@ -10,0 +10 @@\n+last").shown).toBe(true);
});

const marker = "\\ No newline at end of file";

test.each([
  [1, 2, `@@ -1,2 +1 @@\n-old\n${marker}\n-more\n+new`],
  [2, 1, `@@ -1 +1,2 @@\n-old\n+new\n${marker}\n+more`],
  [1, 1, `@@ -1,2 +1,2 @@\n-old\n+new\n${marker}\n context`],
  [1, 1, `@@ -1,2 +1,2 @@\n context\n${marker}\n-old\n+new`],
  [2, 2, `${patch}\n${marker}\n@@ -3 +3 @@\n-old\n+new`],
  [2, 1, `${header}\n-old\n${marker}\n+new\n@@ -3,0 +4 @@\n+next`],
])("a side cannot continue after its final line (case %#)", (additions, deletions, input) => {
  expect(fileDiff({ ...file, additions, deletions }, input).shown).toBe("unavailable");
});

test("a replacement may mark the old and new final lines separately", () => {
  const input = `${header}\n-old\n${marker}\n+new\n${marker}`;
  expect(fileDiff(file, input)).toEqual(fileDiff(file, patch));
});

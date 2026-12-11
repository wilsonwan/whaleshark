import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { fileChangeSchema, type DiffLine, type Hunk } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { diffHunks, fileChange, maxChangedLines, maxDiffTextBytes, ownString } from "./acp-diff.ts";
import { maxOtherStringLength } from "./item-size.ts";

const numbered = (count: number, prefix = "line ") =>
  Array.from({ length: count }, (_, index) => `${prefix}${index + 1}`);
const text = (lines: readonly string[]) => (lines.length === 0 ? "" : `${lines.join("\n")}\n`);

function shown(oldText: string, newText: string): Hunk[] {
  const outcome = diffHunks(oldText, newText);
  if (!outcome.shown) throw new Error(`the diff was left out: ${outcome.reason}`);
  return outcome.hunks;
}

const context = (value: string): DiffLine => ({ kind: "context", text: value });
const added = (value: string): DiffLine => ({ kind: "added", text: value });
const removed = (value: string): DiffLine => ({ kind: "removed", text: value });

describe("hunks", () => {
  test("a change in the middle of a file gives one hunk with three lines of context each side", () => {
    const before = numbered(10);
    const after = before.with(4, "changed");
    expect(shown(text(before), text(after))).toEqual([
      {
        oldStart: 2,
        newStart: 2,
        lines: [
          context("line 2"),
          context("line 3"),
          context("line 4"),
          removed("line 5"),
          added("changed"),
          context("line 6"),
          context("line 7"),
          context("line 8"),
        ],
      },
    ]);
  });

  test("context stops at the start and the end of the file", () => {
    const hunks = shown("a\nb\nc\nd\ne\n", "A\nb\nc\nd\nE\n");
    expect(hunks).toEqual([
      {
        oldStart: 1,
        newStart: 1,
        lines: [
          removed("a"),
          added("A"),
          context("b"),
          context("c"),
          context("d"),
          removed("e"),
          added("E"),
        ],
      },
    ]);
  });

  test("two changes with six lines between them share a hunk and with seven lines between them do not", () => {
    const before = numbered(30);
    const sixApart = before.with(9, "x").with(16, "y");
    const sevenApart = before.with(9, "x").with(17, "y");
    expect(shown(text(before), text(sixApart))).toHaveLength(1);
    const separate = shown(text(before), text(sevenApart));
    expect(separate.map(({ oldStart, newStart }) => [oldStart, newStart])).toEqual([
      [7, 7],
      [15, 15],
    ]);
    expect(separate.map(({ lines }) => lines.length)).toEqual([8, 8]);
  });

  test("insertions and removals move the new line numbers away from the old ones", () => {
    const before = numbered(30);
    const after = [
      ...before.slice(0, 5),
      "one",
      "two",
      ...before.slice(5, 25),
      ...before.slice(26),
    ];
    expect(
      shown(text(before), text(after)).map(({ oldStart, newStart }) => [oldStart, newStart]),
    ).toEqual([
      [3, 3],
      [23, 25],
    ]);
  });

  test("a file made from nothing is all added lines, from line 1 of the new file and line 0 of the old", () => {
    expect(shown("", "a\nb\n")).toEqual([
      { oldStart: 0, newStart: 1, lines: [added("a"), added("b")] },
    ]);
  });

  test("a file emptied is all removed lines", () => {
    expect(shown("a\nb\n", "")).toEqual([
      { oldStart: 1, newStart: 0, lines: [removed("a"), removed("b")] },
    ]);
  });

  test("identical texts, and texts that differ only in the last line break, give no hunks", () => {
    expect(shown("a\nb\n", "a\nb\n")).toEqual([]);
    expect(shown("a\nb", "a\nb\n")).toEqual([]);
    expect(shown("", "")).toEqual([]);
  });

  test("a line over the limit of a string is cut, as the item would cut it", () => {
    const long = "x".repeat(maxOtherStringLength * 2);
    const [hunk] = shown("a\n", `${long}\n`);
    const [first, second] = hunk?.lines ?? [];
    expect(first).toEqual(removed("a"));
    expect(second?.text).toHaveLength(maxOtherStringLength);
  });
});

function applyHunks(before: readonly string[], hunks: readonly Hunk[]): string[] {
  const output: string[] = [];
  let at = 0;
  for (const hunk of hunks) {
    const oldCount = hunk.lines.filter((line) => line.kind !== "added").length;
    const newCount = hunk.lines.filter((line) => line.kind !== "removed").length;
    const first = oldCount === 0 ? hunk.oldStart : hunk.oldStart - 1;
    expect(first).toBeGreaterThanOrEqual(at);
    expect(hunk.newStart).toBe(
      newCount === 0 ? output.length + (first - at) : output.length + (first - at) + 1,
    );
    while (at < first) output.push(before[at++]!);
    for (const line of hunk.lines) {
      if (line.kind === "added") {
        output.push(line.text);
        continue;
      }
      expect(before[at]).toBe(line.text);
      at++;
      if (line.kind === "context") output.push(line.text);
    }
  }
  while (at < before.length) output.push(before[at++]!);
  return output;
}

function editDistance(left: readonly string[], right: readonly string[]): number {
  const table = Array.from({ length: left.length + 1 }, () =>
    Array.from({ length: right.length + 1 }, () => 0),
  );
  for (let i = left.length - 1; i >= 0; i--) {
    for (let j = right.length - 1; j >= 0; j--) {
      table[i]![j] =
        left[i] === right[j]
          ? table[i + 1]![j + 1]! + 1
          : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
    }
  }
  return left.length + right.length - 2 * table[0]![0]!;
}

function generator(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

describe("the shortest difference", () => {
  test("random texts give hunks that turn the old lines into the new ones with the fewest changed lines", () => {
    const random = generator(7);
    const word = (alphabet: number) => `w${Math.floor(random() * alphabet)}`;
    for (let round = 0; round < 600; round++) {
      const alphabet = 2 + (round % 4);
      const before = Array.from({ length: Math.floor(random() * 25) }, () => word(alphabet));
      const after = Array.from({ length: Math.floor(random() * 25) }, () => word(alphabet));
      const hunks = shown(text(before), text(after));
      expect(applyHunks(before, hunks)).toEqual(after);
      const changed = hunks.flatMap((hunk) => hunk.lines).filter((line) => line.kind !== "context");
      expect(changed).toHaveLength(editDistance(before, after));
    }
  });

  test("a long file with a few edits spread through it gives exactly those edits", () => {
    const before = Array.from({ length: 60_000 }, (_, index) => `row ${index % 997}`);
    const after = [...before];
    for (let at = 500; at < 60_000; at += 1000) after[at] = `edited ${at}`;
    const hunks = shown(text(before), text(after));
    expect(hunks).toHaveLength(60);
    expect(hunks.every((hunk) => hunk.lines.length === 8)).toBe(true);
    expect(applyHunks(before, hunks)).toEqual(after);
  });
});

describe("the kind of change", () => {
  const log = () => {
    throw new Error("nothing should be logged");
  };

  test.each([
    ["no old text", null, "new\n", "edit", "added"],
    ["an absent old text", undefined, "new\n", "edit", "added"],
    ["no old text of a delete", null, "", "delete", "added"],
    ["old text with a delete that leaves no text", "old\n", "", "delete", "deleted"],
    ["old text with a delete that leaves text", "old\n", "new\n", "delete", "modified"],
    ["an edit that leaves no text", "old\n", "", "edit", "modified"],
    ["old text with a move", "old\n", "new\n", "move", "modified"],
    ["old text and no kind", "old\n", "new\n", null, "modified"],
  ] as const)("%s is %s", (_, oldText, newText, kind, expected) => {
    const change = fileChange("a.txt", oldText, newText, kind, log);
    expect(change.change).toBe(expected);
    expect(fileChangeSchema.safeParse(change).success).toBe(true);
    expect(change).toMatchObject({ path: "a.txt", binary: false, linesOmitted: 0 });
  });

  test("a path over the limit of a string is cut", () => {
    const change = fileChange("p".repeat(maxOtherStringLength + 5), "a\n", "b\n", "edit", log);
    expect(change.path).toHaveLength(maxOtherStringLength);
  });
});

describe("what a diff may hold", () => {
  const logs: string[] = [];
  const record = (line: string) => logs.push(line);

  test("texts of 1 MiB are compared and a text over it gives no hunks and one log line", () => {
    const line = "x".repeat(1023);
    const exactly = `${(line + "\n").repeat(1024 - 1)}${"y".repeat(1023)}\n`;
    expect(Buffer.byteLength(exactly)).toBe(maxDiffTextBytes);
    const edited = exactly.replace("y", "z");
    expect(shown(exactly, edited)).toHaveLength(1);

    const over = `${exactly}y`;
    logs.length = 0;
    expect(fileChange("a", exactly, over, "edit", record).hunks).toEqual([]);
    expect(fileChange("a", over, exactly, "edit", record).hunks).toEqual([]);
    expect(logs).toHaveLength(2);
    expect(logs.join("")).not.toContain("xxx");
    expect(diffHunks(exactly, over)).toEqual({ shown: false, reason: "size" });
  });

  test("the size is counted in UTF-8 bytes, not characters", () => {
    const wide = "é".repeat(maxDiffTextBytes / 2 + 1);
    expect(wide.length).toBeLessThan(maxDiffTextBytes);
    expect(diffHunks(wide, "a")).toEqual({ shown: false, reason: "size" });
    expect(diffHunks("a", wide)).toEqual({ shown: false, reason: "size" });
  });

  test("a new file of 10,000 lines is shown and one of 10,001 lines is not", () => {
    expect(maxChangedLines).toBe(10_000);
    expect(shown("", text(numbered(maxChangedLines)))[0]?.lines).toHaveLength(maxChangedLines);
    logs.length = 0;
    const change = fileChange("a", null, text(numbered(maxChangedLines + 1)), "edit", record);
    expect(change.hunks).toEqual([]);
    expect(logs).toHaveLength(1);
  });

  test("a rewrite of 10,000 changed lines is shown and one of 10,001 is not", () => {
    const rewritten = shown(text(numbered(5000, "old ")), text(numbered(5000, "new ")));
    expect(rewritten.flatMap((hunk) => hunk.lines)).toHaveLength(maxChangedLines);
    expect(diffHunks(text(numbered(5001, "old ")), text(numbered(5000, "new ")))).toEqual({
      shown: false,
      reason: "changes",
    });
  });

  test("9,800 changed lines spread over a 1 MiB file are shown", () => {
    const count = 400_000;
    const every = Math.floor(count / 4900);
    const before: string[] = [];
    const after: string[] = [];
    for (let at = 0; at < count; at++) {
      if (at % every === 0) before.push("y");
      if ((at + 37) % every === 0) after.push("z");
      before.push("x");
      after.push("x");
    }
    const changed = shown(text(before), text(after))
      .flatMap((hunk) => hunk.lines)
      .filter((line) => line.kind !== "context");
    const marked = (lines: string[], mark: string) => lines.filter((line) => line === mark).length;
    expect(changed).toHaveLength(marked(before, "y") + marked(after, "z"));
  });

  test("a repetitive file whose comparison would run for seconds is left out", () => {
    const before = Array.from({ length: 500_000 }, (_, at) => (at % 2 === 0 ? "a" : "b"));
    const after = before.filter((_, at) => at % 55 !== 0 || at % 110 === 0);
    expect(before.length - after.length).toBeLessThan(maxChangedLines);
    logs.length = 0;
    const change = fileChange("a", text(before), text(after), "edit", record);
    expect(change.hunks).toEqual([]);
    expect(logs).toHaveLength(1);
    expect(diffHunks(text(before), text(after))).toEqual({ shown: false, reason: "steps" });
  });
});

describe("what a diff keeps", () => {
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void;
  const heapUsed = () => {
    collect();
    return process.memoryUsage().heapUsed;
  };

  test("20 diffs of texts of 1 MiB with a few changes keep their heap under 2 MiB, because their lines are copies", () => {
    const bound = 2 * 1024 * 1024;
    const longFile = (round: number) =>
      Array.from({ length: 24_000 }, (_, index) => `${round} line number ${index} of a long file`);
    const diffOf = (round: number) => {
      const lines = longFile(round);
      return shown(text(lines), text(lines.with(12_000, "changed")));
    };
    diffOf(-1);
    const kept: Hunk[][] = [];
    const before = heapUsed();
    for (let round = 0; round < 20; round++) kept.push(diffOf(round));
    expect(heapUsed() - before).toBeLessThan(bound);
    expect(kept).toHaveLength(20);
  });

  test("a copied string equals the original, whatever it holds", () => {
    for (const original of ["", "plain", "é", "🐋 and \ud800 alone", "x".repeat(70_000)]) {
      expect(ownString(original)).toBe(original);
    }
  });
});

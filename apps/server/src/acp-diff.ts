import type { DiffLine, FileChange, Hunk } from "@whaleshark/protocol";
import { cutString } from "./item-size.ts";

/** The most UTF-8 bytes either text of a diff may take: 1 MiB, the protocol's largest item. */
export const maxDiffTextBytes = 1024 * 1024;

/** The most changed lines, added and removed together, that a diff may have. */
export const maxChangedLines = 10_000;

/**
 * The most comparison steps one diff may take, counting each diagonal visited and each pair of
 * lines compared. A diff of 10,000 changed lines that shares nothing with its other side takes
 * about 25 million, so this lets every diff within the limits above finish, and ends one whose
 * long runs of matching lines would take far longer, in well under a second.
 */
export const maxDiffSteps = 30_000_000;

const contextLines = 3;

export type OmittedReason = "size" | "changes" | "steps";

export type HunksOutcome = { shown: true; hunks: Hunk[] } | { shown: false; reason: OmittedReason };

const omittedLines: Record<OmittedReason, string> = {
  size: "a file change was left without lines because a side of it is over 1 MiB",
  changes: "a file change was left without lines because it changes over 10,000 lines",
  steps: "a file change was left without lines because comparing it took too many steps",
};

const latin1 = /^[\0-\xff]*$/;

/**
 * A copy of the string that holds no larger string alive, as the slice of a string does. Lone
 * surrogates are kept.
 */
export function ownString(text: string): string {
  const encoding = latin1.test(text) ? "latin1" : "utf16le";
  return Buffer.from(text, encoding).toString(encoding);
}

/**
 * The change one ACP `diff` makes to a file, with its lines as hunks of three lines of context.
 * `added` when there is no old text, `deleted` for a `delete` that leaves no text, else `modified`.
 * A diff that is too large to compare has no hunks, and one line is logged without any text of it.
 */
export function fileChange(
  path: string,
  oldText: string | null | undefined,
  newText: string,
  kind: string | null,
  log: (line: string) => void,
): FileChange {
  const change =
    oldText === null || oldText === undefined
      ? "added"
      : kind === "delete" && newText === ""
        ? "deleted"
        : "modified";
  const outcome = diffHunks(oldText ?? "", newText);
  if (!outcome.shown) log(omittedLines[outcome.reason]);
  return {
    change,
    path: ownString(cutString(path)),
    binary: false,
    hunks: outcome.shown ? outcome.hunks : [],
    linesOmitted: 0,
  };
}

/** Line hunks that turn `oldText` into `newText`, or why none are given. */
export function diffHunks(oldText: string, newText: string): HunksOutcome {
  if (
    Buffer.byteLength(oldText) > maxDiffTextBytes ||
    Buffer.byteLength(newText) > maxDiffTextBytes
  ) {
    return { shown: false, reason: "size" };
  }
  const oldLines = splitLines(oldText);
  const newLines = splitLines(newText);
  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }
  const removedCount = oldLines.length - prefix - suffix;
  const addedCount = newLines.length - prefix - suffix;
  const atLeast =
    removedCount === 0 || addedCount === 0
      ? removedCount + addedCount
      : Math.abs(removedCount - addedCount);
  if (atLeast > maxChangedLines) return { shown: false, reason: "changes" };

  const middle = intern(
    oldLines.slice(prefix, prefix + removedCount),
    newLines.slice(prefix, prefix + addedCount),
  );
  const marks = compare(middle.old, middle.new);
  if (marks === "steps" || marks === "changes") return { shown: false, reason: marks };
  return {
    shown: true,
    hunks: buildHunks(oldLines, newLines, prefix, marks.removed, marks.added),
  };
}

function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function intern(
  oldLines: readonly string[],
  newLines: readonly string[],
): { old: Int32Array; new: Int32Array } {
  const ids = new Map<string, number>();
  const idOf = (line: string) => {
    let id = ids.get(line);
    if (id === undefined) {
      id = ids.size;
      ids.set(line, id);
    }
    return id;
  };
  return {
    old: Int32Array.from(oldLines, idOf),
    new: Int32Array.from(newLines, idOf),
  };
}

interface Marks {
  removed: Uint8Array;
  added: Uint8Array;
}

function compare(oldIds: Int32Array, newIds: Int32Array): Marks | "steps" | "changes" {
  const marks: Marks = {
    removed: new Uint8Array(oldIds.length),
    added: new Uint8Array(newIds.length),
  };
  try {
    new Comparison(oldIds, newIds, marks).solve(0, oldIds.length, 0, newIds.length);
  } catch (thrown) {
    if (thrown instanceof Stopped) return thrown.reason;
    throw thrown;
  }
  return marks;
}

class Stopped extends Error {
  reason: "steps" | "changes";
  constructor(reason: "steps" | "changes") {
    super(reason);
    this.reason = reason;
  }
}

/**
 * Myers' O(ND) difference in linear space: it finds the middle snake of the shortest edit script
 * from both ends, and solves the two halves on their own. It marks the lines of each side that are
 * not in the common part.
 */
class Comparison {
  readonly #old: Int32Array;
  readonly #new: Int32Array;
  readonly #marks: Marks;
  readonly #rounds = Math.ceil(maxChangedLines / 2);
  readonly #offset = this.#rounds + 2;
  readonly #forward = new Int32Array(2 * this.#rounds + 5).fill(-1);
  readonly #backward = new Int32Array(2 * this.#rounds + 5).fill(-1);
  #steps = 0;

  constructor(oldIds: Int32Array, newIds: Int32Array, marks: Marks) {
    this.#old = oldIds;
    this.#new = newIds;
    this.#marks = marks;
  }

  solve(oldLow: number, oldHigh: number, newLow: number, newHigh: number): void {
    const a = this.#old;
    const b = this.#new;
    while (oldLow < oldHigh && newLow < newHigh && a[oldLow] === b[newLow]) {
      oldLow++;
      newLow++;
    }
    while (oldLow < oldHigh && newLow < newHigh && a[oldHigh - 1] === b[newHigh - 1]) {
      oldHigh--;
      newHigh--;
    }
    if (oldLow === oldHigh) return this.#mark(this.#marks.added, newLow, newHigh);
    if (newLow === newHigh) return this.#mark(this.#marks.removed, oldLow, oldHigh);
    const split = this.#split(oldLow, oldHigh, newLow, newHigh);
    this.solve(oldLow, oldLow + split.x, newLow, newLow + split.y);
    this.solve(oldLow + split.x, oldHigh, newLow + split.y, newHigh);
  }

  #mark(marks: Uint8Array, low: number, high: number): void {
    marks.fill(1, low, high);
  }

  #spend(count: number): void {
    this.#steps += count;
    if (this.#steps > maxDiffSteps) throw new Stopped("steps");
  }

  /** A point on the shortest path that splits it into two halves, relative to the low ends. */
  #split(
    oldLow: number,
    oldHigh: number,
    newLow: number,
    newHigh: number,
  ): { x: number; y: number } {
    const a = this.#old;
    const b = this.#new;
    const forward = this.#forward;
    const backward = this.#backward;
    const offset = this.#offset;
    const size = forward.length;
    const n = oldHigh - oldLow;
    const m = newHigh - newLow;
    const rounds = Math.min(Math.ceil((n + m) / 2), this.#rounds);
    const delta = n - m;
    const odd = (delta & 1) !== 0;
    let forwardStart = 0;
    let forwardEnd = 0;
    let backwardStart = 0;
    let backwardEnd = 0;
    let reached = 0;
    forward[offset + 1] = 0;
    backward[offset + 1] = 0;
    try {
      for (let d = 0; d <= rounds; d++) {
        reached = d;
        for (let k = -d + forwardStart; k <= d - forwardEnd; k += 2) {
          const index = offset + k;
          let x =
            k === -d || (k !== d && forward[index - 1]! < forward[index + 1]!)
              ? forward[index + 1]!
              : forward[index - 1]! + 1;
          let y = x - k;
          const from = x;
          while (x < n && y < m && a[oldLow + x] === b[newLow + y]) {
            x++;
            y++;
          }
          this.#spend(1 + x - from);
          forward[index] = x;
          if (x > n) forwardEnd += 2;
          else if (y > m) forwardStart += 2;
          else if (odd) {
            const other = offset + delta - k;
            if (other >= 0 && other < size && backward[other] !== -1 && x >= n - backward[other]!) {
              return { x, y };
            }
          }
        }
        for (let k = -d + backwardStart; k <= d - backwardEnd; k += 2) {
          const index = offset + k;
          let x =
            k === -d || (k !== d && backward[index - 1]! < backward[index + 1]!)
              ? backward[index + 1]!
              : backward[index - 1]! + 1;
          let y = x - k;
          const from = x;
          while (x < n && y < m && a[oldHigh - x - 1] === b[newHigh - y - 1]) {
            x++;
            y++;
          }
          this.#spend(1 + x - from);
          backward[index] = x;
          if (x > n) backwardEnd += 2;
          else if (y > m) backwardStart += 2;
          else if (!odd) {
            const other = offset + delta - k;
            if (other >= 0 && other < size && forward[other] !== -1 && forward[other]! >= n - x) {
              return { x: forward[other]!, y: forward[other]! - (other - offset) };
            }
          }
        }
      }
      throw new Stopped("changes");
    } finally {
      const low = Math.max(0, offset - reached - 1);
      const high = Math.min(size, offset + reached + 2);
      forward.fill(-1, low, high);
      backward.fill(-1, low, high);
    }
  }
}

interface Block {
  oldStart: number;
  oldEnd: number;
  newStart: number;
  newEnd: number;
}

function buildHunks(
  oldLines: readonly string[],
  newLines: readonly string[],
  prefix: number,
  removed: Uint8Array,
  added: Uint8Array,
): Hunk[] {
  const blocks: Block[] = [];
  let i = 0;
  let j = 0;
  while (i < removed.length || j < added.length) {
    if (removed[i] === 1 || added[j] === 1) {
      const block: Block = { oldStart: prefix + i, oldEnd: 0, newStart: prefix + j, newEnd: 0 };
      while (removed[i] === 1) i++;
      while (added[j] === 1) j++;
      block.oldEnd = prefix + i;
      block.newEnd = prefix + j;
      blocks.push(block);
    } else {
      i++;
      j++;
    }
  }
  const hunks: Hunk[] = [];
  let first = 0;
  while (first < blocks.length) {
    let last = first;
    while (
      last + 1 < blocks.length &&
      blocks[last + 1]!.oldStart - blocks[last]!.oldEnd <= 2 * contextLines
    ) {
      last++;
    }
    hunks.push(hunkOf(oldLines, newLines, blocks.slice(first, last + 1)));
    first = last + 1;
  }
  return hunks;
}

function hunkOf(
  oldLines: readonly string[],
  newLines: readonly string[],
  blocks: readonly Block[],
): Hunk {
  const head = blocks[0]!;
  const tail = blocks[blocks.length - 1]!;
  const leading = Math.min(contextLines, head.oldStart);
  const trailing = Math.min(contextLines, oldLines.length - tail.oldEnd);
  const lines: DiffLine[] = [];
  let oldCount = 0;
  let newCount = 0;
  const push = (kind: DiffLine["kind"], text: string) => {
    lines.push(line(kind, text));
    if (kind !== "added") oldCount++;
    if (kind !== "removed") newCount++;
  };
  const context = (from: number, to: number) => {
    for (let at = from; at < to; at++) push("context", oldLines[at]!);
  };
  context(head.oldStart - leading, head.oldStart);
  blocks.forEach((block, index) => {
    const before = blocks[index - 1];
    if (before) context(before.oldEnd, block.oldStart);
    for (let at = block.oldStart; at < block.oldEnd; at++) push("removed", oldLines[at]!);
    for (let at = block.newStart; at < block.newEnd; at++) push("added", newLines[at]!);
  });
  context(tail.oldEnd, tail.oldEnd + trailing);
  const oldFirst = head.oldStart - leading;
  const newFirst = head.newStart - leading;
  return {
    oldStart: oldCount === 0 ? oldFirst : oldFirst + 1,
    newStart: newCount === 0 ? newFirst : newFirst + 1,
    lines,
  };
}

function line(kind: DiffLine["kind"], text: string): DiffLine {
  return { kind, text: ownString(cutString(text)) };
}

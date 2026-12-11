import type { DiffLine, Hunk } from "@whaleshark/protocol";

const contextLines = 3;
const maxTableCells = 4_000_000;

/** The lines of a text, without their line breaks and without the empty line after a final one. */
export function linesOf(text: string): string[] {
  if (text === "") return [];
  return (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");
}

function lineChanges(before: readonly string[], after: readonly string[]): DiffLine[] {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let endBefore = before.length;
  let endAfter = after.length;
  while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) {
    endBefore--;
    endAfter--;
  }
  const head: DiffLine[] = before
    .slice(0, start)
    .map((text) => ({ kind: "context", text }) as const);
  const tail: DiffLine[] = before
    .slice(endBefore)
    .map((text) => ({ kind: "context", text }) as const);
  const middle = middleChanges(before.slice(start, endBefore), after.slice(start, endAfter));
  return [...head, ...middle, ...tail];
}

function middleChanges(before: readonly string[], after: readonly string[]): DiffLine[] {
  const removedAll = before.map((text) => ({ kind: "removed", text }) as const);
  const addedAll = after.map((text) => ({ kind: "added", text }) as const);
  if (before.length === 0 || after.length === 0) return [...removedAll, ...addedAll];
  if ((before.length + 1) * (after.length + 1) > maxTableCells) return [...removedAll, ...addedAll];
  const width = after.length + 1;
  const longest = new Uint32Array((before.length + 1) * width);
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      longest[i * width + j] =
        before[i] === after[j]
          ? longest[(i + 1) * width + j + 1]! + 1
          : Math.max(longest[(i + 1) * width + j]!, longest[i * width + j + 1]!);
    }
  }
  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < before.length && j < after.length) {
    if (before[i] === after[j]) {
      lines.push({ kind: "context", text: before[i]! });
      i++;
      j++;
    } else if (longest[(i + 1) * width + j]! >= longest[i * width + j + 1]!) {
      lines.push({ kind: "removed", text: before[i++]! });
    } else {
      lines.push({ kind: "added", text: after[j++]! });
    }
  }
  while (i < before.length) lines.push({ kind: "removed", text: before[i++]! });
  while (j < after.length) lines.push({ kind: "added", text: after[j++]! });
  return lines;
}

/**
  The hunks that turn one text into another, with three lines of context as Git draws them.
  Empty when the texts hold the same lines.
*/
export function hunksBetween(before: string, after: string): Hunk[] {
  const lines = lineChanges(linesOf(before), linesOf(after));
  const oldBefore: number[] = [];
  const newBefore: number[] = [];
  let oldSeen = 0;
  let newSeen = 0;
  for (const line of lines) {
    oldBefore.push(oldSeen);
    newBefore.push(newSeen);
    if (line.kind !== "added") oldSeen++;
    if (line.kind !== "removed") newSeen++;
  }
  const ranges: { start: number; end: number }[] = [];
  lines.forEach((line, index) => {
    if (line.kind === "context") return;
    const start = Math.max(0, index - contextLines);
    const end = Math.min(lines.length, index + contextLines + 1);
    const last = ranges.at(-1);
    if (last && start <= last.end) last.end = end;
    else ranges.push({ start, end });
  });
  return ranges.map(({ start, end }) => {
    const slice = lines.slice(start, end);
    const oldCount = slice.filter((line) => line.kind !== "added").length;
    const newCount = slice.filter((line) => line.kind !== "removed").length;
    return {
      oldStart: oldBefore[start]! + (oldCount === 0 ? 0 : 1),
      newStart: newBefore[start]! + (newCount === 0 ? 0 : 1),
      lines: slice,
    };
  });
}

export function countLines(hunks: readonly Hunk[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.kind === "added") added++;
      else if (line.kind === "removed") removed++;
    }
  }
  return { added, removed };
}

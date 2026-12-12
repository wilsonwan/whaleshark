import type { DiffLine, Hunk } from "@whaleshark/protocol";

const maxBytes = 1024 * 1024;
const maxChanges = 10000;
const context = 3;

function diffLine(kind: DiffLine["kind"], text: string): DiffLine {
  return { kind, text: Buffer.from(text, "utf16le").toString("utf16le") };
}

function lines(text: string): string[] {
  if (!text) return [];
  return text.replace(/\r?\n$/, "").split(/\r?\n/);
}

export function piHunks(before: string, after: string, log: (line: string) => void): Hunk[] {
  if (Buffer.byteLength(before) > maxBytes || Buffer.byteLength(after) > maxBytes) {
    log("Pi edit omitted because a replacement text exceeds 1 MiB");
    return [];
  }
  const old = lines(before);
  const next = lines(after);
  let left = 0;
  let right = 0;
  let count = 0;
  const hunks: Hunk[] = [];
  let hunk: Hunk | undefined;
  let unchanged = 0;

  function change(kind: DiffLine["kind"], text: string) {
    if (!hunk || unchanged > 2 * context) {
      if (hunk)
        for (const line of old.slice(left - unchanged, left - unchanged + context))
          hunk.lines.push(diffLine("context", line));
      const length = Math.min(context, unchanged);
      hunk = { oldStart: left - length + 1, newStart: right - length + 1, lines: [] };
      hunks.push(hunk);
      unchanged = length;
    }
    for (let i = unchanged; i > 0; i--) {
      hunk.lines.push(diffLine("context", old[left - i]!));
    }
    unchanged = 0;
    hunk.lines.push(diffLine(kind, text));
    count++;
  }

  while (left < old.length && old[left] === next[right]) {
    left++;
    right++;
  }
  unchanged = left;
  let oldEnd = old.length;
  let newEnd = next.length;
  while (oldEnd > left && newEnd > right && old[oldEnd - 1] === next[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  const positions = new Map<string, number[]>();
  for (let i = newEnd - 1; i >= right; i--) {
    const text = next[i]!;
    const list = positions.get(text);
    if (list) list.push(i);
    else positions.set(text, [i]);
  }
  while (left < oldEnd || right < newEnd) {
    if (left < oldEnd && right < newEnd && old[left] === next[right]) {
      left++;
      right++;
      unchanged++;
      continue;
    }
    if (count === maxChanges) {
      log("Pi edit omitted because more than 10,000 lines changed");
      return [];
    }
    const matches = left < oldEnd ? positions.get(old[left]!) : undefined;
    while (matches?.length && matches.at(-1)! < right) matches.pop();
    if (left < oldEnd && !matches?.length) {
      change("removed", old[left]!);
      left++;
    } else {
      change("added", next[right]!);
      right++;
    }
  }
  if (hunk)
    for (const text of old.slice(left, left + context)) hunk.lines.push(diffLine("context", text));
  return hunks;
}

import {
  dictationWord,
  maxMessageLength,
  maxPieceTextLength,
  wordListEntrySchema,
} from "@whaleshark/protocol";

export interface Span {
  start: number;
  end: number;
  original: string;
}

export const spanLimit = 200;

export function moveSpans(
  spans: readonly Span[],
  start: number,
  end: number,
  length: number,
  typed: boolean,
) {
  const delta = length - (end - start);
  const moved: Span[] = [];
  for (const span of spans) {
    if (span.end <= start) moved.push(span);
    else if (span.start >= end)
      moved.push({ ...span, start: span.start + delta, end: span.end + delta });
    else if (typed && start >= span.start && end <= span.end && span.end + delta > span.start)
      moved.push({ ...span, end: span.end + delta });
  }
  return moved;
}

export function editSpans(spans: readonly Span[], before: string, after: string) {
  if (!spans.length || before === after) return spans;
  let start = 0;
  while (start < before.length && before[start] === after[start]) start++;
  let oldEnd = before.length;
  let newEnd = after.length;
  while (oldEnd > start && newEnd > start && before[oldEnd - 1] === after[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  if (start === newEnd) {
    // A deletion between identical copies can match more than one range.
    let earliest = start;
    while (earliest > 0 && before[oldEnd - start + earliest - 1] === after[earliest - 1])
      earliest--;
    if (earliest < start)
      spans = spans.filter(
        (span) =>
          span.end <= earliest ||
          span.start >= oldEnd ||
          (span.start <= earliest && span.end >= oldEnd),
      );
  }
  if (start === oldEnd && /^[\p{L}\p{Nd}]+$/u.test(after.slice(start, newEnd))) {
    if (spans.some((span) => span.end === start) && /[\p{L}\p{Nd}]$/u.test(before.slice(0, start)))
      start--;
    else if (
      spans.some((span) => span.start === start) &&
      /^[\p{L}\p{Nd}]/u.test(before.slice(start))
    ) {
      oldEnd++;
      newEnd++;
    }
  }
  return moveSpans(spans, start, oldEnd, newEnd - start, true);
}

export interface Fix {
  heard: string;
  fixed: string;
}

function close(heard: string, fixed: string) {
  const letters = (text: string) => Array.from(text.toLowerCase().replace(/[^\p{L}\p{Nd}]/gu, ""));
  const a = letters(heard);
  const b = letters(fixed);
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (const x of a) {
    let diagonal = row[0]!;
    row[0] = diagonal + 1;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j]!;
      row[j] = Math.min(above + 1, row[j - 1]! + 1, diagonal + Number(x !== b[j - 1]));
      diagonal = above;
    }
  }
  return row[b.length]! * 2 <= Math.max(a.length, b.length);
}

// Word offsets are in NFC. Count decomposed units to recover the exact input at each boundary.
function typedSpelling(text: string, normalized: string, start: number, length: number) {
  const from = normalized.slice(0, start).normalize("NFD").length;
  const to = from + normalized.slice(start, start + length).normalize("NFD").length;
  let offset = 0,
    typed = "";
  for (const character of text) {
    if (offset >= to) break;
    if (offset >= from) typed += character;
    offset += character.normalize("NFD").length;
  }
  return typed;
}

function compare(original: string, edited: string, fixes: Fix[]) {
  const a = original.normalize("NFC").match(dictationWord) ?? [];
  const normalized = edited.normalize("NFC");
  const b = Array.from(normalized.matchAll(dictationWord));
  let i = 0,
    j = 0;
  while (i < a.length && a[i] === b[j]?.[0]) {
    i++;
    j++;
  }
  while (a.length > i && b.length > j && a.at(-1) === b.at(-1)?.[0]) {
    a.pop();
    b.pop();
  }
  if (i === a.length || j === b.length) return;

  // Align unchanged words within one bounded piece. Gaps between matches are replacements.
  const stride = b.length - j + 1;
  const offset = i;
  const cell = (x: number, y: number) => (x - offset) * stride + y - offset;
  const lcs = new Uint16Array((a.length - i + 1) * stride);
  for (let x = a.length - 1; x >= i; x--) {
    for (let y = b.length - 1; y >= j; y--) {
      lcs[cell(x, y)] =
        a[x] === b[y]![0]
          ? 1 + lcs[cell(x + 1, y + 1)]!
          : Math.max(lcs[cell(x + 1, y)]!, lcs[cell(x, y + 1)]!);
    }
  }
  while (i < a.length && j < b.length) {
    const left = i,
      right = j;
    while (i < a.length && j < b.length && a[i] !== b[j]![0]) {
      if (lcs[cell(i + 1, j)]! >= lcs[cell(i, j + 1)]!) i++;
      else j++;
    }
    if (i === a.length || j === b.length) {
      i = a.length;
      j = b.length;
    }
    if (i > left && i - left <= 3 && j > right && j - right <= 3) {
      const heard = a.slice(left, i).join(" ");
      const last = b[j - 1]!;
      const fixed = normalized.slice(b[right]!.index, last.index + last[0].length);
      const result = wordListEntrySchema.safeParse({ term: fixed, heardAs: [] });
      if (
        result.success &&
        result.data.term !== heard &&
        (fixed.match(/\p{L}/gu)?.length ?? 0) >= 3 &&
        wordListEntrySchema.safeParse({ term: heard, heardAs: [] }).success &&
        close(heard, result.data.term)
      )
        fixes.push({
          heard,
          fixed:
            normalized === edited
              ? fixed
              : typedSpelling(edited, normalized, b[right]!.index, fixed.length),
        });
    }
    i++;
    j++;
  }
}

export function corrections(text: string, spans: readonly Span[]) {
  const fixes: Fix[] = [];
  if (!spans.length || Array.from(text).length > maxMessageLength) return fixes;
  for (const { start, end, original } of spans) {
    const edited = text.slice(start, end);
    if (edited !== original && Array.from(edited).length <= maxPieceTextLength)
      compare(original, edited, fixes);
  }
  return fixes;
}

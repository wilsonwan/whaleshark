import type { Hunk } from "./model";

/** From the first character to the one after the last, both counted from 0 in UTF-16 units. */
export type Range = readonly [start: number, end: number];

/** Longer lines are compared by their start and their end alone. */
const mostCompared = 120;
const longestLine = 2000;
/** The part of the longer line that both must share before single words are worth showing. */
const leastShared = 0.3;

const word = /[\p{L}\p{N}\p{M}_]/u;
const blank = /[ \t]/;
const operator = /[-=<>!&|+*/%^~?:]/;
/** Marks, joiners and skin tones belong to the character before them. */
const joining = /[\p{M}\p{Emoji_Modifier}\u200d]/u;

type Kind = "word" | "blank" | "operator" | "other";
interface Piece {
  text: string;
  start: number;
  kind: Kind;
}

function kindOf(char: string): Kind {
  if (word.test(char)) return "word";
  if (blank.test(char)) return "blank";
  return operator.test(char) ? "operator" : "other";
}

function pieces(line: string): Piece[] {
  const found: Piece[] = [];
  let start = 0;
  let joins = false;
  for (const char of line) {
    const last = found.at(-1);
    const kind = kindOf(char);
    if (last && (joins || joining.test(char) || (kind !== "other" && kind === last.kind)))
      last.text += char;
    else found.push({ text: char, start, kind });
    joins = char === "\u200d";
    start += char.length;
  }
  return found;
}

/** Marks in both lists the pieces of the longest run of pieces that they share, in order. */
function matchBetween(old: readonly Piece[], next: readonly Piece[]) {
  const kept = { old: new Set<Piece>(), next: new Set<Piece>() };
  if (old.length > mostCompared || next.length > mostCompared) return kept;
  const width = next.length + 1;
  const lengths = new Uint8Array((old.length + 1) * width);
  for (let a = old.length - 1; a >= 0; a--)
    for (let b = next.length - 1; b >= 0; b--)
      lengths[a * width + b] =
        old[a]!.text === next[b]!.text
          ? lengths[(a + 1) * width + b + 1]! + 1
          : Math.max(lengths[(a + 1) * width + b]!, lengths[a * width + b + 1]!);
  let a = 0;
  let b = 0;
  while (a < old.length && b < next.length) {
    if (old[a]!.text === next[b]!.text) {
      kept.old.add(old[a++]!);
      kept.next.add(next[b++]!);
    } else if (lengths[(a + 1) * width + b]! >= lengths[a * width + b + 1]!) a++;
    else b++;
  }
  return kept;
}

/** The pieces that are not kept, as ranges. Those with only blanks between them are one. */
function rangesOf(all: readonly Piece[], isKept: (piece: Piece, index: number) => boolean) {
  const ranges: [number, number][] = [];
  let blanksOnly = false;
  for (const [index, piece] of all.entries()) {
    const end = piece.start + piece.text.length;
    if (isKept(piece, index)) {
      blanksOnly &&= piece.kind === "blank";
      continue;
    }
    const last = ranges.at(-1);
    if (last && blanksOnly) last[1] = end;
    else ranges.push([piece.start, end]);
    blanksOnly = true;
  }
  return ranges;
}

const inked = (all: readonly Piece[]) =>
  all.reduce((sum, piece) => sum + (piece.kind === "blank" ? 0 : piece.text.length), 0);

/**
 * What changed between a removed line and the added one in its place. Null when the lines share too
 * little, or are too long, for single words to say anything. The phone app does the same, and
 * `changed-words-cases.json` holds both to it.
 */
export function changedWords(
  oldLine: string,
  newLine: string,
): { old: readonly Range[]; next: readonly Range[] } | null {
  if (oldLine === newLine || Math.max(oldLine.length, newLine.length) > longestLine) return null;
  const old = pieces(oldLine);
  const next = pieces(newLine);
  const shorter = Math.min(old.length, next.length);
  let head = 0;
  while (head < shorter && old[head]!.text === next[head]!.text) head++;
  let tail = 0;
  while (tail < shorter - head && old.at(-1 - tail)!.text === next.at(-1 - tail)!.text) tail++;
  const between = matchBetween(
    old.slice(head, old.length - tail),
    next.slice(head, next.length - tail),
  );
  const isKept =
    (all: readonly Piece[], matched: ReadonlySet<Piece>) => (piece: Piece, index: number) =>
      index < head || index >= all.length - tail || matched.has(piece);
  const shared = inked(old.filter(isKept(old, between.old)));
  if (shared === 0 || shared < Math.max(inked(old), inked(next)) * leastShared) return null;
  return {
    old: rangesOf(old, isKept(old, between.old)),
    next: rangesOf(next, isKept(next, between.next)),
  };
}

const none: readonly Range[] = [];

/** Which line stands in place of which: the first added after a run of removed ones for its first. */
function partners(hunk: Hunk): Map<number, number> {
  const pairs = new Map<number, number>();
  const { lines } = hunk;
  let at = 0;
  while (at < lines.length) {
    const removed = at;
    while (lines[at]?.kind === "removed") at++;
    const added = at;
    while (lines[at]?.kind === "added") at++;
    const both = Math.min(added - removed, at - added);
    for (let index = 0; index < both; index++) {
      pairs.set(removed + index, added + index);
      pairs.set(added + index, removed + index);
    }
    if (at === removed) at++;
  }
  return pairs;
}

const known = new WeakMap<Hunk, (row: number) => readonly Range[]>();

/** The changed words of the lines of a hunk, each worked out when it is first asked for. */
export function wordsIn(hunk: Hunk): (row: number) => readonly Range[] {
  const before = known.get(hunk);
  if (before) return before;
  const pairs = partners(hunk);
  const found = new Map<number, readonly Range[]>();
  const read = (row: number) => {
    const partner = pairs.get(row);
    if (partner === undefined) return none;
    if (!found.has(row)) {
      const [old, next] = row < partner ? [row, partner] : [partner, row];
      const words = changedWords(hunk.lines[old]!.text, hunk.lines[next]!.text);
      found.set(old, words?.old ?? none);
      found.set(next, words?.next ?? none);
    }
    return found.get(row)!;
  };
  known.set(hunk, read);
  return read;
}

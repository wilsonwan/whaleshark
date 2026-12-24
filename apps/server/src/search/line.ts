import { maxFoundLineLength, maxFoundPieces, type FoundPiece } from "@whaleshark/protocol";
import { placesOf, wordsOf, type Phrase, type Range } from "./words.ts";

const before = 24;
const lineLength = 200;
const maxWordCut = 16;

/** The start of the stretch that holds the most phrases, the earliest of those. */
function bestStart(found: readonly (Range & { phrase: number })[]): Range {
  let best = found[0]!;
  let most = 0;
  found.forEach((first, index) => {
    const held = new Set<number>();
    for (const place of found.slice(index, index + maxFoundPieces)) {
      if (place.end > first.start + lineLength - before) break;
      held.add(place.phrase);
    }
    if (held.size <= most) return;
    most = held.size;
    best = first;
  });
  return best;
}

function startAtWord(text: string, wanted: number, limit: number): number {
  if (wanted <= 0) return 0;
  const space = /\s/u.exec(text.slice(wanted, Math.min(limit, wanted + maxWordCut)));
  const start = space ? wanted + space.index + 1 : wanted;
  return /[\uDC00-\uDFFF]/u.test(text.charAt(start)) ? start + 1 : start;
}

function plain(text: string): string {
  return text
    .replace(/\p{Cs}/gu, "\uFFFD")
    .replace(/\p{Bidi_Control}/gu, "")
    .replace(/[*`]+/gu, "")
    .replace(/(^|\n)\s*#{1,6}\s/gu, "$1")
    .replace(/[\p{Cc}\s]+/gu, " ");
}

function merged(places: Range[]): Range[] {
  const sorted = places.sort((a, b) => a.start - b.start || a.end - b.end);
  const ranges: Range[] = [];
  for (const place of sorted) {
    const last = ranges.at(-1);
    if (last && place.start <= last.end) last.end = Math.max(last.end, place.end);
    else ranges.push({ ...place });
  }
  return ranges;
}

/**
 * One line of plain text around the phrases, with what was found marked. Undefined when the text
 * does not hold every phrase.
 */
export function lineAround(written: string, phrases: readonly Phrase[]): FoundPiece[] | undefined {
  const text = written.normalize("NFC");
  const words = wordsOf(text);
  const found = phrases.flatMap((phrase, index) => {
    const places = placesOf(text, words, phrase);
    return places.map((place) => ({ ...place, phrase: index }));
  });
  if (new Set(found.map(({ phrase }) => phrase)).size < phrases.length || !found.length) return;
  found.sort((a, b) => a.start - b.start || a.end - b.end);
  const first = bestStart(found);
  const start = startAtWord(text, first.start - before, first.start);
  let end = Math.min(text.length, start + lineLength);
  if (/[\uD800-\uDBFF]/u.test(text.charAt(end - 1))) end--;
  const marks = merged(
    found
      .filter((place) => place.start >= start && place.start < end)
      .map((place) => ({ start: place.start, end: Math.min(place.end, end) })),
  ).slice(0, Math.floor((maxFoundPieces - 1) / 2));

  const pieces: FoundPiece[] = [];
  let spaced = true;
  const add = (raw: string, isFound: boolean) => {
    let piece = plain(raw);
    if (spaced) piece = piece.trimStart();
    if (!piece) return;
    spaced = piece.endsWith(" ");
    pieces.push({ text: piece, found: isFound });
  };
  let at = start;
  for (const mark of marks) {
    add(text.slice(at, mark.start), false);
    add(text.slice(mark.start, mark.end), true);
    at = mark.end;
  }
  add(text.slice(at, end), false);
  if (!pieces.length) return;
  if (start > 0) {
    if (pieces[0]!.found) pieces.unshift({ text: "…", found: false });
    else pieces[0]!.text = `…${pieces[0]!.text}`;
  }
  const last = pieces.at(-1)!;
  if (end < text.length) {
    if (last.found) pieces.push({ text: "…", found: false });
    else last.text = `${last.text.trimEnd()}…`;
  } else if (!last.found) {
    last.text = last.text.trimEnd();
    if (!last.text) pieces.pop();
  }
  const length = pieces.reduce((sum, piece) => sum + piece.text.length, 0);
  return length <= maxFoundLineLength ? pieces : undefined;
}

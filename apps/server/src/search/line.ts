import { maxFoundLineLength, maxFoundPieces, type FoundPiece } from "@whaleshark/protocol";
import { placesOf, wordsOf, type Phrase, type Range } from "./words.ts";

const before = 24;
const lineLength = 200;
const maxWordCut = 16;
const maxExcerpt = maxFoundLineLength - 2;

/** Prefer the stretch with the most quoted phrases, then the most distinct matches. */
function bestStretch(
  found: readonly (Range & { phrase: number })[],
  phrases: readonly Phrase[],
): Range {
  const width = phrases.some(({ exact }) => exact) ? maxExcerpt : lineLength - before;
  const firstMatch = found[0]!;
  let best = { start: firstMatch.start, end: Math.min(firstMatch.end, firstMatch.start + width) };
  let mostQuoted = 0;
  let most = 0;
  found.forEach((first, index) => {
    const held = new Set<number>();
    let quoted = 0;
    let end = first.end;
    for (const place of found.slice(index, index + maxFoundPieces)) {
      if (place.end > first.start + width) break;
      if (held.has(place.phrase)) continue;
      held.add(place.phrase);
      if (phrases[place.phrase]!.exact) quoted++;
      end = Math.max(end, place.end);
    }
    if (quoted < mostQuoted || (quoted === mostQuoted && held.size <= most)) return;
    mostQuoted = quoted;
    most = held.size;
    best = { start: first.start, end };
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

interface Mark extends Range {
  exact: boolean;
}

function marksOf(places: Mark[]): Mark[] {
  const marks: Mark[] = [];
  for (const place of places) {
    const last = marks.at(-1);
    if (last && place.start <= last.end) {
      last.end = Math.max(last.end, place.end);
      last.exact ||= place.exact;
    } else marks.push(place);
  }
  const limit = Math.floor((maxFoundPieces - 1) / 2);
  if (marks.length <= limit) return marks;
  return marks
    .sort((a, b) => Number(b.exact) - Number(a.exact))
    .slice(0, limit)
    .sort((a, b) => a.start - b.start);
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
  const stretch = bestStretch(found, phrases);
  const wanted = Math.max(stretch.start - before, stretch.end - maxExcerpt);
  const start = startAtWord(text, wanted, stretch.start);
  let end = Math.min(text.length, Math.max(start + lineLength, stretch.end));
  if (/[\uD800-\uDBFF]/u.test(text.charAt(end - 1))) end--;
  const marks = marksOf(
    found
      .filter((place) => place.start >= start && place.start < end)
      .map((place) => ({
        start: place.start,
        end: Math.min(place.end, end),
        exact: phrases[place.phrase]!.exact,
      })),
  );

  const pieces: FoundPiece[] = [];
  let spaced = true;
  const add = (raw: string, isFound: boolean) => {
    let piece = plain(raw);
    if (spaced) piece = piece.trimStart();
    if (!piece) return;
    spaced = piece.endsWith(" ");
    pieces.push({ text: piece, found: isFound });
  };
  const compact = marks.some((mark) => mark.exact);
  let at = start;
  for (const mark of marks) {
    const gap = compact && at > start && mark.start - at > before;
    add(gap ? " … " : text.slice(at, mark.start), false);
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

export interface Piece {
  start: number;
  end: number;
}

/** A piece longer than this, in UTF-16 code units, is cut at a pause or a space. */
export const longPiece = 400;
/** The first piece is cut at its first pause after `firstPause` when it is longer than this. */
export const longFirstPiece = 160;
const firstPause = 40;

const abbreviations = new Set(["e.g", "i.e", "mr", "mrs", "ms", "dr", "vs", "st", "no"]);
const sentenceEnd = /[.!?…]+["'”’)\]]*(?=\s)/g;

function trimmed(text: string, start: number, end: number): Piece | undefined {
  while (start < end && /\s/.test(text[start]!)) start++;
  while (end > start && /\s/.test(text[end - 1]!)) end--;
  return start < end ? { start, end } : undefined;
}

function sentences(text: string, start: number, end: number): Piece[] {
  const line = text.slice(start, end);
  const found: Piece[] = [];
  let from = 0;
  for (const match of line.matchAll(sentenceEnd)) {
    const stop = match.index + match[0].length;
    const word = /([\p{L}.]+)$/u.exec(line.slice(from, match.index))?.[1]?.toLowerCase() ?? "";
    if (match[0].startsWith(".") && abbreviations.has(word)) continue;
    const piece = trimmed(text, start + from, start + stop);
    if (piece) found.push(piece);
    from = stop;
  }
  const last = trimmed(text, start + from, end);
  if (last) found.push(last);
  return found;
}

/** Where to cut a piece longer than `limit`: after a pause, else at a space, else at the limit. */
function cutAt(text: string, piece: Piece, limit: number): number {
  const window = text.slice(piece.start, piece.start + limit);
  const pause = Math.max(
    window.lastIndexOf(", "),
    window.lastIndexOf("; "),
    window.lastIndexOf(" \u2014 "),
  );
  if (pause > 0) return piece.start + pause + 1;
  const space = window.lastIndexOf(" ");
  return piece.start + (space > 0 ? space : limit);
}

function shortened(text: string, piece: Piece, longest: number): Piece[] {
  const out: Piece[] = [];
  let rest: Piece | undefined = piece;
  while (rest && rest.end - rest.start > longest) {
    const cut = cutAt(text, rest, longest);
    const head = trimmed(text, rest.start, cut);
    if (head) out.push(head);
    rest = trimmed(text, cut, rest.end);
  }
  if (rest) out.push(rest);
  return out;
}

function quickFirst(text: string, piece: Piece): Piece[] {
  if (piece.end - piece.start <= longFirstPiece) return [piece];
  const window = text.slice(piece.start + firstPause, piece.end);
  const pause = window.search(/[,;:] /);
  if (pause < 0) return [piece];
  const cut = piece.start + firstPause + pause + 1;
  return [trimmed(text, piece.start, cut), trimmed(text, cut, piece.end)].filter(
    (part): part is Piece => part !== undefined,
  );
}

/**
 * The text cut into sentences, in order, none crossing a line break, each at most `longest`
 * long, the first short enough to be made quickly. Offsets are in UTF-16 code units.
 */
export function piecesOf(text: string, longest = longPiece): Piece[] {
  const pieces: Piece[] = [];
  let start = 0;
  for (const line of text.split("\n")) {
    for (const sentence of sentences(text, start, start + line.length))
      pieces.push(...shortened(text, sentence, longest));
    start += line.length + 1;
  }
  const [first, ...rest] = pieces;
  return first ? [...quickFirst(text, first), ...rest] : [];
}

/**
 * The same pieces with neighbours of one line put together up to `longest`, so that a voice asked
 * over the network gets fewer requests. The first stays as it is, to be heard early.
 */
export function joined(text: string, pieces: readonly Piece[], longest: number): Piece[] {
  const out: Piece[] = [];
  for (const piece of pieces) {
    const last = out.at(-1);
    if (
      out.length > 1 &&
      last &&
      piece.end - last.start <= longest &&
      !text.slice(last.end, piece.start).includes("\n")
    )
      last.end = piece.end;
    else out.push({ ...piece });
  }
  return out;
}

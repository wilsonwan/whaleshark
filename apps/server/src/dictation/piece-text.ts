import { maxPieceTextLength } from "@whaleshark/protocol";

/** Cuts `text` to `max` characters, counted as code points. */
export function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  let cut = "";
  let count = 0;
  for (const character of text) {
    if (count === max) break;
    cut += character;
    count++;
  }
  return cut;
}

/**
 * The text of a piece, from the engine's text: spaces at both ends trimmed, every run of white
 * space joined into one space, and cut at 4,000 characters. It is empty when the piece has no
 * text, and then no event is sent and the piece has no number.
 */
export function pieceText(text: string, correct?: (text: string) => string): string {
  const joined = text.replace(/\s+/gu, " ").trim();
  return cutText(correct ? correct(joined) : joined, maxPieceTextLength);
}

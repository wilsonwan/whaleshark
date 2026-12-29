import type { ReactNode } from "react";
import { Revealed } from "./Revealed";

const accents = /[\u0300-\u036f]/g;

/** The text as a search compares it: without regard to case and accents. */
export const fold = (text: string) => text.normalize("NFD").replace(accents, "").toLowerCase();

const none: readonly string[] = [];

interface Piece {
  text: string;
  found: boolean;
}

/** Cuts the text where the words begin and end in it. */
export function piecesOf(text: string, words: readonly string[]): Piece[] {
  let folded = "";
  const letters = Array.from(text, (letter) => {
    const start = folded.length;
    folded += fold(letter);
    return { letter, start, end: folded.length };
  });
  const isFound = Array.from({ length: folded.length }, () => false);
  for (const word of new Set(words.map(fold))) {
    if (!word) continue;
    for (let at = folded.indexOf(word); at >= 0; at = folded.indexOf(word, at + 1))
      isFound.fill(true, at, at + word.length);
  }
  const pieces: Piece[] = [];
  for (const { letter, start, end } of letters) {
    const last = pieces.at(-1);
    const found = start === end ? !!last?.found : isFound.slice(start, end).includes(true);
    if (last?.found === found) last.text += letter;
    else pieces.push({ text: letter, found });
  }
  return pieces;
}

/**
  A name with the words that found it in heavier letters. With `raw`, hidden characters are left as
  they are instead of drawn as marks.
*/
export function FoundName({
  text,
  words = none,
  raw = false,
}: {
  text: string;
  words?: readonly string[] | undefined;
  raw?: boolean;
}): ReactNode {
  return (
    <bdi>
      {piecesOf(text, words).map((piece, index) => {
        const shown = raw ? piece.text : <Revealed key={index} text={piece.text} />;
        return piece.found ? (
          <b key={index} className="font-semibold">
            {shown}
          </b>
        ) : (
          shown
        );
      })}
    </bdi>
  );
}

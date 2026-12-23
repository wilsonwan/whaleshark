import type { Active } from "./dictate";
import type { Insertion } from "./drafts";

/** A text with words in it that may still change. */
export interface LiveText {
  before: string;
  /** Words the model will not change any more, before they are written. */
  settled: string;
  tentative: string;
  after: string;
}

const joinsBefore = /^[\s\p{P}]/u;

function placeOf(
  { written, selection }: Pick<Active, "written" | "selection">,
  text: string,
  insertion: Insertion | undefined,
) {
  if (written && insertion) return { start: insertion.caret, end: insertion.caret };
  if (!written && text === selection.text) return selection;
  return { start: text.length, end: text.length };
}

/** The text with the live words of its dictation at the place they will be written. */
export function liveTextOf({
  text,
  insertion,
  dictation,
}: {
  text: string;
  insertion?: Insertion;
  dictation?: { kind: string } | Active;
}): LiveText | undefined {
  if (!dictation || !("preview" in dictation) || !dictation.preview) return undefined;
  const settled = dictation.preview.committed.replace(/\p{Cc}/gu, " ");
  const tentative = dictation.preview.tentative.replace(/\p{Cc}/gu, " ");
  const words = settled + tentative;
  if (!words.trim()) return undefined;
  const { start, end } = placeOf(dictation, text, insertion);
  const before = text.slice(0, start);
  const after = text.slice(end);
  const spaceBefore = before && !/\s$/u.test(before) && !joinsBefore.test(words) ? " " : "";
  const spaceAfter = after && !joinsBefore.test(after) && !/\s$/u.test(words) ? " " : "";
  return { before: before + spaceBefore, settled, tentative, after: spaceAfter + after };
}

export const wholeText = ({ before, settled, tentative, after }: LiveText) =>
  before + settled + tentative + after;

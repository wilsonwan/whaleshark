import { spokenUnits, type SpokenUnit } from "../read-aloud/speech";

export type ReadLength = "full" | "first";

/** About how many characters the first part of an answer holds when only that is read. */
export const firstPartLength = 300;
export const restOnScreen = "The rest is on screen.";

/**
  What the conversation reads of an answer: its words without code blocks or tables, all of them
  or only the first part. A first part ends after the stretch that passes `firstPartLength`, and
  says that the rest is on screen.
*/
export function answerUnits(markdown: string, length: ReadLength): SpokenUnit[] {
  const units = spokenUnits(markdown, true, true);
  if (length === "full") return units;
  const kept: SpokenUnit[] = [];
  let total = 0;
  for (const unit of units) {
    if (total >= firstPartLength) break;
    kept.push(unit);
    total += unit.text.length;
  }
  return kept.length < units.length ? [...kept, { text: restOnScreen, leaf: -1 }] : kept;
}

import { spokenUnits, type SpokenUnit } from "../read-aloud";

export type ReadLength = "full" | "first";

/** About how many characters the first part of an answer holds when only that is read. */
export const firstPartLength = 300;
export const restOnScreen = "The rest is on screen.";

function firstPartEnd(text: string, target: number): number {
  if (text.length <= target) return text.length;
  const limit = target + 100;
  const window = text.slice(target - 1, limit + 1);
  const sentence = window.search(/[.!?] /);
  if (sentence >= 0) return target + sentence;
  if (text.length <= limit) return text.length;
  const space = window.indexOf(" ", 1);
  if (space >= 0) return target - 1 + space;
  return text.codePointAt(target - 1)! > 0xffff ? target - 1 : target;
}

/** The words to read, without code blocks or tables, followed by a notice if shortened. */
export function answerUnits(markdown: string, length: ReadLength): SpokenUnit[] {
  const units = spokenUnits(markdown, true, true);
  if (length === "full") return units;
  const kept: SpokenUnit[] = [];
  let remaining = firstPartLength;
  for (const unit of units) {
    if (remaining <= 0) break;
    const end = firstPartEnd(unit.text, remaining);
    if (end < unit.text.length) {
      if (end > 0) kept.push({ ...unit, text: unit.text.slice(0, end) });
      return [...kept, { text: restOnScreen, leaf: -1 }];
    }
    kept.push(unit);
    remaining -= unit.text.length + 1;
  }
  return kept.length < units.length ? [...kept, { text: restOnScreen, leaf: -1 }] : kept;
}

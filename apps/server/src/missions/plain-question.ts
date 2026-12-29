import { cutString } from "../item-size.ts";

const marker = /^\s*(?:[-*+•]|\d{1,3}[.)]|\(?\p{L}[.)]|\(\d{1,3}\))\s+\S/u;
const closingMarks = /[\s*_`"'”’»“)\]}>」』）】]+$/u;
/** The address of a link has its question mark behind a path, where a sentence has a word. */
const endsWithLink = /\p{L}:\/\/[^\s/?？؟]+\/[^\s()<>]*\?$/u;
const fenceLine = /^\s*(`{3,}|~{3,})/u;

const isBlank = (line: string) => line.trim() === "";
const isIndented = (line: string) => /^(?: {2}|\t)/u.test(line);
const isIndentedCode = (line: string) => /^(?: {4}|\t)/u.test(line);

function asks(line: string): boolean {
  const words = line.replace(closingMarks, "");
  return /[?？؟]$/u.test(words) && !endsWithLink.test(words);
}

/** Which lines are a code block, with its fences. */
function codeLines(lines: readonly string[]): boolean[] {
  let fence: string | undefined;
  return lines.map((line) => {
    const mark = fenceLine.exec(line)?.[1];
    if (fence === undefined) {
      fence = mark;
      return mark !== undefined;
    }
    if (mark?.startsWith(fence) && line.trim() === mark) fence = undefined;
    return true;
  });
}

/** Where the list begins that the lines end with, or undefined when they end with none. */
function listStart(lines: readonly string[]): number | undefined {
  let start: number | undefined;
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index]!;
    if (marker.test(line)) start = index;
    else if (!isBlank(line) && !isIndented(line)) break;
  }
  return start;
}

/**
 * The question that a message ends with, with the list that belongs to it, or undefined when it
 * ends with none.
 */
export function plainQuestion(message: string): string | undefined {
  const lines = message.trimEnd().split(/\r?\n/u);
  const code = codeLines(lines);
  if (code.at(-1)) return undefined;
  const list = listStart(lines);
  let last = lines.length - 1;
  if (list !== undefined) {
    let before = list - 1;
    while (before >= 0 && isBlank(lines[before]!)) before--;
    if (before >= 0 && !code[before] && asks(lines[before]!)) last = before;
    else if (asks(lines[last]!)) last = list;
    else return undefined;
  } else if (!asks(lines[last]!) || isIndentedCode(lines[last]!)) return undefined;
  let first = last;
  while (first > 0) {
    const line = lines[first - 1]!;
    if (isBlank(line) || code[first - 1] || marker.test(line) || /^\s*#/u.test(line)) break;
    first--;
  }
  return lines.slice(first).join("\n").trim();
}

/** The question within a limit. What comes before the question itself goes first. */
export function shortQuestion(question: string, max: number): string {
  let rest = question;
  while (Array.from(rest).length > max) {
    const end = /(?<=[.!:;…])\s+|(?<=[。！])|\n/u.exec(rest);
    const later = end && rest.slice(end.index + end[0].length);
    if (!later || later === rest || !/[?？؟]/u.test(later)) break;
    rest = later;
  }
  return cutString(rest, max);
}

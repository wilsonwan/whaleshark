import { dictationWord, maxPieceTextLength } from "@whaleshark/protocol";
import { prefix } from "../session-title.ts";
import { preferredSpellings } from "./preferred-spellings.ts";

export type Discard =
  | "too_long"
  | "invalid"
  | "empty"
  | "reply"
  | "adds_words"
  | "removes_words"
  | "number"
  | "negation"
  | "not_a_term";
export type Revision = { revised: string } | "unchanged" | Discard;

const openers = [
  "sure",
  "certainly",
  "of course",
  "okay",
  "ok,",
  "here is",
  "here's",
  "here are",
  "i've",
  "i have",
  "i'll",
  "i can",
  "corrected",
  "the corrected",
  "as requested",
  "note:",
];
const numbers = new Set(
  [
    "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen",
    "fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety",
    "hundred thousand million billion trillion first second third fourth fifth sixth seventh eighth ninth tenth half dozen",
  ]
    .join(" ")
    .split(" "),
);
const negations = new Set(
  "not no never none nothing nobody nowhere neither nor without cannot".split(" "),
);
const wrappers = [
  ['"', '"'],
  ["'", "'"],
  ["“", "”"],
  ["‘", "’"],
  ["`", "`"],
];
const lineBreak = /[\r\n\u2028\u2029]/u;

export function boundedAnswer(raw: string): string | undefined {
  const answer = prefix(raw, 8001);
  return Array.from(answer).length > 8000 ? undefined : answer;
}

function unwrap(text: string, answer: string) {
  const value = answer.trim();
  const fence = /^```[\w-]*[ \t]*\r?\n([\s\S]*?)\r?\n```$/u.exec(value);
  if (fence) return fence[1].trim();
  for (const [open, close] of wrappers) {
    const wrapped = (part: string) =>
      part.length >= 2 && part.startsWith(open) && part.endsWith(close);
    if (wrapped(value) && (!wrapped(text) || wrapped(value.slice(1, -1).trim())))
      return value.slice(1, -1).trim();
  }
  return value;
}

const tokenPattern = new RegExp(`(${dictationWord.source})|\\S`, "gu");

function tokens(text: string) {
  const parts = Array.from(text.matchAll(/[\p{L}\p{Nd}]+/gu));
  const numeric = (part?: RegExpExecArray) =>
    !!part && (numbers.has(part[0].toLowerCase()) || /\p{Nd}/u.test(part[0]));
  const numberAt = new Set<number>();
  const negationAt = new Set<number>();
  for (const [i, part] of parts.entries()) {
    const word = part[0].toLowerCase();
    if (numeric(part) || (word === "point" && numeric(parts[i - 1]) && numeric(parts[i + 1])))
      numberAt.add(part.index);
    if (negations.has(word)) negationAt.add(part.index);
    const previous = parts[i - 1];
    if (
      word === "t" &&
      previous &&
      /n$/iu.test(previous[0]) &&
      /^['’]$/u.test(text.slice(previous.index + previous[0].length, part.index))
    ) {
      negationAt.add(previous.index);
      negationAt.add(part.index);
    }
  }
  let i = 0;
  return Array.from(text.matchAll(tokenPattern), (match, index) => {
    const start = match.index;
    const end = start + match[0].length;
    let number = false;
    let negation = false;
    while (i < parts.length && parts[i].index < end) {
      const at = parts[i++].index;
      number ||= numberAt.has(at);
      negation ||= negationAt.has(at);
    }
    return { index, value: match[0], start, end, word: !!match[1], number, negation };
  });
}

type Token = ReturnType<typeof tokens>[number];

function lengths(a: Token[], b: Token[]) {
  const row = new Uint16Array(b.length + 1);
  for (const left of a) {
    let diagonal = 0;
    for (let j = 0; j < b.length; j++) {
      const above = row[j + 1];
      row[j + 1] = left.value === b[j].value ? diagonal + 1 : Math.max(above, row[j]);
      diagonal = above;
    }
  }
  return row;
}

function split(a: Token[], b: Token[], middle: number) {
  const left = lengths(a.slice(0, middle), b);
  const right = lengths(a.slice(middle).reverse(), b.toReversed());
  let best = -1;
  let at = 0;
  for (let j = 0; j <= b.length; j++) {
    const score = left[j] + right[b.length - j];
    if (score > best) {
      best = score;
      at = j;
    }
  }
  return at;
}

function align(a: Token[], b: Token[], match: (left: Token, right: Token) => void) {
  let start = 0;
  while (start < a.length && start < b.length && a[start].value === b[start].value) {
    match(a[start], b[start]);
    start++;
  }
  if (start === a.length || start === b.length) return;
  a = a.slice(start);
  b = b.slice(start);
  if (a.length === 1) {
    const same = b.find((token) => token.value === a[0].value);
    if (same) match(a[0], same);
    return;
  }
  const middle = Math.floor(a.length / 2);
  const at = split(a, b, middle);
  align(a.slice(0, middle), b.slice(0, at), match);
  align(a.slice(middle), b.slice(at), match);
}

function punctuation(span: Token[]) {
  return span
    .map((token) => token.value.replace(/[\p{L}\p{Nd}]/gu, ""))
    .join(" ")
    .trimEnd();
}

function checkSpan(source: Token[], target: Token[]): Discard | undefined {
  if (!source.length) return "adds_words";
  if (!target.length) return "removes_words";
  const count = source.filter((token) => token.word).length;
  if (count > 4 || target.filter((token) => token.word).length > count) return "adds_words";
  const both = [...source, ...target];
  if (both.some((token) => token.number)) return "number";
  if (both.some((token) => token.negation)) return "negation";
  if (both.some((token) => !token.word) || punctuation(source) !== punctuation(target))
    return "not_a_term";
}

export function checkRevision(
  text: string,
  entries: readonly { term: string }[],
  answer: string,
): Revision {
  if (/\p{Cs}|(?![\t\r\n])\p{Cc}/u.test(answer)) return "invalid";
  const unwrapped = unwrap(text, answer);
  if (lineBreak.test(unwrapped)) return "reply";
  const revised = unwrapped.replace(/\s+/gu, " ");
  if (!revised) return "empty";
  if (Array.from(revised).length > maxPieceTextLength) return "too_long";
  if (revised === text) return "unchanged";
  const before = text.toLowerCase();
  const after = revised.toLowerCase();
  if (
    openers.some((opener) => after.startsWith(opener) && !before.startsWith(opener)) ||
    (revised.includes("?") && !text.includes("?"))
  )
    return "reply";

  const terms = new Set(entries.map(({ term }) => term));
  const preferred = preferredSpellings(entries);
  const words = Array.from(text.matchAll(dictationWord));
  const protectedStarts = new Set<number>();
  for (let i = 0; i < words.length; i++) {
    const found = preferred(text, words, i);
    if (found) for (let j = i; j < i + found.length; j++) protectedStarts.add(words[j].index);
  }

  const a = tokens(text);
  const b = tokens(revised);
  const pairs: [number, number][] = [];
  align(a, b, (left, right) => pairs.push([left.index, right.index]));
  pairs.push([a.length, b.length]);
  let i = 0;
  let j = 0;
  let end = 0;
  let applied = "";
  for (const [x, y] of pairs) {
    if (i !== x || j !== y) {
      const source = a.slice(i, x);
      const target = b.slice(j, y);
      const reason = checkSpan(source, target);
      if (reason) return reason;
      const term = revised.slice(b[j].start, b[y - 1].end);
      if (!terms.has(term) || source.some((token) => protectedStarts.has(token.start)))
        return "not_a_term";
      applied += text.slice(end, a[i].start) + term;
      end = a[x - 1].end;
    }
    i = x + 1;
    j = y + 1;
  }
  return applied + text.slice(end) === revised ? { revised } : "not_a_term";
}

const correctionCues = [
  "no i mean",
  "no sorry",
  "sorry i mean",
  "change that to",
  "or rather",
  "no make that",
  "i mean",
  "make that",
  "scratch that",
  "rather",
  "sorry",
  "correction",
  "no",
];

function content(text: string) {
  return tokens(text).filter(
    (t) =>
      t.word ||
      !/^[.,!;:，。！]$/u.test(t.value) ||
      (/\p{Nd}/u.test(text[t.start - 1] ?? "") && /\p{Nd}/u.test(text[t.end] ?? "")),
  );
}

export function checkFinalRevision(
  text: string,
  entries: readonly { term: string }[],
  answer: string,
  phrase = "",
): Revision {
  const strict = checkRevision(text, entries, answer);
  if (
    typeof strict !== "string" ||
    ["reply", "unchanged", "empty", "invalid", "too_long"].includes(strict)
  )
    return strict;
  const revised = unwrap(text, answer).replace(/\s+/gu, " ");
  const source = content(text);
  const target = content(revised);
  if (!source.length || !target.some((t) => t.word)) return "empty";
  const preferred = preferredSpellings(entries);
  const words = Array.from(text.matchAll(dictationWord));
  const fixed = new Set<number>();
  for (let i = 0; i < words.length; i++) {
    const found = preferred(text, words, i);
    if (found) for (let j = i; j < i + found.length; j++) fixed.add(words[j].index);
  }
  const same = (a: Token, b: Token) =>
    a.value === b.value || (!fixed.has(a.start) && a.value.toLowerCase() === b.value.toLowerCase());
  const matches = (sequence: Token[]) =>
    sequence.length === target.length && sequence.every((t, i) => same(t, target[i]));
  if (matches(source)) return { revised };
  const cues = [phrase, ...correctionCues]
    .map((cue) => content(cue.toLowerCase()).map((t) => t.value))
    .filter((cue) => cue.length);
  for (let at = 1; at < source.length; at++) {
    for (const cue of cues) {
      const next = at + cue.length;
      if (
        next >= source.length ||
        !cue.every((word, i) => source[at + i].value.toLowerCase() === word)
      )
        continue;
      const removed = source.length - target.length - cue.length;
      const start = at - removed;
      if (removed < 1 || removed > 12 || start < 0) continue;
      const old = source.slice(start, at);
      const replacement = source.slice(next, next + removed);
      if (!replacement.length || [...old, ...replacement].some((t) => !t.word)) continue;
      if (/[.!?。！？]/u.test(text.slice(old[0].start, old.at(-1)!.end).replace(/\d\.\d/gu, "")))
        continue;
      if (old.some((t) => fixed.has(t.start))) continue;
      if (old.filter((t) => t.number).length > replacement.filter((t) => t.number).length) continue;
      if (
        old.some((t) => t.negation) &&
        !replacement.some((t) => old.some((o) => !o.negation && !o.number && same(o, t)))
      )
        continue;
      if (
        removed > 1 &&
        !replacement.some((t) => old.some((o) => same(o, t))) &&
        cue.join(" ") !== "scratch that"
      )
        continue;
      if (
        cue.length === 1 &&
        cue[0] === "no" &&
        !/[,!]/u.test(text.slice(source[at].end, source[next].start)) &&
        !(old[0].number && replacement[0].number)
      )
        continue;
      if (matches([...source.slice(0, start), ...source.slice(next)])) return { revised };
    }
  }
  return strict;
}

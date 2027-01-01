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
const cardinals = [
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen",
  "fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety",
  "hundred thousand million billion trillion",
]
  .join(" ")
  .split(" ");
const numbers = new Set([
  ...cardinals,
  ..."first second third fourth fifth sixth seventh eighth ninth tenth half dozen".split(" "),
]);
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
const quantity =
  /\p{Sc}?\p{Nd}+(?:[.,:]\p{Nd}+)*(?: ?[ap]\.?m|[kmbt%])?(?![\p{L}\p{Nd}]|['._/-][\p{L}\p{Nd}])/iu;
const cardinal = `(?:${cardinals.join("|")})`;
const spokenAmount = `${cardinal}(?: +${cardinal})+(?![\\p{L}\\p{Nd}]|['._/-][\\p{L}\\p{Nd}])`;
const finalTokenPattern = new RegExp(
  `(${quantity.source}|${spokenAmount}|${dictationWord.source})|\\S`,
  "giu",
);

function tokens(text: string, pattern = tokenPattern) {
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
  return Array.from(text.matchAll(pattern), (match, index) => {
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

const maxTermWords = 4;

function checkSpan(source: Token[], target: Token[]): Discard | undefined {
  if (!source.length) return "adds_words";
  if (!target.length) return "removes_words";
  const count = source.filter((token) => token.word).length;
  if (count > maxTermWords || target.filter((token) => token.word).length > count)
    return "adds_words";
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
  "wait",
  "wait no",
  "no wait",
  "actually",
  "no actually",
  "no i mean",
  "no i meant",
  "no sorry",
  "sorry i mean",
  "sorry i meant",
  "change that to",
  "or rather",
  "no make that",
  "i mean",
  "i meant",
  "make that",
  "scratch that",
  "rather",
  "sorry",
  "correction",
  "no",
];

function content(text: string) {
  return tokens(text, finalTokenPattern).filter(
    (t) =>
      t.word ||
      !/^[.,!;:，。！]$/u.test(t.value) ||
      (/\p{Nd}/u.test(text[t.start - 1] ?? "") && /\p{Nd}/u.test(text[t.end] ?? "")),
  );
}

function termSpans(words: Token[], start: number, fixed?: Set<number>) {
  const spans: Token[][] = [];
  for (let i = start; i < words.length && i < start + maxTermWords; i++) {
    const token = words[i];
    if (!token.word || fixed?.has(token.start) || token.index !== words[start].index + i - start)
      break;
    spans.push(words.slice(start, i + 1));
  }
  return spans;
}

function clockPeriod(text: string, previous: Token, next: Token) {
  return (
    previous.number &&
    /[ap]\.m$/iu.test(previous.value) &&
    text.slice(previous.end, next.start).trim() === "." &&
    /^\p{Ll}/u.test(next.value)
  );
}

function sentenceBreak(text: string, previous: Token, next: Token) {
  const gap = text.slice(previous.end, next.start);
  if (/^(?:Dr|Mr|Mrs|Ms|Prof)$/iu.test(previous.value) && gap.trim() === ".") return false;
  return /[.!?。！？]/u.test(gap) && !clockPeriod(text, previous, next);
}

function precedingAmount(text: string, source: Token[], at: number) {
  for (let i = at - 1; i >= 0 && at - i <= maxTermWords + 1; i--) {
    const word = source[i];
    if (!word.word || word.negation) break;
    if (
      i + 1 < at &&
      word.index + 1 !== source[i + 1].index &&
      !clockPeriod(text, word, source[i + 1])
    )
      break;
    if (word.number) return i;
  }
}

function accountsForNumbersAndNegations(
  old: Token[],
  replacement: Token[],
  same: (a: Token, b: Token) => boolean,
) {
  const amounts = old.filter((t) => t.number).length;
  if (amounts > replacement.filter((t) => t.number).length) return false;
  if (amounts) {
    const changed = replacement.findIndex((word, i) => !same(old[i], word));
    if (changed >= 0 && replacement[changed].number && !old[changed].number) return false;
  }
  return (
    !old.some((t) => t.negation) ||
    replacement.some((t) => old.some((o) => !o.negation && !o.number && same(o, t)))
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
  if (source.length < target.length) return strict;
  if (source.length === target.length && source.every((t, i) => same(t, target[i])))
    return { revised };
  const terms = new Set(entries.map(({ term }) => term));
  const continuations = source.map((_, i) => [{ from: i, keep: 0 }]);
  const cueWords = (cue: string) => content(cue.toLowerCase()).map((t) => t.value);
  const custom = cueWords(phrase);
  const cues = [custom, ...correctionCues.map(cueWords)].filter((cue) => cue.length);
  for (let pos = 1; pos < source.length; pos++) {
    for (const cue of cues) {
      const next = pos + cue.length;
      if (
        next >= source.length ||
        !cue.every((word, i) => source[pos + i].value.toLowerCase() === word)
      )
        continue;
      const cueText = cue.join(" ");
      const at = pos > 1 && /^(?:um|uh|oh)$/iu.test(source[pos - 1].value) ? pos - 1 : pos;
      const pause = /[,，—]/u.test(text.slice(source[at - 1].end, source[at].start));
      const punctuated = /[,，!—]/u.test(text.slice(source[next - 1].end, source[next].start));
      if (
        (cueText === "change that to" || cueText === "make that") &&
        /[.!?。！？]/u.test(text.slice(source[at - 1].end, source[pos].start))
      )
        continue;
      if (
        next > pos + 1 &&
        /[.!?。！？]/u.test(text.slice(source[pos].end, source[next - 1].start))
      )
        continue;
      if (cue !== custom) {
        if ((cueText === "actually" || cueText === "no actually") && !pause) continue;
        if (cue.includes("wait") && !(pause && punctuated)) continue;
      }
      if (cueText === "no") {
        const betweenNumbers = source[at - 1].number && source[next].number;
        if (punctuated ? !pause : !betweenNumbers) continue;
      }
      if (source[next].number) {
        const start = precedingAmount(text, source, at);
        if (start !== undefined) continuations[start].push({ from: next, keep: at - start - 1 });
        const after = source[next + 1];
        if (
          !after ||
          sentenceBreak(text, source[next], after) ||
          /[,，;]/u.test(text.slice(source[next].end, after.start)) ||
          /^(?:for|to|with|at|on|in|from|and|then|but)$/iu.test(after.value)
        )
          continue;
      }
      const limit = Math.min(at, 12, source.length - target.length - (next - at));
      let end = next;
      while (
        end < next + limit &&
        source[end]?.word &&
        (end === next || !sentenceBreak(text, source[end - 1], source[end]))
      )
        end++;
      if (end === next) continue;
      for (let removed = 1; removed <= limit; removed++) {
        const start = at - removed;
        if (
          !source[start].word ||
          (removed > 1 && sentenceBreak(text, source[start], source[start + 1]))
        )
          break;
        const old = source.slice(start, at);
        const replacement = source.slice(next, Math.min(end, next + removed));
        if (!accountsForNumbersAndNegations(old, replacement, same)) continue;
        const wholePhrase =
          removed <= maxTermWords &&
          (cueText !== "sorry" || punctuated) &&
          (replacement.length === removed ||
            terms.has(text.slice(old[0].start, old.at(-1)!.end)) ||
            old.every((t) => /^\p{Lu}/u.test(t.value)));
        if (!wholePhrase && removed > 1) {
          if (old.some((t) => fixed.has(t.start)) && replacement.length !== removed) continue;
          if (cueText !== "scratch that" && !replacement.some((t) => old.some((o) => same(o, t))))
            continue;
        }
        continuations[start].push({ from: next, keep: 0 });
      }
    }
  }

  const spellings = target.map((first, j) =>
    termSpans(target, j).filter((span) => terms.has(revised.slice(first.start, span.at(-1)!.end))),
  );
  const matchedPrefixes = Array.from({ length: source.length + 1 }, () => new Set<number>());
  matchedPrefixes[0].add(0);
  for (const [i, choices] of continuations.entries()) {
    if (!matchedPrefixes[i].size) continue;
    for (const { from, keep } of choices) {
      const tail = source.slice(i + 1, i + 1 + keep);
      const candidates = terms.size ? termSpans(source, from, fixed) : [];
      for (const j of matchedPrefixes[i]) {
        if (j + keep >= target.length || source.length - from + keep < target.length - j) continue;
        if (same(source[from], target[j]) && tail.every((t, k) => same(t, target[j + 1 + k])))
          matchedPrefixes[from + 1].add(j + 1 + keep);
        if (keep) continue;
        for (const spelling of spellings[j]) {
          for (const heard of candidates) {
            if (!checkSpan(heard, spelling))
              matchedPrefixes[from + heard.length].add(j + spelling.length);
          }
        }
      }
    }
    matchedPrefixes[i].clear();
  }
  return matchedPrefixes[source.length].has(target.length) ? { revised } : strict;
}

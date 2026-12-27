import { dictationWord, type WordListTerm } from "@whaleshark/protocol";
import { doubleMetaphone } from "double-metaphone";
import { commonWords } from "./common-words.ts";
import { preferredSpellings } from "./preferred-spellings.ts";
import { editDistance, patternOf } from "./distance.ts";

export type Spelling = Pick<WordListTerm, "term" | "heardAs"> & { personal?: boolean };

interface Candidate {
  term: string;
  key: string;
  pattern: ReturnType<typeof patternOf>;
  limit: number;
}

interface Alias {
  punctuated: boolean;
  term: string;
  prefix: string;
  suffix: string;
}

interface Span {
  start: number;
  end: number;
}

interface Window extends Span {
  spaced: boolean;
  width: number;
  text: string;
}

interface Match extends Window {
  term: string;
  distance: number;
}

function edges(value: string) {
  const prefix = value.match(/^[^\p{L}\p{Nd}]+/u)?.[0] ?? "";
  const suffix = value.match(/[^\p{L}\p{Nd}]+$/u)?.[0] ?? "";
  return { prefix, suffix };
}

function keyOf(text: string) {
  return text.toLowerCase().replace(/[^\p{L}\p{Nd}]/gu, "");
}

function codes(key: string) {
  const letters = key.replace(/\p{Nd}/gu, "");
  return letters ? new Set(doubleMetaphone(letters).filter(Boolean)) : [];
}

function countsOf(points: string[]) {
  const counts = new Map<string, number>();
  for (const point of points) counts.set(point, (counts.get(point) ?? 0) + 1);
  return counts;
}

function enoughInCommon(candidate: Candidate, counts: Map<string, number>, length: number) {
  let required = Math.max(length, candidate.pattern.length) - candidate.limit;
  for (const [point, { count }] of candidate.pattern.masks) {
    required -= Math.min(count, counts.get(point) ?? 0);
    if (required <= 0) return true;
  }
  return false;
}

function indexTerms(entries: readonly Spelling[]) {
  const byCode = new Map<string, Candidate[]>();
  const exact = new Map<string, Candidate[]>();

  for (const { term } of entries) {
    const key = keyOf(term);
    const points = Array.from(key);
    if (points.length < 5 || !/\p{L}/u.test(key)) continue;
    const candidate = {
      term,
      key,
      pattern: patternOf(points),
      limit: Math.floor(points.length / 3),
    };
    for (const code of codes(key)) {
      const bucket = byCode.get(code) ?? [];
      bucket.push(candidate);
      byCode.set(code, bucket);
    }
    const same = exact.get(key) ?? [];
    same.push(candidate);
    exact.set(key, same);
  }
  const priorities = [
    entries.filter((entry) => !entry.personal),
    entries.filter((entry) => entry.personal),
  ]
    .filter((group) => group.length)
    .map((group) => {
      const aliases = new Map<string, Alias[]>();
      for (const { term, heardAs } of group) {
        for (const value of heardAs) {
          const { prefix, suffix } = edges(value);
          const key = value.slice(prefix.length, value.length - suffix.length).toLowerCase();
          const choices = aliases.get(key) ?? [];
          const punctuated = /[^\p{L}\p{Nd} ]/u.test(value);
          choices.push({ term, prefix, suffix, punctuated });
          aliases.set(key, choices);
        }
      }
      for (const choices of aliases.values())
        choices.sort(
          (a, b) => b.prefix.length + b.suffix.length - a.prefix.length - a.suffix.length,
        );
      return { aliases, preferred: preferredSpellings(group) };
    });
  return { byCode, exact, priorities };
}

function soundMatches(window: Window, index: ReturnType<typeof indexTerms>) {
  const key = keyOf(window.text);
  const points = Array.from(key);
  if (points.length < 4) return [];
  const candidates = new Set(index.exact.get(key));
  if (window.width > 1 || !commonWords.has(window.text)) {
    for (const code of codes(key)) {
      for (const candidate of index.byCode.get(code) ?? []) candidates.add(candidate);
    }
  }
  const counts = countsOf(points);
  const matches: Pick<Match, "term" | "distance">[] = [];
  for (const candidate of candidates) {
    if (Math.abs(candidate.pattern.length - points.length) > candidate.limit) continue;
    if (!enoughInCommon(candidate, counts, points.length)) continue;
    const distance =
      candidate.key === key ? 0 : editDistance(candidate.pattern, points, candidate.limit);
    if (distance <= candidate.limit) matches.push({ term: candidate.term, distance });
    if (matches.length === 2) break;
  }
  return matches;
}

function overlaps(window: Span, occupied: Set<number>) {
  for (let i = window.start; i < window.end; i++) if (occupied.has(i)) return true;
  return false;
}

function blocksAlias(preferred: Span, alias: Span, punctuated: boolean) {
  if (preferred.end <= alias.start || preferred.start >= alias.end) return false;
  if (!punctuated || preferred.start < alias.start || preferred.end > alias.end) return true;
  return preferred.start === alias.start && preferred.end === alias.end;
}

function unambiguous(matches: Match[]) {
  const owners = new Map<number, string>();
  const tied = new Set<number>();
  for (const match of matches) {
    for (let i = match.start; i < match.end; i++) {
      if (owners.has(i) && owners.get(i) !== match.term) tied.add(i);
      owners.set(i, match.term);
    }
  }
  return matches
    .filter((match) => !overlaps(match, tied))
    .sort((a, b) => a.distance - b.distance || b.width - a.width || a.start - b.start);
}

function correct(text: string, index: ReturnType<typeof indexTerms>) {
  const words = Array.from(text.matchAll(dictationWord));
  const occupied = new Set<number>();
  const widths: Window[][] = [[], [], [], []];
  for (let first = 0; first < words.length; first++) {
    let spaced = true;
    for (let last = first; last < words.length && last < first + 4; last++) {
      if (last > first) {
        const previous = words[last - 1];
        if (text.slice(previous.index + previous[0].length, words[last].index) !== " ")
          spaced = false;
      }
      const start = words[first].index;
      const end = words[last].index + words[last][0].length;
      const width = last - first + 1;
      widths[width - 1].push({
        start,
        end,
        width,
        spaced,
        text: text.slice(start, end).toLowerCase(),
      });
    }
  }
  const replacements: (Span & { term: string })[] = [];
  function reserve({ start, end }: Span) {
    for (let i = start; i < end; i++) occupied.add(i);
  }
  function take({ start, end }: Span, term: string) {
    replacements.push({ start, end, term });
    reserve({ start, end });
  }
  const windows = widths.reverse().flat();
  for (const priority of index.priorities) {
    const preferredSpans: Span[] = [];
    for (let first = 0; first < words.length; first++) {
      const preferred = priority.preferred(text, words, first);
      if (preferred) {
        const start = words[first].index - preferred.prefix;
        preferredSpans.push({ start, end: start + preferred.term.length });
      }
    }
    for (const window of windows) {
      const choices = priority.aliases.get(window.text);
      if (!choices) continue;
      for (const { term, prefix, suffix, punctuated } of choices) {
        if (!text.endsWith(prefix, window.start) || !text.startsWith(suffix, window.end)) continue;
        const span = { start: window.start - prefix.length, end: window.end + suffix.length };
        if (overlaps(span, occupied)) continue;
        if (preferredSpans.some((preferred) => blocksAlias(preferred, span, punctuated))) continue;
        take(span, term);
        break;
      }
    }
    for (const span of preferredSpans) reserve(span);
  }
  const cache = new Map<string, ReturnType<typeof soundMatches>>();
  const matches: Match[] = [];
  for (const window of windows) {
    if (!window.spaced || overlaps(window, occupied)) continue;
    let hits = cache.get(window.text);
    if (!hits) {
      hits = soundMatches(window, index);
      cache.set(window.text, hits);
    }
    for (const hit of hits) matches.push({ ...window, ...hit });
  }
  for (const match of unambiguous(matches)) if (!overlaps(match, occupied)) take(match, match.term);

  let result = "";
  let from = 0;
  for (const { start, end, term } of replacements.sort((a, b) => a.start - b.start)) {
    const { prefix, suffix } = edges(term);
    const heard = text.slice(start, end);
    const before = text.slice(from, start);
    const paired =
      (/^[\p{Ps}\p{Pi}<]/u.test(prefix) && /[\p{Pe}\p{Pf}>]$/u.test(suffix)) ||
      (prefix === suffix && /^["'`]/u.test(prefix));
    const left = !heard.startsWith(prefix) && before.endsWith(prefix);
    const right = !heard.endsWith(suffix) && text.startsWith(suffix, end);
    result += (left && (!paired || right) ? before.slice(0, -prefix.length) : before) + term;
    from = right && (!paired || left) ? end + suffix.length : end;
  }
  return result + text.slice(from);
}

export function vocabulary(entries: readonly Spelling[]) {
  const index = indexTerms(entries);
  const empty = entries.length === 0;
  return {
    wordList: entries.slice(0, 100).map((entry) => entry.term),
    correct: (text: string) => (empty ? text : correct(text, index)),
  };
}

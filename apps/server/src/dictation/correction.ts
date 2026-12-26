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

interface Window {
  first: number;
  last: number;
  text: string;
}

interface Match extends Window {
  term: string;
  distance: number;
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
      const aliases = new Map<string, string>();
      for (const { term, heardAs } of group)
        for (const value of heardAs) aliases.set(value.toLowerCase(), term);
      return { aliases, preferred: preferredSpellings(group) };
    });
  return { byCode, exact, priorities };
}

function soundMatches(window: Window, index: ReturnType<typeof indexTerms>) {
  const key = keyOf(window.text);
  const points = Array.from(key);
  if (points.length < 4) return [];
  const candidates = new Set(index.exact.get(key));
  if (window.first !== window.last || !commonWords.has(window.text)) {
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

function overlaps(window: Window, occupied: Set<number>) {
  for (let i = window.first; i <= window.last; i++) if (occupied.has(i)) return true;
  return false;
}

function unambiguous(matches: Match[]) {
  const owners = new Map<number, string>();
  const tied = new Set<number>();
  for (const match of matches) {
    for (let i = match.first; i <= match.last; i++) {
      if (owners.has(i) && owners.get(i) !== match.term) tied.add(i);
      owners.set(i, match.term);
    }
  }
  return matches
    .filter((match) => !overlaps(match, tied))
    .sort(
      (a, b) =>
        a.distance - b.distance || b.last - b.first - (a.last - a.first) || a.first - b.first,
    );
}

function correct(text: string, index: ReturnType<typeof indexTerms>) {
  const words = Array.from(text.matchAll(dictationWord));
  const occupied = new Set<number>();
  const widths: Window[][] = [[], [], [], []];
  for (let first = 0; first < words.length; first++) {
    for (let last = first; last < words.length && last < first + 4; last++) {
      if (last > first) {
        const previous = words[last - 1];
        if (text.slice(previous.index + previous[0].length, words[last].index) !== " ") break;
      }
      const value = text.slice(words[first].index, words[last].index + words[last][0].length);
      widths[last - first].push({ first, last, text: value.toLowerCase() });
    }
  }
  const replacements = new Map<number, { last: number; term: string }>();
  function take({ first, last }: Window, term: string) {
    replacements.set(first, { last, term });
    for (let i = first; i <= last; i++) occupied.add(i);
  }
  const windows = widths.reverse().flat();
  for (const priority of index.priorities) {
    for (let first = 0; first < words.length; first++) {
      const preferred = priority.preferred(text, words, first);
      if (preferred) for (let i = first; i < first + preferred.length; i++) occupied.add(i);
    }
    for (const window of windows) {
      const alias = priority.aliases.get(window.text);
      if (alias && !overlaps(window, occupied)) take(window, alias);
    }
  }
  const cache = new Map<string, ReturnType<typeof soundMatches>>();
  const matches: Match[] = [];
  for (const window of windows) {
    if (overlaps(window, occupied)) continue;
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
  for (let first = 0; first < words.length; first++) {
    const replacement = replacements.get(first);
    if (!replacement) continue;
    const { last, term } = replacement;
    const start = words[first].index;
    const end = words[last].index + words[last][0].length;
    const prefix = term.match(/^[^\p{L}\p{Nd}]+/u)?.[0] ?? "";
    const suffix = term.match(/[^\p{L}\p{Nd}]+$/u)?.[0] ?? "";
    const before = text.slice(from, start);
    result += (prefix && before.endsWith(prefix) ? before.slice(0, -prefix.length) : before) + term;
    from = text.startsWith(suffix, end) ? end + suffix.length : end;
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

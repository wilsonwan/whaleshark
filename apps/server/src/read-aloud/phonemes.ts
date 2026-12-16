import { speakable } from "./normalize.ts";

/** Gives the phonemes of a word as the lexicon spells it, or undefined when it has none. */
export type Lexicon = (word: string) => string | undefined;

/**
 * A lexicon from the parsed files, the first looked up first. A word whose entry depends on its
 * part of speech takes the `DEFAULT` one.
 */
export function lexiconOf(files: readonly unknown[]): Lexicon {
  const words = new Map<string, string>();
  for (const file of files.toReversed()) {
    if (typeof file !== "object" || file === null) continue;
    for (const [word, entry] of Object.entries(file as Record<string, unknown>)) {
      const spoken =
        typeof entry === "string"
          ? entry
          : typeof entry === "object" && entry !== null && "DEFAULT" in entry
            ? entry.DEFAULT
            : undefined;
      if (typeof spoken === "string" && spoken) words.set(word, spoken);
    }
  }
  return (word) => words.get(word);
}

const vowels = "æɛɪɑʌAIOWYiuəɜɔɐᵻᵊɚ";
const voiceless = "ptkfθ";
const sibilants = "szʃʒʧʤ";

function pluralOf(base: string): string {
  const last = base.at(-1) ?? "";
  return base + (sibilants.includes(last) ? "ᵻz" : voiceless.includes(last) ? "s" : "z");
}

function pastOf(base: string): string {
  const last = base.at(-1) ?? "";
  return base + ("td".includes(last) ? "ᵻd" : "pkfsʃʧθ".includes(last) ? "t" : "d");
}

const graphemes: readonly (readonly [string, string])[] = [
  ["tion", "ʃən"],
  ["sion", "ʒən"],
  ["ture", "ʧəɹ"],
  ["eigh", "A"],
  ["igh", "I"],
  ["tch", "ʧ"],
  ["dge", "ʤ"],
  ["ch", "ʧ"],
  ["sh", "ʃ"],
  ["th", "θ"],
  ["ph", "f"],
  ["wh", "w"],
  ["ck", "k"],
  ["ng", "ŋ"],
  ["qu", "kw"],
  ["ee", "i"],
  ["ea", "i"],
  ["oo", "u"],
  ["ou", "W"],
  ["ow", "O"],
  ["oa", "O"],
  ["ai", "A"],
  ["ay", "A"],
  ["oi", "Y"],
  ["oy", "Y"],
  ["au", "ɔ"],
  ["aw", "ɔ"],
  ["ew", "ju"],
  ["ie", "i"],
  ["ey", "i"],
  ["er", "əɹ"],
  ["ir", "ɜɹ"],
  ["ur", "ɜɹ"],
  ["ar", "ɑɹ"],
  ["or", "ɔɹ"],
  ["a", "æ"],
  ["b", "b"],
  ["d", "d"],
  ["e", "ɛ"],
  ["f", "f"],
  ["g", "ɡ"],
  ["h", "h"],
  ["i", "ɪ"],
  ["j", "ʤ"],
  ["k", "k"],
  ["l", "l"],
  ["m", "m"],
  ["n", "n"],
  ["o", "ɑ"],
  ["p", "p"],
  ["r", "ɹ"],
  ["s", "s"],
  ["t", "t"],
  ["u", "ʌ"],
  ["v", "v"],
  ["w", "w"],
  ["x", "ks"],
  ["z", "z"],
];
const long: Readonly<Record<string, string>> = { a: "A", e: "i", i: "I", o: "O", u: "ju", y: "I" };

/** A guess from the spelling, for a word no lexicon has: rough, but never silent. */
export function spelledOut(word: string): string {
  let rest = word.toLowerCase().replace(/[^a-z]/g, "");
  const magic = /([aeiouy])([^aeiouy])e$/.exec(rest);
  let tail = "";
  if (magic && rest.length > 3) {
    tail = long[magic[1]!]! + (graphemes.find(([g]) => g === magic[2])?.[1] ?? "");
    rest = rest.slice(0, -3);
  } else if (rest.length > 2 && rest.endsWith("e") && !rest.endsWith("ee"))
    rest = rest.slice(0, -1);
  let out = "";
  for (let at = 0; at < rest.length;) {
    const char = rest[at]!;
    const next = rest[at + 1];
    if (char === "c" && next !== "h" && next !== "k") {
      out += next && "eiy".includes(next) ? "s" : "k";
      at++;
      continue;
    }
    if (char === "y") {
      out += at === 0 ? "j" : at === rest.length - 1 ? "i" : "ɪ";
      at++;
      continue;
    }
    const match = graphemes.find(([grapheme]) => rest.startsWith(grapheme, at));
    if (match) {
      out += match[1];
      at += match[0].length;
    } else at++;
  }
  out += tail;
  const first = Array.from(out).findIndex((symbol) => vowels.includes(symbol));
  return first < 0 ? out : `${out.slice(0, first)}ˈ${out.slice(first)}`;
}

function letters(word: string, lexicon: Lexicon): string {
  return Array.from(word.toUpperCase(), (letter) => lexicon(letter) ?? spelledOut(letter)).join(
    " ",
  );
}

function stemmed(word: string, lexicon: Lexicon): string | undefined {
  const look = (stem: string) => lexicon(stem) ?? lexicon(stem.toLowerCase());
  const lower = word.toLowerCase();
  const tries: [string, (base: string) => string][] = [
    ["'s", pluralOf],
    ["s'", (base) => base],
    ["es", pluralOf],
    ["s", pluralOf],
    ["ed", pastOf],
    ["d", pastOf],
    ["ing", (base) => `${base}ɪŋ`],
    ["ly", (base) => `${base}li`],
    ["er", (base) => `${base}əɹ`],
    ["ers", (base) => `${base}əɹz`],
  ];
  for (const [suffix, join] of tries) {
    if (!lower.endsWith(suffix) || lower.length - suffix.length < 2) continue;
    const stem = word.slice(0, -suffix.length);
    const base =
      look(stem) ??
      (suffix === "ing" || suffix.startsWith("er")
        ? (look(`${stem}e`) ?? (/(.)\1$/.test(stem) ? look(stem.slice(0, -1)) : undefined))
        : undefined);
    if (base) return join(base);
  }
  return undefined;
}

function compound(word: string, lexicon: Lexicon): string | undefined {
  const lower = word.toLowerCase();
  let best: { phonemes: string; shorter: number } | undefined;
  for (let at = 3; at <= lower.length - 3; at++) {
    const head = lexicon(lower.slice(0, at));
    const tail = head && (lexicon(lower.slice(at)) ?? stemmed(lower.slice(at), lexicon));
    const shorter = Math.min(at, lower.length - at);
    if (head && tail && shorter > (best?.shorter ?? 0))
      best = { phonemes: `${head}${tail.replace(/ˈ/g, "ˌ")}`, shorter };
  }
  return best?.phonemes;
}

/** The phonemes of one word: from the lexicon, its parts, its letters or its spelling. */
export function wordPhonemes(word: string, lexicon: Lexicon): string {
  if (word === "a" || word === "A") return "ɐ";
  const found =
    lexicon(word) ??
    lexicon(word.toLowerCase()) ??
    lexicon(word[0]!.toUpperCase() + word.slice(1).toLowerCase());
  if (found) return found;
  if (/^[A-Z]{2,5}s?$/.test(word)) {
    const plural = word.endsWith("s");
    const spoken = letters(plural ? word.slice(0, -1) : word, lexicon);
    return plural ? pluralOf(spoken) : spoken;
  }
  const parts = word.split(/-|(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/).filter(Boolean);
  if (parts.length > 1) return parts.map((part) => wordPhonemes(part, lexicon)).join(" ");
  if (/'s$/i.test(word)) return pluralOf(wordPhonemes(word.slice(0, -2), lexicon));
  const stem = stemmed(word, lexicon);
  if (stem) return stem;
  if (word.length === 1 || !/[aeiouy]/i.test(word)) return letters(word, lexicon);
  return compound(word, lexicon) ?? spelledOut(word);
}

const kept = ',.!?;:\u2014…"';

/** Text in the phoneme symbols of the lexicon, words apart by spaces, sentence marks kept. */
export function phonemize(text: string, lexicon: Lexicon): string {
  const tokens = speakable(text).match(/[A-Za-z]+(?:['.-][A-Za-z]+)*'?|[,.!?;:\u2014…"]/g) ?? [];
  let out = "";
  let quoted = false;
  let joined = false;
  for (const token of tokens) {
    if (token === '"') {
      out = quoted ? `${out}"` : `${out} "`;
      joined = !quoted;
      quoted = !quoted;
      continue;
    }
    if (kept.includes(token)) {
      out += token;
      continue;
    }
    const word = token.endsWith("'") ? token.slice(0, -1) : token;
    const parts = word.includes(".") && !lexicon(word) ? word.split(".") : [word];
    for (const part of parts) {
      out += `${joined ? "" : " "}${wordPhonemes(part, lexicon)}`;
      joined = false;
    }
  }
  return out.trim();
}

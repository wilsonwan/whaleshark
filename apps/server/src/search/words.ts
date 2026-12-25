/** A word of a text as it is compared, and where it stands in the text as written. */
export interface Word {
  key: string;
  start: number;
  end: number;
}

export interface Range {
  start: number;
  end: number;
}

const unspaced = [
  "Han",
  "Hiragana",
  "Katakana",
  "Bopomofo",
  "Thai",
  "Lao",
  "Khmer",
  "Myanmar",
  "Tibetan",
]
  .map((script) => `\\p{Script_Extensions=${script}}`)
  .join("");
const unspacedLetter = `(?=[\\p{L}\\p{N}])[${unspaced}]\\p{M}*`;
const wordPattern = new RegExp(
  `${unspacedLetter}|(?:(?!${unspacedLetter})[\\p{L}\\p{N}\\p{M}])+`,
  "gu",
);
const unspacedStart = new RegExp(`^${unspacedLetter}`, "u");
export const maxKeyLength = 64;

function keyOf(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/gu, "")
    .toLowerCase()
    .replace(/[\u0300-\u036f]/gu, "")
    .normalize("NFC");
}

export function indexKey(key: string): string {
  return key.slice(0, maxKeyLength);
}

/** The words of a text. In a script without spaces between words, each letter is one. */
export function wordsOf(text: string): Word[] {
  const words: Word[] = [];
  for (const { 0: raw, index } of text.matchAll(wordPattern)) {
    const key = keyOf(raw);
    if (key) words.push({ key, start: index, end: index + raw.length });
  }
  return words;
}

/** Words that must follow each other. The last one is the start of a word. */
export type Phrase = readonly string[];

/** What a query looks for: every phrase, in any order. Empty when it says too little to search. */
export function phrasesOf(query: string): Phrase[] {
  const phrases = query
    .split(/\s+/u)
    .map((part) => wordsOf(part).map(({ key }) => key))
    .filter((phrase) => phrase.length > 0);
  const enough = phrases.some((phrase) => {
    const text = phrase.join("");
    return text.length > 1 || unspacedStart.test(text);
  });
  return enough ? phrases : [];
}

/** The query of SQLite's full text search for the phrases. */
export function matchOf(phrases: readonly Phrase[]): string {
  return phrases
    .map((phrase) => `"${phrase.map(indexKey).join(" ").replaceAll('"', " ")}" *`)
    .join(" AND ");
}

/** Where a word is cut so that what comes before holds as many letters as the start searched for. */
function endOfStart(text: string, word: Word, start: string): number {
  if (word.key === start) return word.end;
  let end = word.start;
  for (const letter of text.slice(word.start, word.end)) {
    end += letter.length;
    if (keyOf(text.slice(word.start, end)).length >= start.length) break;
  }
  return end;
}

/** Every place of a phrase in a text. */
export function placesOf(text: string, words: readonly Word[], phrase: Phrase): Range[] {
  const places: Range[] = [];
  const last = phrase.length - 1;
  for (let at = 0; at + last < words.length; at++) {
    const fits = phrase.every((key, index) => {
      const word = words[at + index]!.key;
      return index === last ? word.startsWith(key) : word === key;
    });
    if (!fits) continue;
    places.push({
      start: words[at]!.start,
      end: endOfStart(text, words[at + last]!, phrase[last]!),
    });
    at += last;
  }
  return places;
}

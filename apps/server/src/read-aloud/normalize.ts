import { cardinal, numberWords, ordinal, spellDigits, year } from "./numbers.ts";

const symbols: Readonly<Record<string, string>> = {
  "&": " and ",
  "@": " at ",
  "+": " plus ",
  "=": " equals ",
  "%": " percent ",
  "°": " degrees ",
};

const abbreviations: Readonly<Record<string, string>> = {
  "e.g.": "for example",
  "i.e.": "that is",
  "etc.": "et cetera",
  "vs.": "versus",
  "mr.": "Mister",
  "mrs.": "Missus",
  "ms.": "Miz",
  "dr.": "Doctor",
};
const abbreviation = /(?<![\w.])(?:e\.g\.|i\.e\.|etc\.|vs\.|mrs?\.|ms\.|dr\.)(?=\s|$)/gi;

const currencies: Readonly<Record<string, [string, string]>> = {
  $: ["dollar", "dollars"],
  "€": ["euro", "euros"],
  "£": ["pound", "pounds"],
};

function money(sign: string, amount: string): string {
  const [one, many] = currencies[sign]!;
  const [whole = "0", cents] = amount.replace(/,/g, "").split(".");
  const unit = whole === "1" ? one : many;
  const said = `${cardinal(whole)} ${unit}`;
  return cents && Number(cents)
    ? `${said} and ${cardinal(cents.padEnd(2, "0").slice(0, 2))} cents`
    : said;
}

/**
 * Plain text as words a voice can say: numbers, money, times, years and symbols in words, and
 * the typographic marks a model knows in their place. Letters and sentence marks are kept.
 */
export function speakable(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[“”«»„]/g, '"')
    .replace(/\.{3}/g, "…")
    .replace(abbreviation, (found) => abbreviations[found.toLowerCase()]!)
    .replace(/\s+[-–\u2014]+\s+|--+|[–\u2014]/g, " \u2014 ")
    .replace(/([$€£])\s?(\d[\d,]*(?:\.\d+)?)/g, (_, sign: string, amount: string) =>
      money(sign, amount),
    )
    .replace(/\b(\d{1,2}):(\d{2})\b/g, (_, hours: string, minutes: string) =>
      minutes === "00"
        ? `${cardinal(hours)} o'clock`
        : `${cardinal(hours)} ${minutes.startsWith("0") ? `oh ${spellDigits(minutes.slice(1))}` : cardinal(minutes)}`,
    )
    .replace(/#(?=\w)/g, " number ")
    .replace(/\b(\d+)(st|nd|rd|th)\b/gi, (_, digits: string) => ordinal(digits))
    .replace(/(?<![\d.,])\b(1[1-9]\d\d|20\d\d)\b(?![\d.,]\d)/g, (_, digits: string) => year(digits))
    .replace(/\d+(?:,\d{3})*(?:\.\d+)?/g, (digits) => ` ${numberWords(digits)} `)
    .replace(/[&@+=%°]/g, (symbol) => symbols[symbol]!)
    .replace(/[/\\|_*~^<>[\]{}`#]/g, " ")
    .replace(/[()]/g, ", ")
    .replace(/\s+([,.!?;:…])/g, "$1")
    .replace(/,+([,.!?;:…])/g, "$1")
    .replace(/[ \t\f\v]+/g, " ")
    .trim();
}

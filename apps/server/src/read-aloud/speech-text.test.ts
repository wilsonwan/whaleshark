import { expect, test } from "vite-plus/test";
import { cardinal, numberWords, ordinal, year } from "./numbers.ts";
import { speakable } from "./normalize.ts";
import { lexiconOf, phonemize, spelledOut, wordPhonemes } from "./phonemes.ts";

const lexicon = lexiconOf([
  {
    the: "ði",
    read: { DEFAULT: "ɹˈid", VBD: "ɹˈɛd" },
    test: "tˈɛst",
    whale: "wˈAl",
    shark: "ʃˈɑɹk",
    make: "mˈAk",
    git: "ɡˈɪt",
    hub: "hˈʌb",
    N: "ˈɛn",
    P: "pˈi",
    M: "ˈɛm",
    I: "ˈI",
    gone: null,
  },
  { test: "ignored", server: "sˈɜɹvəɹ" },
]);

test("numbers are said as words", () => {
  expect(cardinal("0")).toBe("zero");
  expect(cardinal("1024")).toBe("one thousand twenty-four");
  expect(cardinal("3000000")).toBe("three million");
  expect(cardinal("1".repeat(16))).toMatch(/^one one/);
  expect(ordinal("21")).toBe("twenty-first");
  expect(ordinal("12")).toBe("twelfth");
  expect(ordinal("40")).toBe("fortieth");
  expect(year("1984")).toBe("nineteen eighty-four");
  expect(year("2005")).toBe("two thousand five");
  expect(year("2026")).toBe("twenty twenty-six");
  expect(year("1900")).toBe("nineteen hundred");
  expect(year("1905")).toBe("nineteen oh five");
  expect(numberWords("1,024.5")).toBe("one thousand twenty-four point five");
});

test("symbols, money, times and abbreviations become words", () => {
  expect(speakable("Use e.g. A & B at 10:30, for $4.50 (or 12%).")).toBe(
    "Use for example A and B at ten thirty, for four dollars and fifty cents, or twelve percent.",
  );
  expect(speakable("It's done \u2014 mostly... see #12 in 2026")).toBe(
    "It's done \u2014 mostly… see number twelve in twenty twenty-six",
  );
  expect(speakable("a/b `x` *y* | z")).toBe("a b x y z");
});

test("the lexicon comes first, the first file first, and a part of speech takes the default", () => {
  expect(wordPhonemes("test", lexicon)).toBe("tˈɛst");
  expect(wordPhonemes("Read", lexicon)).toBe("ɹˈid");
  expect(wordPhonemes("a", lexicon)).toBe("ɐ");
  expect(lexicon("gone")).toBeUndefined();
});

test("a word no lexicon has comes from its parts, its stem, its letters or its spelling", () => {
  expect(wordPhonemes("GitHub", lexicon)).toBe("ɡˈɪt hˈʌb");
  expect(wordPhonemes("whaleshark", lexicon)).toBe("wˈAlʃˌɑɹk");
  expect(wordPhonemes("tests", lexicon)).toBe("tˈɛsts");
  expect(wordPhonemes("tested", lexicon)).toBe("tˈɛstᵻd");
  expect(wordPhonemes("making", lexicon)).toBe("mˈAkɪŋ");
  expect(wordPhonemes("server's", lexicon)).toBe("sˈɜɹvəɹz");
  expect(wordPhonemes("npm", lexicon)).toBe("ˈɛn pˈi ˈɛm");
  expect(wordPhonemes("NPMs", lexicon)).toBe("ˈɛn pˈi ˈɛmz");
  expect(spelledOut("blat")).toBe("blˈæt");
  expect(spelledOut("make")).toBe("mˈAk");
  expect(spelledOut("chip")).toBe("ʧˈɪp");
});

test("a text keeps its sentence marks and loses its symbols", () => {
  expect(phonemize("I read the *test*, the server!", lexicon)).toBe(
    "ˈI ɹˈid ði tˈɛst, ði sˈɜɹvəɹ!",
  );
  expect(phonemize('The "test" ... done', lexicon)).toMatch(/^ði "tˈɛst"… /);
});

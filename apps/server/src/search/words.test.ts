import { describe, expect, test } from "vite-plus/test";
import { lineAround } from "./line.ts";
import { phrasesOf, placesOf, wordsOf } from "./words.ts";

const keys = (text: string) => wordsOf(text).map(({ key }) => key);

function found(text: string, query: string) {
  return lineAround(text, phrasesOf(query))
    ?.filter((piece) => piece.found)
    .map((piece) => piece.text);
}

describe("the words of a text", () => {
  test("ignore case, accents and width", () => {
    expect(keys("Crème BRÛLÉE Ｃａｆｅ e\u0301t\u00e9")).toEqual([
      "creme",
      "brulee",
      "cafe",
      "ete",
    ]);
  });

  test("are split at punctuation, and each letter stands alone where words have no spaces", () => {
    expect(keys("src/app-main.ts")).toEqual(["src", "app", "main", "ts"]);
    expect(keys("今日は天気 ok")).toEqual(["今", "日", "は", "天", "気", "ok"]);
    expect(keys("กินข้าว").length).toBeGreaterThan(3);
    expect(keys("한국어 검색")).toEqual(["한국어", "검색"]);
    expect(keys("हिन्दी में")).toEqual(["हिन्दी", "में"]);
  });

  test("keep their place in the text as written", () => {
    const text = "🐋 Één test";
    for (const { start, end, key } of wordsOf(text))
      expect(text.slice(start, end).toLowerCase().normalize("NFD")[0]).toBe(key[0]);
    expect(placesOf(text, wordsOf(text), ["ee"])).toEqual([{ start: 3, end: 5 }]);
  });
});

describe("a query", () => {
  test("needs more than one letter, except where a letter is a word", () => {
    expect(phrasesOf("a")).toEqual([]);
    expect(phrasesOf(' " * ')).toEqual([]);
    expect(phrasesOf("a b")).toEqual([]);
    expect(phrasesOf("天")).toEqual([["天"]]);
    expect(phrasesOf("c test")).toEqual([["c"], ["test"]]);
  });
});

describe("the line around what was found", () => {
  test("marks the start of longer words, in any order of the query", () => {
    expect(found("Three tests fail now", "fail test")).toEqual(["test", "fail"]);
    expect(found("今日は天気がいい", "天気")).toEqual(["天気"]);
    expect(found("ฉันกินข้าวแล้ว", "ข้าว")).toEqual(["ข้าว"]);
    expect(found("The latest contest", "test")).toBeUndefined();
    expect(found("Only one of them: test", "test missing")).toBeUndefined();
  });

  test("marks only the matching long identifier and only up to the query prefix", () => {
    const prefix = "x".repeat(64);
    const alpha = `${prefix}alpha`;
    expect(found(`${prefix}beta ${alpha}more`, alpha)).toEqual([alpha]);
  });

  test("is one plain line that starts near the words", () => {
    const text = `${"Before it. ".repeat(40)}\n\n## The **page** has a\nfailing \`test\`. ${"After it. ".repeat(60)}`;
    const line = lineAround(text, phrasesOf("failing"))!;
    const whole = line.map((piece) => piece.text).join("");
    expect(whole).toMatch(/^…\S/);
    expect(whole).toContain("page has a failing test. After it.");
    expect(whole).toMatch(/…$/);
    expect(whole).not.toMatch(/[\n*`#]/);
    expect(whole.indexOf("failing")).toBeLessThan(30);
    expect(whole.length).toBeLessThan(230);
  });

  test("shows the stretch that holds the most words", () => {
    const text = `alpha ${"x ".repeat(300)} alpha beta`;
    expect(found(text, "alpha beta")).toEqual(["alpha", "beta"]);
  });

  test("never cuts a letter in half or passes its limit", () => {
    const line = lineAround(`${"🐋".repeat(200)} whale ${"🐋".repeat(200)}`, phrasesOf("whale"))!;
    const whole = line.map((piece) => piece.text).join("");
    expect(whole).not.toMatch(/\uFFFD/);
    const many = lineAround("ab ".repeat(500), phrasesOf("ab"))!;
    expect(many.length).toBeLessThanOrEqual(64);
    const apart = lineAround(`one${"-".repeat(5000)}two`, phrasesOf("one.two"))!;
    expect(apart.map((piece) => piece.text).join("").length).toBeLessThanOrEqual(400);
  });
});

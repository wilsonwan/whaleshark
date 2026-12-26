import { describe, expect, test } from "vite-plus/test";
import { answerUnits, firstPartLength, restOnScreen } from "./answer";

const answer = [
  "The build passed.",
  "",
  "```ts",
  "const x = 1;",
  "```",
  "",
  "| File | Lines |",
  "| --- | --- |",
  "| a.ts | 4 |",
  "",
  "- Two tests were slow.",
  "",
  "That is all.",
].join("\n");

describe("what the conversation reads", () => {
  test("the first part stops between sentences in a single paragraph", () => {
    const sentences = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} is here.`);
    const long = sentences.join(" ");
    expect(answerUnits(long, "first")).toEqual([
      { text: sentences.slice(0, 12).join(" "), leaf: 0 },
      { text: restOnScreen, leaf: -1 },
    ]);
    expect(answerUnits(long, "full")).toEqual([{ text: long, leaf: 0 }]);
  });

  test("the first part finishes a word when the sentence is too long", () => {
    const long = "word ".repeat(100).trim();
    expect(answerUnits(long, "first").map((unit) => unit.text)).toEqual([
      "word ".repeat(61).trim(),
      restOnScreen,
    ]);
  });

  test("the first part bounds a single long word", () => {
    const word = "x".repeat(1000);
    expect(answerUnits(word, "first").map((unit) => unit.text)).toEqual([
      word.slice(0, firstPartLength),
      restOnScreen,
    ]);
  });

  test("code blocks and tables are left out", () => {
    expect(answerUnits(answer, "full").map((unit) => unit.text)).toEqual([
      "The build passed.",
      "Two tests were slow.",
      "That is all.",
    ]);
  });

  test("inline code keeps comparisons and signs and omits addresses", () => {
    const reply =
      "Retry when `count <= -5` or `count >= 10`. Open `https://example.com/report` and retry.";
    expect(answerUnits(reply, "full").map((unit) => unit.text)).toEqual([
      "Retry when count <= -5 or count >= 10. Open and retry.",
    ]);
  });

  test("the first part stops after enough words and says the rest is on screen", () => {
    const long = Array.from(
      { length: 8 },
      (_, index) => `Paragraph ${index} ${"word ".repeat(15)}`,
    ).join("\n\n");
    const units = answerUnits(long, "first");
    expect(units.at(-1)?.text).toBe(restOnScreen);
    expect(units.length).toBeLessThan(8);
    expect(answerUnits("Short answer.", "first").map((unit) => unit.text)).toEqual([
      "Short answer.",
    ]);
  });
});

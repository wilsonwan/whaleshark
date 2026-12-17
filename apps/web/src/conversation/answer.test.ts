import { describe, expect, test } from "vite-plus/test";
import { answerUnits, restOnScreen } from "./answer";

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
  test("code blocks and tables are left out", () => {
    expect(answerUnits(answer, "full").map((unit) => unit.text)).toEqual([
      "The build passed.",
      "Two tests were slow.",
      "That is all.",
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

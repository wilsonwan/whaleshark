import { expect, test } from "vite-plus/test";
import { tokenRuns, vocabularyOf } from "./kokoro.ts";

const vocabulary = vocabularyOf({ model: { vocab: { " ": 16, a: 43, b: 44, ".": 4, bad: "x" } } });

test("the vocabulary holds the symbols with whole ids", () => {
  expect([...vocabulary]).toEqual([
    [" ", 16],
    ["a", 43],
    ["b", 44],
    [".", 4],
  ]);
  expect(() => vocabularyOf({})).toThrow("The tokenizer has no vocabulary");
});

test("phonemes become ids, unknown symbols are dropped, and long input is cut at a space", () => {
  expect(tokenRuns("ab? a.", vocabulary)).toEqual([[43, 44, 16, 43, 4]]);
  const word = "ab".repeat(100);
  const runs = tokenRuns(`${word} ${word} ${word}`, vocabulary);
  expect(runs.every((run) => run.length <= 510)).toBe(true);
  expect(runs.flat().filter((id) => id !== 16)).toHaveLength(600);
  expect(runs[0]).toHaveLength(401);
  expect(tokenRuns("a".repeat(600), vocabulary).map((run) => run.length)).toEqual([510, 90]);
});

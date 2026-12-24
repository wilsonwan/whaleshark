import { expect, test } from "vite-plus/test";
import cases from "./changed-words-cases.json" with { type: "json" };
import { changedWords, type Range, wordsIn } from "./changed-words";
import type { DiffLineKind } from "./model";

const cut = (text: string, ranges: readonly Range[]) => ranges.map(([a, b]) => text.slice(a, b));

test.each(cases)("$name", ({ old, next, changed }) => {
  const words = changedWords(old, next);
  expect(words && { old: cut(old, words.old), next: cut(next, words.next) }).toEqual(changed);
});

test("very long lines are left alone, and many words are one change", () => {
  expect(changedWords("a".repeat(2001), "a".repeat(2000) + " b")).toBeNull();
  const many = (word: string) => `${"same ".repeat(100)}${`${word} `.repeat(200)}end`;
  expect(changedWords(many("x"), many("y"))!.next).toHaveLength(1);
});

test("each removed line is compared with the added one in its place", () => {
  const line = (kind: DiffLineKind, text: string) => ({ kind, text });
  const lines = [
    line("context", "a b"),
    line("removed", "let one = 1"),
    line("removed", "let two = 2"),
    line("added", "let one = 10"),
    line("context", "c d"),
    line("added", "let two = 20"),
  ];
  const words = wordsIn({ oldStart: 1, newStart: 1, lines });
  expect(lines.map(({ text }, row) => cut(text, words(row)))).toEqual([
    [],
    ["1"],
    [],
    ["10"],
    [],
    [],
  ]);
});

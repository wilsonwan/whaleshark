import { expect, test } from "vite-plus/test";
import { longFirstPiece, longPiece, piecesOf } from "./pieces.ts";

const said = (text: string) => piecesOf(text).map(({ start, end }) => text.slice(start, end));

test("sentences are pieces, and none crosses a line break", () => {
  expect(said("The build passed. Two tests were slow!\nWhy? See the log…  Done")).toEqual([
    "The build passed.",
    "Two tests were slow!",
    "Why?",
    "See the log…",
    "Done",
  ]);
});

test("abbreviations and decimals do not end a sentence, and blank lines give no piece", () => {
  expect(said("Ask Dr. Smith, e.g. by mail. It costs 4.5 dollars.\n\n  \nEnd.")).toEqual([
    "Ask Dr. Smith, e.g. by mail.",
    "It costs 4.5 dollars.",
    "End.",
  ]);
  expect(piecesOf(" \n ")).toEqual([]);
});

test("a long sentence is cut at a pause, else at a space", () => {
  const clause = "word ".repeat(30).trim();
  const text = `Start. ${clause}, ${clause}, ${clause}.`;
  const pieces = said(text);
  expect(pieces[0]).toBe("Start.");
  expect(pieces.slice(1).every((piece) => piece.length <= longPiece)).toBe(true);
  expect(pieces.slice(1).join(" ")).toBe(`${clause}, ${clause}, ${clause}.`);
  expect(said("x".repeat(longPiece + 10)).map((piece) => piece.length)).toEqual([longPiece, 10]);
});

test("a long first sentence is cut at its first pause, so that sound starts quickly", () => {
  const text = `${"a ".repeat(30)}first part, ${"b ".repeat(80)}end.`;
  const [first, second] = said(text);
  expect(text.length).toBeGreaterThan(longFirstPiece);
  expect(first!.endsWith("first part,")).toBe(true);
  expect(second!.startsWith("b b")).toBe(true);
});

test("offsets count UTF-16 code units", () => {
  const text = "🐋 swims. Then 🦈 too.";
  expect(piecesOf(text)).toEqual([
    { start: 0, end: 9 },
    { start: 10, end: text.length },
  ]);
});

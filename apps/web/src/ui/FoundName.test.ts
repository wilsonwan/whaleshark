import { expect, test } from "vite-plus/test";
import { piecesOf } from "./FoundName";

const marked = (text: string, ...words: string[]) =>
  piecesOf(text, words)
    .map((piece) => (piece.found ? `[${piece.text}]` : piece.text))
    .join("");

test.each([
  ["The new shop", ["shop"], "The new [shop]"],
  ["Shop by shop", ["shop"], "[Shop] by [shop]"],
  ["The Café", ["cafe"], "The [Café]"],
  ["The Cafe\u0301 is open", ["café"], "The [Cafe\u0301] is open"],
  ["shopping", ["shop", "opp"], "[shopp]ing"],
  ["🌱 İzmir", ["izmir"], "🌱 [İzmir]"],
  ["aaa", ["aa"], "[aaa]"],
  ["None", ["x"], "None"],
  ["None", [], "None"],
])("%s with %s is %s", (text, words, expected) => {
  expect(marked(text, ...words)).toBe(expected);
});

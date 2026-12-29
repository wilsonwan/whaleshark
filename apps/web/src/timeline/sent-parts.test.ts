import { expect, test } from "vite-plus/test";
import { cutQuotes } from "./SentParts";

test.each([
  ["Hello\n\nyou", ["Hello\n\nyou"]],
  ["> a\n> b\n\nWhy?\n\n> c", ["> a\n> b", "Why?", "> c"]],
  ["Look:\n> a\n\nWhy?", ["Look:\n> a\n\nWhy?"]],
  ["> a\nmore\n\nWhy?", ["> a\nmore\n\nWhy?"]],
  ["From the plan:\n\n> a\n\nWhy?", ["From the plan:\n\n> a", "Why?"]],
  ["Hi\nFrom the plan:\n\n> a", ["Hi\nFrom the plan:", "> a"]],
  ["```\n\n> a\n\n```\n\n> b", ["```\n\n> a\n\n```", "> b"]],
])("%j is cut at its quotes", (text, parts) => {
  expect(cutQuotes(text).map((part) => part.text.trim())).toEqual(parts);
});

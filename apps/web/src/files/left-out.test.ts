import { expect, test } from "vite-plus/test";
import { hasPartsLeftOut } from "./left-out";
import cases from "./left-out-cases.json" with { type: "json" };

test.each(cases)("$html", ({ html, leftOut }) => {
  expect(hasPartsLeftOut(html)).toBe(leftOut);
});

test.each([
  "<",
  "<!--",
  "<a ",
  "<a b='",
  '<a b="',
  "<a b",
  "<style>",
  "<title>",
  " ",
  "<a /",
  "<a b =",
])("the time grows evenly with a text that repeats %j", (part) => {
  const text = part.repeat(Math.ceil((4 * 1024 * 1024) / part.length));
  const started = performance.now();
  hasPartsLeftOut("<a b" + text);
  hasPartsLeftOut(text);
  expect(performance.now() - started).toBeLessThan(5000);
});

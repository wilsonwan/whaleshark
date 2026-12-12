import { expect, test } from "vite-plus/test";
import { agentTitle, firstTitle } from "./session-title.ts";

test("the first title reads only the first thousand code points", () => {
  expect(firstTitle(" ".repeat(1000) + "x".repeat(99_000))).toBe("");
  expect(firstTitle(" ".repeat(999) + "🐋b")).toBe("🐋");
  expect(firstTitle("\n\n\nword")).toBe("word");
  expect(firstTitle("\u0000\u001f\u007f")).toBe("");
  expect(firstTitle(" \tA\u0000\u001f\u007fB\n\u00a0C\udc00🐋\ud800 ")).toBe("A B C�🐋�");
});

test("the cut keeps whole code points and prefers a space in the last forty only inside a word", () => {
  const whale = "🐋";
  expect(firstTitle(whale.repeat(100))).toBe(whale.repeat(100));
  expect(firstTitle(whale.repeat(101))).toBe(whale.repeat(99) + "…");
  expect(firstTitle("a".repeat(59) + " " + "b".repeat(99_940))).toBe("a".repeat(59) + "…");
  const earlier = "a".repeat(58) + " ";
  expect(firstTitle(earlier + "b".repeat(42))).toBe(earlier + "b".repeat(40) + "…");
  const whole = "a".repeat(79) + " " + "b".repeat(19);
  expect(firstTitle(whole + " c")).toBe(whole + "…");
  expect(firstTitle("x".repeat(98) + " ab")).toBe("x".repeat(98) + "…");
});

test.each([
  ['"**Title: Fix the reconnect test.**"', "Fix the reconnect test"],
  ["  \r\n \t\nTiTle: ‘Fix\u0001  this’.\rIgnored", "Fix this"],
  ["Title: “Fix this.”", "Fix this"],
  ["*'Fix this'*", "Fix this"],
  ["`A \ud800 test`", "A � test"],
  ["'unmatched…", "'unmatched…"],
  ["Ends..", "Ends."],
  ["Title: **.**\nOther", ""],
  ["\n".repeat(10_000) + "ignored", ""],
  ["\n".repeat(9999) + "🐋x", "🐋"],
  ["x".repeat(20_000), "x".repeat(99) + "…"],
])("clean the first non-empty answer line %#", (text, expected) => {
  expect(agentTitle(text)).toBe(expected);
});

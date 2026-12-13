import { afterEach, expect, test, vi } from "vite-plus/test";
import { corrections, editSpans } from "./spans";
import { countFixes, dismissOffer, forgetCorrections, nextOffer } from "./learning";

const target = { machine: "local", project: "one", session: "a" };
const fix = { heard: "well shark", fixed: "Whaleshark" };
const offer = () => nextOffer("local", "a");
const count = (index: number) =>
  countFixes(target, [{ heard: "word" + index, fixed: "Word" + index }], [], []);
afterEach(() => {
  forgetCorrections();
  vi.useRealTimers();
});

test("ordinary edits move later spans and discard ambiguous boundaries", () => {
  const spans = [
    { start: 1, end: 5, original: "were" },
    { start: 6, end: 10, original: "blue" },
  ];
  expect(editSpans(spans, " were blue", "we were blue")).toEqual([
    { ...spans[0], start: 3, end: 7 },
    { ...spans[1], start: 8, end: 12 },
  ]);
  expect(editSpans(spans, " were blue", " where blue")).toEqual([
    { ...spans[0], end: 6 },
    { ...spans[1], start: 7, end: 11 },
  ]);
  expect(editSpans(spans, " were blue", "  blue")).toEqual([{ ...spans[1], start: 2, end: 6 }]);
  expect(editSpans(spans, " were blue", " fish blue")[0]).toEqual(spans[0]);
  expect(editSpans(spans, " were blue", " bad")).toEqual([]);
  expect(editSpans(spans, " were blue", "different blue")).toEqual([
    { ...spans[1], start: 10, end: 14 },
  ]);
});

test("fixing the edge of a word keeps it in the span, appending typed words does not", () => {
  const spans = [{ start: 0, end: 5, original: "ytest" }];
  const prefix = editSpans(spans, "ytest", "pytest");
  const suffix = editSpans(prefix, "pytest", "pytests");
  expect(corrections("pytests", suffix)).toEqual([{ heard: "ytest", fixed: "pytests" }]);
  expect(editSpans(suffix, "pytests", "pytests outside")).toEqual(suffix);
});

function compare(original: string, text: string) {
  return corrections(text, [{ original, start: 0, end: text.length }]);
}
test.each([
  ["pie test and pie test", "pytest and pytest", 2],
  ["well shark", "Whaleshark", 1],
  ["Github", "GitHub", 1],
  ["one TWO three", "One two Three", 1],
  ["ab3", "AB3", 0],
  ["ab3c", "AB3C", 1],
  ["good", "great", 0],
  ["abcd", "abef", 1],
  ["abcd", "aefg", 0],
  ["one two three four", "One Two Three Four", 0],
  ["onetwothreefour", "one two three four", 0],
  ["one two three four", "onetwothreefour", 0],
  ["pytest now", "pytest", 0],
  ["pytest", "pytest now", 0],
  ["one  two", "one two", 0],
  ["ab-cd", "ab_cd", 1],
  ["Hello", "hello\nthere", 0],
  ["a".repeat(65), "A".repeat(64), 0],
  ["a".repeat(64), "A".repeat(65), 0],
  ["a".repeat(64), "A".repeat(64), 1],
  ["Github", "GitHub" + " ".repeat(3994), 1],
  ["Github", "GitHub" + " ".repeat(3995), 0],
] as const)("compare %s with %s", (before, after, n) =>
  expect(compare(before, after)).toHaveLength(n),
);
test("use code points for the message limit and inspect only the span", () => {
  const text = "GitHub" + "🐋".repeat(99994);
  const spans = [{ start: 0, end: 6, original: "Github" }];
  expect(corrections(text, spans)).toHaveLength(1);
  expect(corrections(text + "a", spans)).toEqual([]);
  expect(corrections("GitHub", [])).toEqual([]);
});

test("the second project owns the offer and later fixes only refresh its expiry", () => {
  countFixes(target, [fix], [], []);
  countFixes({ ...target, machine: "other" }, [fix], [], []);
  expect(offer()).toBeUndefined();
  const second = { ...target, session: "b", project: "two" };
  countFixes(
    second,
    [{ ...fix, heard: "Well Shark" }],
    [],
    [{ id: "1", term: fix.fixed, updated: 1, heardAs: [] }],
  );
  countFixes(target, [fix], [], []);
  expect(offer()).toBeUndefined();
  expect(nextOffer("local", "b")).toMatchObject({ ...second, preferProject: true });
  forgetCorrections("local");
  expect(nextOffer("local", "b")).toBeUndefined();
  countFixes({ ...target, machine: "other" }, [fix], [], []);
  expect(nextOffer("other", "a")).toBeDefined();
});
test("undoing a term or retyping an existing alias never earns an offer", () => {
  const entry = { id: "x", term: "Well Shark", heardAs: [], updated: 0 };
  countFixes(target, [fix, fix], [entry], []);
  countFixes(target, [fix, fix], [], [{ ...entry, term: "Whaleshark", heardAs: ["Well Shark"] }]);
  expect(offer()).toBeUndefined();
  countFixes(target, [fix, { ...fix, fixed: "whaleshark" }], [], []);
  expect(offer()).toBeUndefined();
});
test("the 101st pair drops the least recent, including pending offers", () => {
  for (let i = 0; i < 100; i++) count(i);
  count(0);
  count(100);
  count(1);
  expect(offer()?.fixed).toBe("Word0");
  dismissOffer(offer()!);
  expect(offer()).toBeUndefined();
  count(1);
  expect(offer()?.fixed).toBe("Word1");
  for (let i = 101; i <= 200; i++) count(i);
  expect(offer()).toBeUndefined();
});
test("pairs and offers expire individually exactly a day after last use", () => {
  vi.useFakeTimers();
  const day = 86400000;
  count(0);
  count(1);
  count(1);
  vi.advanceTimersByTime(1);
  count(2);
  count(2);
  vi.advanceTimersByTime(day - 2);
  expect(offer()?.fixed).toBe("Word1");
  vi.advanceTimersByTime(1);
  count(0);
  expect(offer()?.fixed).toBe("Word2");
  vi.advanceTimersByTime(1);
  expect(offer()).toBeUndefined();
});

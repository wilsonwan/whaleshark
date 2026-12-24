import { expect, test } from "vite-plus/test";
import {
  chanceOf,
  compare,
  comparisonText,
  corrected,
  fewestPairs,
  median,
  timesText,
  type Pair,
} from "./speed-comparison.ts";

/** Numbers from 0 to 1 that are the same in every run. */
function numbers(seed: number) {
  let state = seed;
  return () => (state = (state * 48271) % 2147483647) / 2147483647;
}

function pairs(count: number, seed: number, factors: Record<string, number>): Pair[] {
  const next = numbers(seed);
  const times = (of: (name: string) => number) =>
    Object.fromEntries(Object.keys(factors).map((name) => [name, of(name)]));
  return Array.from({ length: count }, () => ({
    before: times(() => 100 + 6 * next()),
    now: times((name) => factors[name]! * (100 + 6 * next())),
  }));
}

test("takes the middle", () => {
  expect(median([9, 1, 2])).toBe(2);
  expect(median([4, 1, 2, 9])).toBe(3);
});

test("knows how likely chance alone is", () => {
  expect(chanceOf([1, 2, 3, 4, 5])).toBe(2 / 32);
  expect(chanceOf([-1, 2, 3, 4, 5])).toBe(4 / 32);
  expect(chanceOf([-1, -2, -3, -4, -5])).toBe(2 / 32);
  expect(chanceOf([0, 1, 2])).toBe(2 / 4);
  expect(chanceOf([1, -1])).toBe(1);
  expect(chanceOf([])).toBe(1);
});

test("asks more of each answer when there are several questions", () => {
  expect(corrected([0.04, 0.01, 0.03])).toEqual([0.06, 0.03, 0.06]);
  expect(corrected([0.9, 0.8])).toEqual([1, 1]);
  expect(fewestPairs(1)).toBe(6);
  expect(fewestPairs(10)).toBe(9);
});

test("tells what became slower and faster, and leaves the rest alone", () => {
  const found = compare(pairs(12, 7, { start: 1.1, send: 1, open: 0.8 }));
  expect(found.map(({ name, verdict }) => [name, verdict])).toEqual([
    ["start", "slower"],
    ["send", "same"],
    ["open", "faster"],
  ]);
  expect(found[0]!.ratio).toBeCloseTo(1.1, 1);
});

test("finds a difference between equal versions in about one comparison of twenty at most", () => {
  const same = { a: 1, b: 1, c: 1, d: 1, e: 1, f: 1, g: 1, h: 1, i: 1, j: 1 };
  const wrong = Array.from({ length: 400 }, (_, seed) =>
    compare(pairs(12, seed + 1, same)).some(({ verdict }) => verdict !== "same"),
  ).filter(Boolean).length;
  expect(wrong / 400).toBeLessThan(0.07);
});

test("says that few repeats tell nothing, also when the difference is large", () => {
  const few = pairs(3, 7, { start: 2, send: 1 });
  expect(compare(few).map(({ verdict }) => verdict)).toEqual(["too few", "too few"]);
  expect(comparisonText(few, "1a2b3c4")).toContain("takes --repeats 7 or more");
});

test("compares only what both versions were timed at", () => {
  const some = pairs(12, 7, { start: 1, join: 1 }).map(({ before, now }) => ({
    before: { start: before.start! },
    now,
  }));
  expect(compare(some).map(({ name }) => name)).toEqual(["start"]);
});

test("prints a line for each time", () => {
  const text = comparisonText(pairs(12, 7, { start: 1.1, send: 1 }), "1a2b3c4");
  expect(text.split("\n")[0]).toMatch(/^ +1a2b3c4 +this checkout +change/);
  expect(text).toMatch(/^start +10\d ms +11\d ms +\+\d+% +SLOWER$/m);
  expect(text).toMatch(/^send .* no clear difference$/m);
  expect(text).toContain("The middle of 12 runs of each version, taken in turns.");
  const alone = timesText([{ start: 1200 }, { start: 1.26 }, { start: 400 }]);
  expect(alone).toMatch(/^start +400 ms +1\.3 ms +1\.2 s$/m);
  expect(timesText([{ start: 5 }])).toContain("From 1 run of this checkout.");
});

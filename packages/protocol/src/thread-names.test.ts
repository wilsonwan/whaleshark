import { expect, test } from "vite-plus/test";
import { findNames, findThreads, threadName, threadNameExamples } from "./index.ts";

test.each(threadNameExamples)("$says: $text", ({ text, threads, finds }) => {
  const found = findThreads(text, threads);
  expect(
    found.map(({ start, name, threads }) => ({ start, name, ids: threads.map(({ id }) => id) })),
  ).toEqual(finds);
  for (const { start, end, name } of found) expect(text.slice(start, end)).toBe(`@${name}`);
});

test("a name is the title, with the start of the id only among equal titles", () => {
  const cups = { id: "x7KdQa2Ws3Ed4Rf5Tg6Yh7", title: "Cups page" };
  const other = { id: "b9LmQa2Ws3Ed4Rf5Tg6Yh7", title: "Cups page" };
  const longer = { id: "c1LmQa2Ws3Ed4Rf5Tg6Yh7", title: "Cups page footer" };
  expect(threadName(cups, [cups, longer])).toBe("Cups page");
  expect(threadName(cups, [cups, other, longer])).toBe("Cups page (x7Kd)");
  expect(threadName(other, [cups, other, longer])).toBe("Cups page (b9Lm)");
  for (const all of [
    [cups, longer],
    [cups, other, longer],
  ])
    for (const thread of all)
      expect(findThreads(`@${threadName(thread, all)} hi`, all)[0]!.threads).toEqual([thread]);
});

test("a long text with many titles takes next to no time", () => {
  const names = Array.from({ length: 200 }, (_, at) => `Cups page ${at}`);
  const texts = ["word ", "@ ", "@Cups page x ", "`@Cups page 1` ", "``` ", "> @Cups page 1\n"].map(
    (words) => words.repeat(100_000 / words.length),
  );
  const start = performance.now();
  for (const text of texts) findNames(text, names);
  expect(performance.now() - start).toBeLessThan(1500);
  expect(findNames("@Cups page 7 ".repeat(1000), names)).toHaveLength(1000);
});

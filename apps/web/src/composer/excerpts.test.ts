import { expect, test } from "vite-plus/test";
import { joinExcerpts, quoteLinks, withExcerpts } from "./excerpts";

test("lines of a terminal go out in a fence that nothing in them can close", () => {
  const lines = (text: string) => ({ kind: "terminal", source: "Terminal 1", text }) as const;
  expect(withExcerpts([lines("$ ls\n  src")], "Why?")).toBe(
    "From Terminal 1:\n\n```\n$ ls\n  src\n```\n\nWhy?",
  );
  expect(withExcerpts([lines("a ```` b")], "")).toBe("From Terminal 1:\n\n`````\na ```` b\n`````");
});

test("each saved place covers just its own quote after other excerpts", () => {
  const one = {
    kind: "quote",
    source: "Agent",
    text: "🐋\r\nsame",
    place: { item: "first", seq: 1 },
  } as const;
  const joined = joinExcerpts([one], [{ ...one, place: { item: "second", seq: 4 } }]);
  expect(joined).toEqual([one]);
  const excerpts = [
    { kind: "comments", source: "File", text: "A comment" } as const,
    one,
    { ...one, place: { item: "second", seq: 4 } },
  ];
  const text = withExcerpts(excerpts, "> same");
  expect(
    quoteLinks(excerpts).map(({ item, start, end }) => [item, text.slice(start, end)]),
  ).toEqual([
    ["first", "> 🐋\n> same"],
    ["second", "> 🐋\n> same"],
  ]);
});

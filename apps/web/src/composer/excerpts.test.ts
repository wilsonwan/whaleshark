import { expect, test } from "vite-plus/test";
import { joinExcerpts, quoteLinks, withComment, withExcerpts } from "./excerpts";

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

const cart = {
  kind: "quote",
  source: "Agent",
  text: "cart subtotal is",
  place: { item: "a1", seq: 2 },
} as const;
const plan = { kind: "cited", source: "the plan", text: "Map the route" } as const;

test("each comment stands right below its own quote, before what stands in the box", () => {
  const excerpts = [
    { ...cart, comment: "Is exactly 5000 included?" },
    { ...plan, comment: "Do this one first." },
  ];
  expect(withExcerpts(excerpts, "Answer in one line.")).toBe(`> cart subtotal is

Is exactly 5000 included?

From the plan:

> Map the route

Do this one first.

Answer in one line.`);
  expect(withExcerpts([cart, plan], "Answer in one line.")).toBe(
    "> cart subtotal is\n\nFrom the plan:\n\n> Map the route\n\nAnswer in one line.",
  );
});

test.each([undefined, "/review"])("places leave comments out, with the command %s", (command) => {
  const excerpts = [
    { ...cart, comment: "Why?\n\nAnd since when?" },
    { ...cart, text: "free\nshipping", place: { item: "a2", seq: 5 }, comment: "Remove it" },
  ];
  const text = withExcerpts(excerpts, command ? "/review now" : "now", command);
  expect(text.startsWith(command ?? "> cart")).toBe(true);
  expect(
    quoteLinks(excerpts, command).map(({ item, start, end }) => [item, text.slice(start, end)]),
  ).toEqual([
    ["a1", "> cart subtotal is"],
    ["a2", "> free\n> shipping"],
  ]);
});

test("a comment is trimmed, has plain line ends, and is left out where it cannot be", () => {
  expect(withComment(cart, " Why?\r\n\r\nSince when?\r ")).toEqual({
    ...cart,
    comment: "Why?\n\nSince when?",
  });
  expect(withComment({ ...cart, comment: "Why?" }, " \n")).toEqual(cart);
  const lines = { kind: "terminal", source: "Terminal 1", text: "$ ls" } as const;
  expect(withComment(lines, "Why?")).toEqual(lines);
});

test("the same words stay once unless their comments differ", () => {
  const why = { ...cart, comment: "Why?" };
  const when = { ...cart, comment: "Since when?" };
  expect(joinExcerpts([cart], [why])).toEqual([why]);
  expect(joinExcerpts([why], [cart])).toEqual([why]);
  expect(joinExcerpts([why], [{ ...why }])).toEqual([why]);
  expect(joinExcerpts([why], [when])).toEqual([why, when]);
  expect(joinExcerpts([why, when], [cart, when])).toEqual([why, when]);
  expect(joinExcerpts([cart, plan], [when, why])).toEqual([when, plan, why]);
});

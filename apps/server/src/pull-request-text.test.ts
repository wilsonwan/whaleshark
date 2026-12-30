import { expect, test } from "vite-plus/test";
import { plainProposal, readProposal, readRuledCommit } from "./pull-request-text.ts";

test("custom Git subjects keep the final period and still remove wrapping quotes", () => {
  expect(readRuledCommit("“Fix search.”").message).toBe("Fix search.");
  expect(readProposal("“Fix search.”\nDetails", undefined, true)?.title).toBe("Fix search.");
});

test("JSON and two-part answers use the title rules and clean Markdown", () => {
  const title = "“Title: Fix\u0000 \u0090 it \ud800.”";
  const description = "  a \r\n \t\r\tb\u0000\udfff \u0085\n\n\nc  ";
  const expected = { title: "Fix it �", body: "a\n\n\tb�\n\n\nc" };
  expect(readProposal(" \n```json\n" + JSON.stringify({ title, description }) + "\n``` ")).toEqual(
    expected,
  );
  expect(readProposal("\n" + title + "\r" + description)).toEqual(expected);
  expect(readProposal("title")).toEqual({ title: "title", body: "" });
  for (const bad of [
    " ",
    "Title: **.**\ntext",
    "{",
    "{}",
    '{"title":"hi","description":1}',
    '{"title":false,"description":""}',
  ])
    expect(readProposal(bad)).toBeUndefined();
});

test("the answer is bounded before parsing even when the JSON would otherwise fit", () => {
  const json = '{"title":"🐋","description":""}';
  const exact = " ".repeat(20000 - Array.from(json).length) + json;
  expect(readProposal(exact)?.title).toBe("🐋");
  expect(readProposal(" " + exact)).toBeUndefined();
  expect(
    readProposal(JSON.stringify({ title: " ".repeat(10_000) + "x", description: "" })),
  ).toBeUndefined();
});

test("mentions outside code include teams and exclude addresses and punctuation", () => {
  const kept = "a@b.com .@c -@d _@e é@f 1@g @-x `a @b` ``x ` @c ``\n```ts\n@d\n```\n~~~\n@e\n~~~";
  expect(readProposal("Fix @a-b\n@bob and @types/node, (@組/abc-1) " + kept + "\n@tail")).toEqual({
    title: "Fix `@a-b`",
    body: "`@bob` and `@types/node`, (`@組/abc-1`) " + kept + "\n`@tail`",
  });
});

test("cuts keep code points and whole mention spans and prefer a full last line", () => {
  const a = "🐋";
  expect(readProposal(a.repeat(100) + "\n" + a.repeat(8000))).toEqual({
    title: a.repeat(100),
    body: a.repeat(8000),
  });
  expect(readProposal(a.repeat(101) + "\n" + a.repeat(8001))).toEqual({
    title: a.repeat(99) + "…",
    body: a.repeat(7998) + "\n…",
  });
  expect(readProposal(a.repeat(96) + " @ab\n" + a.repeat(7995) + " @org/abc")).toEqual({
    title: a.repeat(96) + "…",
    body: a.repeat(7995) + "\n…",
  });
  expect(readProposal("x\nfirst\nsecond\n" + "z".repeat(50000))?.body).toBe("first\nsecond\n…");
  expect(readProposal("x\n" + "a".repeat(7998) + "\nxx")?.body).toBe("a".repeat(7998) + "\n…");
});

test("plain proposals prefer the newest subject and list at most fifty in order", () => {
  const subjects = Array.from({ length: 51 }, (_, i) => "Title: Fix @a" + i + ".");
  const proposal = plainProposal(subjects, "session", "branch");
  expect(proposal.title).toBe("Fix `@a0`");
  expect(proposal.body.split("\n")).toEqual(
    Array.from({ length: 50 }, (_, i) => "- Fix `@a" + i + "`"),
  );
  expect(plainProposal(["."], "Session.", "branch")).toEqual({ title: "Session", body: "" });
  expect(plainProposal([], "", "@branch")).toEqual({ title: "`@branch`", body: "" });
  expect(plainProposal([], ".", "")).toEqual({ title: "Update branch", body: "" });
});

test("multiline and indented code stay intact and stray delimiters cannot consume the next mention", () => {
  const code = "`first\n@inside`\n\n    @example\n    @more";
  expect(readProposal("Title\n" + code + "\n\n@after")?.body).toBe(code + "\n\n`@after`");
  expect(readProposal("Title\nstray ` then @name")?.body).toBe("stray \\` then `@name`");
  expect(readProposal('```json\n{"title":"broken')).toBeUndefined();
  expect(readProposal('~~~json\n{"title":"ok","description":""}\n~~~')?.title).toBe("ok");
});

test.each([
  "- Edit `first\n- Ping @alice and `last",
  "1. Edit `first\n2. Ping @alice and `last",
  "1. Edit `first\n\n    Ping @alice and `last",
  "1. Edit `first\n    - Ping @alice and `last",
  "# Edit `first\nPing @alice and `last",
  "Edit `first\n> Ping @alice and `last",
  "Edit `first\n_ _ _\nPing @alice and `last",
  "- Edit `first\n  ```\n  text\n- Ping @alice and `last",
  "a|b\n-|-\nEdit `first | Ping @alice and `last",
])("inline code stays inside its Markdown block in %s", (text) => {
  expect(readProposal("Title\n" + text)?.body).toBe(text.replace("@alice", "`@alice`"));
});

test("the plain list protects each commit subject separately", () => {
  expect(plainProposal(["Edit `first", "Ping @alice and `last"], "", "").body).toBe(
    "- Edit `first\n- Ping `@alice` and `last",
  );
});

test("bidirectional formatting is removed from both fields", () => {
  const controls = "\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069";
  expect(readProposal("Fix " + controls + "text\nKeep " + controls + "this")).toEqual({
    title: "Fix text",
    body: "Keep this",
  });
});

import { expect, test } from "vite-plus/test";
import { fullText } from "../composer";
import { diffRange } from "./passages";
import type { Hunk } from "../diff";
import { commentsMessage, placeComments, type LineComment } from "./comments";

const comment = (fields: Partial<LineComment>): LineComment => ({
  id: 1,
  path: "src/checkout.ts",
  side: "new",
  line: 8,
  code: "  return 0;",
  at: "0:0:0",
  text: "Use a name for 0.",
  ...fields,
});

const hunk = (start: number, ...lines: string[]): Hunk => ({
  oldStart: start,
  newStart: start,
  lines: lines.map((line) => ({
    kind: line[0] === "+" ? "added" : line[0] === "-" ? "removed" : "context",
    text: line.slice(1),
  })),
});

test("the message has each comment with its file, its line and the line itself, in the order of the files", () => {
  const message = commentsMessage([
    comment({ id: 1, line: 12, text: "Round it.\nTo cents." }),
    comment({ id: 2, path: "README.md", line: 1, code: "", text: "Say more here." }),
    comment({ id: 3, side: "old", line: 7, text: "Why is this gone?" }),
    comment({ id: 4, path: "src/z.ts", line: null, code: "a".repeat(500), text: "Shorter." }),
  ]);
  expect(message).toBe(
    [
      "README.md, line 1\nSay more here.",
      "src/checkout.ts, removed line 7\n> return 0;\n\nWhy is this gone?",
      "src/checkout.ts, line 12\n> return 0;\n\nRound it.\nTo cents.",
      `src/z.ts, line\n> ${"a".repeat(400)}…\n\nShorter.`,
    ].join("\n\n"),
  );
});

test("a comment stays at its own line among equal ones, moves to the last equal one, and has no place once its line is gone", () => {
  const first = [hunk(3, " a", "+b", "-b")];
  const again = [hunk(3, " a", "+b")];
  const at = (row: string, fields: Partial<LineComment>) =>
    placeComments([comment({ line: 4, code: "b", at: row, ...fields })], [first, again]);
  expect([...at("0:0:1", {}).keys()]).toEqual(["0:0:1"]);
  expect([...at("9:0:0", {}).keys()]).toEqual(["1:0:1"]);
  expect([...at("9:0:0", { side: "old" }).keys()]).toEqual(["0:0:2"]);
  expect(at("0:0:1", { code: "c" }).size).toBe(0);
});

test("a picked command keeps a comment starting with a path together below its code", () => {
  const text = commentsMessage([comment({ text: "/api should return 404" })]);
  const message = fullText({
    command: "/review",
    text: "/review Check this",
    excerpts: [{ kind: "comments", source: "1 comment", text }],
    files: [],
  });
  expect(message).toBe(
    "/review\n\nsrc/checkout.ts, line 8\n> return 0;\n\n/api should return 404\n\nCheck this",
  );
});

test("ranges quote every line in source order and limit each by code point", () => {
  const long = "🛒".repeat(400);
  expect(
    commentsMessage([
      comment({ line: 6, code: "unchanged", text: "Single" }),
      comment({
        origin: "file",
        startLine: 5,
        line: 8,
        code: `  first\n\n${long}!\n${long}!`,
        text: "Round it.",
      }),
      comment({ startLine: 2, line: 3, side: "old", code: "one\ntwo", text: "Keep both." }),
    ]),
  ).toBe(
    [
      "src/checkout.ts, removed lines 2–3\n> one\n> two\n\nKeep both.",
      `src/checkout.ts, lines 5–8\n>   first\n> \n> ${long}…\n> ${long}…\n\nRound it.`,
      "src/checkout.ts, line 6\n> unchanged\n\nSingle",
    ].join("\n\n"),
  );
});

test("an old-side passage includes context but skips additions and checks every line", () => {
  const diff = hunk(5, "-old", "+new", "+more", " ", " last");
  const old = comment({ side: "old", line: 7, startLine: 5, code: "old\n\nlast", at: "0:0:4" });
  const file = { ...old, origin: "file" as const };
  expect([...placeComments([old, file], [[diff]])]).toEqual([["0:0:4", [old]]]);
  expect(placeComments([old], [[hunk(5, "-old", " other", " last")]]).size).toBe(0);
  expect(placeComments([old], [[hunk(5, "-old"), hunk(6, " ", " last")]]).size).toBe(0);
});

test("extending backwards from context follows the removed side within a hunk", () => {
  const changes = [[hunk(5, "-old", "+new", "+more", " ", " last"), hunk(8, "+other")]];
  const context = comment({ line: 8, at: "0:0:4", code: "last" });
  const removed = comment({ side: "old", line: 5, code: "old" });
  expect(diffRange(changes, context, removed)).toMatchObject({
    side: "old",
    startLine: 5,
    line: 7,
    at: "0:0:4",
    code: "old\n\nlast",
  });
  expect(diffRange(changes, context, context)).toMatchObject({
    line: 8,
    startLine: undefined,
    code: "last",
  });
  expect(diffRange(changes, context, comment({ at: "0:1:0", code: "other" }))).toBeNull();
  expect(diffRange(changes, context, { ...removed, line: null })).toBeNull();
});

import { expect, test } from "vite-plus/test";
import { fullText } from "../composer";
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

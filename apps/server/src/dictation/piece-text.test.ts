import { maxPieceTextLength } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { cutText, pieceText } from "./piece-text.ts";

describe("pieceText", () => {
  test("trims both ends and joins runs of white space into one space", () => {
    expect(pieceText("  hello \n\t world  ")).toBe("hello world");
    expect(pieceText("a  b")).toBe("a b");
  });

  test("gives an empty string for text with nothing in it", () => {
    expect(pieceText("")).toBe("");
    expect(pieceText(" \n\t ")).toBe("");
  });

  test("cuts at 4,000 characters, counting code points", () => {
    expect(maxPieceTextLength).toBe(4000);
    expect(pieceText("a".repeat(4000))).toHaveLength(4000);
    expect(pieceText("a".repeat(4001))).toBe("a".repeat(4000));
    const emoji = pieceText("\u{1f600}".repeat(4001));
    expect(Array.from(emoji)).toHaveLength(4000);
    expect(emoji.endsWith("\u{1f600}")).toBe(true);
  });

  test("white space at the ends does not count against the limit", () => {
    expect(pieceText(`${" ".repeat(100)}${"a".repeat(4000)}${" ".repeat(100)}`)).toBe(
      "a".repeat(4000),
    );
  });
});

describe("cutText", () => {
  test("keeps a text within the limit and cuts one over it", () => {
    expect(cutText("abc", 3)).toBe("abc");
    expect(cutText("abcd", 3)).toBe("abc");
    expect(cutText("", 3)).toBe("");
  });
});

import { maxPieceTextLength } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { pieceText } from "./piece-text.ts";

describe("pieceText", () => {
  test("trims both ends and joins runs of white space into one space", () => {
    expect(pieceText("  hello \n\t world  ")).toBe("hello world");
    expect(pieceText("a  b")).toBe("a b");
  });

  test("cuts at 4,000 characters, counting code points", () => {
    expect(maxPieceTextLength).toBe(4000);
    expect(pieceText("a".repeat(4000))).toHaveLength(4000);
    expect(pieceText("a".repeat(4001))).toBe("a".repeat(4000));
    const emoji = pieceText("\u{1f600}".repeat(4001));
    expect(Array.from(emoji)).toHaveLength(4000);
    expect(emoji.endsWith("\u{1f600}")).toBe(true);
  });
});

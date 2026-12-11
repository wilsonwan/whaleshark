import { describe, expect, test } from "vite-plus/test";
import { kindOf, signatureLength } from "./kinds.ts";

const bytes = (...parts: (string | number[])[]) =>
  Uint8Array.from(
    parts.flatMap((part) =>
      typeof part === "string" ? [...part].map((character) => character.charCodeAt(0)) : part,
    ),
  );

describe("the kind of an attachment", () => {
  test.each([
    ["image/png", bytes([0x89], "PNG", [0x0d, 0x0a, 0x1a, 0x0a], "rest")],
    ["image/jpeg", bytes([0xff, 0xd8, 0xff, 0xe0], "JFIF")],
    ["image/gif", bytes("GIF87a", [1, 0, 1, 0])],
    ["image/gif", bytes("GIF89a", [1, 0, 1, 0])],
    ["image/webp", bytes("RIFF", [0x24, 0, 0, 0], "WEBPVP8 ")],
  ])("%s comes from its signature", (mediaType, head) => {
    expect(kindOf(head)).toEqual({ kind: "image", mediaType });
  });

  test.each([
    ["text", bytes("hello, world\n")],
    ["a RIFF that is not WebP", bytes("RIFF", [0x24, 0, 0, 0], "WAVEfmt ")],
    ["a cut PNG signature", bytes([0x89], "PNG", [0x0d, 0x0a])],
    ["no bytes", new Uint8Array(0)],
  ])("%s is a file", (_, head) => {
    expect(kindOf(head)).toEqual({ kind: "file", mediaType: null });
  });

  test("12 bytes are enough for every signature", () => {
    expect(signatureLength).toBe(12);
    expect(kindOf(bytes("RIFF", [0, 0, 0, 0], "WEBP"))).toEqual({
      kind: "image",
      mediaType: "image/webp",
    });
  });
});

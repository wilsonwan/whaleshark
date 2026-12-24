import { describe, expect, test } from "vite-plus/test";
import { kindOf } from "./kinds.ts";

const bytes = (...parts: (string | number[])[]) =>
  Uint8Array.from(
    parts.flatMap((part) =>
      typeof part === "string" ? Array.from(Buffer.from(part, "latin1")) : part,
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
    ["a RIFF that is not WebP", bytes("RIFF", [0x24, 0, 0, 0], "WAVEfmt ")],
    ["a cut PNG signature", bytes([0x89], "PNG", [0x0d, 0x0a])],
  ])("%s is a file", (_, head) => {
    expect(kindOf(head)).toEqual({ kind: "file", mediaType: null });
  });
});

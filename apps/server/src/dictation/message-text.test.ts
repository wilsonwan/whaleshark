import { describe, expect, test } from "vite-plus/test";
import { messageText } from "./message-text.ts";

describe("message text", () => {
  test("it keeps printable ASCII and replaces every other character", () => {
    expect(messageText("ok\nnext\u0000 é 🐋", 100)).toBe("ok?next? ? ?");
  });
});

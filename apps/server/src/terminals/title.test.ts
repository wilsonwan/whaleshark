import { describe, expect, test } from "vite-plus/test";
import { terminalTitle } from "./title.ts";

describe("a terminal's title", () => {
  test("loses control and bidirectional formatting characters", () => {
    expect(terminalTitle("a\u0007b\u001bc\u009bd‮e⁦f‎g؜h\u007f")).toBe("abcdefgh");
  });

  test("is cut to 200 characters, counting each character once", () => {
    expect(terminalTitle("é".repeat(199) + "😀😀")).toBe("é".repeat(199) + "😀");
    expect(terminalTitle("x".repeat(200))).toBe("x".repeat(200));
  });

  test("is null when nothing is left", () => {
    expect(terminalTitle("")).toBeNull();
    expect(terminalTitle("‮\u0001")).toBeNull();
  });
});

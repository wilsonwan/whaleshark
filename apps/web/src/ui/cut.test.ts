import { describe, expect, test } from "vite-plus/test";
import { cut } from "./cut";

describe("cut", () => {
  test("leaves text within the limit as it is", () => {
    expect(cut("abc", 3)).toBe("abc");
    expect(cut("", 3)).toBe("");
  });

  test("does not cut inside a surrogate pair", () => {
    expect(cut("ab😀cd", 3)).toBe("ab…");
    expect(cut("ab😀cd", 4)).toBe("ab😀…");
  });
});

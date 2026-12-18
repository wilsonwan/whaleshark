import { describe, expect, test } from "vite-plus/test";
import { plainText, showControls, splitPath } from "./paths";

describe("showControls", () => {
  test("writes control characters as visible codes", () => {
    expect(showControls("a\nb\tc\rd")).toBe("a\\nb\\tc\\rd");
    expect(showControls("a\u001bb\u0000c\u007fd")).toBe("a\\x1bb\\x00c\\x7fd");
    expect(showControls("a\u0085b\u009fc")).toBe("a\\u0085b\\u009fc");
  });

  test("leaves every other character as it is", () => {
    expect(showControls("src/café 日本.ts  ")).toBe("src/café 日本.ts  ");
  });
});

describe("plainText", () => {
  test("writes bidirectional and zero-width characters as code points", () => {
    expect(plainText("a‮b​c﻿d")).toBe("a[U+202E]b[U+200B]c[U+FEFF]d");
  });

  test("writes control characters as visible codes too", () => {
    expect(plainText("a\nb‮")).toBe("a\\nb[U+202E]");
  });
});

describe("splitPath", () => {
  test("splits at the last slash", () => {
    expect(splitPath("src/ui/app.ts")).toEqual({ name: "app.ts", folder: "src/ui" });
    expect(splitPath("README.md")).toEqual({ name: "README.md", folder: "" });
  });
});

import { readFileSync } from "node:fs";
import { expect, test } from "vite-plus/test";
import { highlight, languageName } from "./highlight";

test("the module the main chunk loads imports nothing from shiki", () => {
  const text = readFileSync(new URL("./highlight.ts", import.meta.url), "utf8");
  expect(text).not.toMatch(/^import[^;]*from\s+["']shiki/m);
  expect(text).toMatch(/import\("\.\/tokenize"\)/);
});

test("a language reads as written until the highlighter has loaded, then by its name", async () => {
  expect(languageName("ts")).toBe("ts");
  expect(languageName(null)).toBe("Text");
  await highlight("ts", "const a = 1;");
  expect(languageName("ts")).toBe("TypeScript");
  expect(languageName("TS")).toBe("TypeScript");
  expect(languageName("sh")).toBe("Shell");
  expect(languageName("zorblang")).toBe("zorblang");
});

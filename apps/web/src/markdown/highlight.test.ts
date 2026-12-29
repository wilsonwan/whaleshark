import { readFileSync } from "node:fs";
import { expect, test } from "vite-plus/test";
import { bundledLanguagesInfo } from "shiki/langs";
import { languageForPath } from "../diff";
import { highlight, highlightedNow, languageName } from "./highlight";
import { languageNames } from "./tokenize";
import { withheldLanguages } from "./withheld";

test("the module the main chunk loads imports nothing from shiki", () => {
  const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");
  for (const text of [read("./highlight.ts"), read("./tokenizer.ts")])
    expect(text).not.toMatch(/^import[^;]*from\s+["'](shiki|\.\/tokenize["'])/m);
  expect(read("./tokenizer.ts")).toMatch(/import\("\.\/tokenize"\)/);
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

test("a language whose grammar is withheld stays plain text, by each of its names and in a file", async () => {
  const withheld = bundledLanguagesInfo.filter(({ id }) =>
    (withheldLanguages as readonly string[]).includes(id),
  );
  expect(withheld.map(({ id }) => id)).toEqual(withheldLanguages);
  for (const { id, aliases = [], import: load } of withheld) {
    const own = (await load()).default.find(({ name }) => name === id);
    const names = [id, ...aliases, ...(own?.aliases ?? [])];
    for (const name of [...names, id.toUpperCase()]) {
      expect(await highlight(name, "a = 1"), name).toBeNull();
      expect(highlightedNow(name, "a = 1"), name).toBeNull();
      expect(languageNames.has(name), name).toBe(false);
    }
  }
  expect(await highlight(languageForPath("notes/todo.org")!, "* Heading")).toBeNull();
  expect(await highlight(languageForPath("src/main.v")!, "fn main() {}")).toBeNull();
});

test("another language loads its grammar when its code is shown, by its alias too", async () => {
  const code = await highlight("rb", "def greet = 'hi'");
  expect(code?.flat().some(({ className }) => className === "text-syn-kw")).toBe(true);
});

test("TSX with tags colours the HTML inside a tagged template", async () => {
  const text = "const title = html`<h1>Welcome</h1>`;";
  const tokens = (await highlight("tsx-tags", text))?.flat();
  expect(languageName("tsx-tags")).toBe("TSX with Tags");
  expect(tokens?.map(({ content }) => content).join("")).toBe(text);
  expect(tokens).toContainEqual({ content: "const", className: "text-syn-kw" });
  expect(tokens).toContainEqual({ content: "h1", className: "text-syn-kw" });
});

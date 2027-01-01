import { expect, test } from "vite-plus/test";
import { derive, presets } from "./colours";
import { exportTheme, importTheme } from "./theme-file";

test("a saved theme travels as just its name, scheme and five colours", () => {
  for (const theme of [...presets.light, ...presets.dark]) {
    expect(importTheme(exportTheme(theme))).toEqual(theme);
  }
});

test("an editor file brings only matching solid colours and can have comments", () => {
  const theme = importTheme(`{
    "name":"Lake", // dark
    "colors":{
      "editor.background":"#123","foreground":"#eeeeeeff",
      "sideBar.background":"#112233","focusBorder":"#877543",
      "panel.border":"#778899","diffEditor.insertedTextBackground":"#000000",
    },
    "tokenColors":[],
  }`);
  expect(theme).toEqual({
    scheme: "dark",
    name: "Lake",
    background: "#112233",
    surface: "#112233",
    text: "#eeeeee",
    accent: "#877543",
    border: "#778899",
  });
});

test("invalid JSON, missing colours and arbitrary styles are refused with a reason", () => {
  expect(() => importTheme("{")).toThrow("JSON");
  expect(() => importTheme('{"colors":{"editor.background":"#fff"}}')).toThrow(
    "background and text",
  );
  expect(() => importTheme(JSON.stringify({ ...presets.light[1], text: "var(--accent)" }))).toThrow(
    "hex",
  );
  expect(() => importTheme(JSON.stringify({ ...presets.light[1], css: "body{}" }))).toThrow("hex");
});

test("the editor reports corrections and keeps readable choices", () => {
  const theme = presets.light[1]!;
  expect(derive(theme).changed).toBe(false);
  const { changed, adjusted } = derive({ ...theme, text: theme.surface });
  expect(changed).toBe(true);
  expect(adjusted.text).not.toBe(theme.surface);
  expect(derive(adjusted).changed).toBe(false);
});

test("short editor colours accept only fully opaque alpha", () => {
  const source = (background: string) =>
    JSON.stringify({ colors: { "editor.background": background, "editor.foreground": "#fffF" } });
  expect(importTheme(source("#123f"))).toMatchObject({ surface: "#112233", text: "#ffffff" });
  expect(() => importTheme(source("#123e"))).toThrow("solid");
});

test("editor terminal colours survive export with gaps for missing or translucent colours", () => {
  const theme = importTheme(
    JSON.stringify({
      colors: {
        "editor.background": "#fff",
        foreground: "#111",
        "terminal.ansiRed": "#800",
        "terminal.ansiBrightCyan": "#00ffff",
        "terminal.ansiBlue": "#1234",
      },
    }),
  );
  expect(theme.terminal).toHaveLength(16);
  expect(theme.terminal![1]).toBe("#880000");
  expect(theme.terminal![4]).toBeNull();
  expect(theme.terminal![14]).toBe("#00ffff");
  expect(importTheme(exportTheme(theme))).toEqual(theme);
});

test("a sidebar selection survives export with or without terminal colours", () => {
  const theme = { ...presets.light[1]!, selection: "#123456" };
  const terminal = Array<string | null>(16).fill("#abcdef");
  for (const item of [theme, { ...theme, terminal }])
    expect(importTheme(exportTheme(item))).toEqual(item);
});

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

const coast = {
  version: 1,
  name: "  Coast  ",
  appearance: "dark",
  colors: {
    background: "#def",
    surface: "#eeeeeeff",
    foreground: "#112F",
    accent: "#235",
    border: "#678",
    unknown: "ignored",
  },
};

test("version one honours appearance, trims the name and reads only the five solid colours", () => {
  const theme = importTheme(JSON.stringify(coast));
  expect(theme).toEqual({
    scheme: "dark",
    name: "Coast",
    surface: "#eeeeee",
    background: "#ddeeff",
    text: "#111122",
    accent: "#223355",
    border: "#667788",
  });
  expect(JSON.parse(exportTheme(theme))).toEqual(theme);
  const colors = {
    ...coast.colors,
    foreground: undefined,
    text: "#112",
    "editor.background": "#012",
  };
  expect(importTheme(JSON.stringify({ ...coast, colors }))).toEqual(theme);
  expect(
    importTheme(JSON.stringify({ ...coast, colors: { ...coast.colors, text: "#873" } })),
  ).toEqual({
    ...theme,
    text: "#887733",
  });
});

test("empty input, unknown versions and incomplete themes give reasons", () => {
  expect(() => importTheme(" \n ")).toThrow("JSON");
  for (const version of ["1", null, 2])
    expect(() => importTheme(JSON.stringify({ ...coast, version }))).toThrow("version");
  for (const appearance of [undefined, "blue"])
    expect(() => importTheme(JSON.stringify({ ...coast, appearance }))).toThrow("appearance");
  for (const name of [undefined, "  ", "x".repeat(65)])
    expect(() => importTheme(JSON.stringify({ ...coast, name }))).toThrow("name");
  for (const key of ["background", "surface", "foreground", "accent", "border"])
    expect(() =>
      importTheme(JSON.stringify({ ...coast, colors: { ...coast.colors, [key]: "#eeeeeeaa" } })),
    ).toThrow("solid");
});

const editor = {
  name: "Bramble",
  appearance: "light",
  colors: {
    "editor.background": "#000",
    "editor.foreground": "#fed",
    "sideBar.background": "#011",
    "panel.border": "#421",
    focusBorder: "#97a",
    "terminal.ansiBlue": "#428",
    "terminal.ansiBrightWhite": "#ffe",
  },
};

test("editor rules follow scope boundaries and the last applicable value for each property", () => {
  const theme = importTheme(
    JSON.stringify({
      ...editor,
      include: "./ignored.json",
      tokenColors: [
        { scope: "keyword, storage.type, string.quoted", settings: { foreground: "#a61" } },
        {
          scope: ["entity.name.function", "support.type.ts, comment"],
          settings: { foreground: "#123456ff" },
        },
        { scope: "comment.line", settings: { fontStyle: "bold italic" } },
        { scope: ["storage.modifier", "support.function.js"], settings: { foreground: "#b9f" } },
        { scope: "keyword.control", settings: { foreground: "#422" } },
        { scope: "constant.numeric.integer", settings: { foreground: "#146f" } },
        { scope: "entity.name.class.ts", settings: { foreground: "#176" } },
        { scope: "comment", settings: { foreground: "#383838" } },
        {
          scope: "commentary, keywordish, source.js string, string - variable",
          settings: { foreground: "#efe", fontStyle: "" },
        },
        { scope: "keyword", settings: { foreground: "var(--accent)" } },
        { scope: "comment", settings: { foreground: "#abcd" } },
        { scope: ["keyword", 9], settings: null },
        null,
      ],
    }),
  );
  expect(theme.scheme).toBe("light");
  expect(theme.syntax).toEqual({
    keyword: "#442222",
    function: "#bb99ff",
    string: "#aa6611",
    type: "#117766",
    number: "#114466",
    comment: "#383838",
    italicComments: true,
  });
  expect(theme.terminal?.[4]).toBe("#442288");
  expect(theme.terminal?.[5]).toBeNull();
  expect(theme.terminal?.[15]).toBe("#ffffee");
  const saved = exportTheme(theme);
  expect(JSON.parse(saved).tokenColors).toHaveLength(6);
  expect(importTheme(saved)).toEqual(theme);
});

test("a style alone survives export and later comment styles can turn italics off", () => {
  const colors = { "editor.background": "#ffe", foreground: "#213" };
  for (const fontStyle of ["", "bold", "italic"]) {
    const theme = importTheme(
      JSON.stringify({
        colors,
        tokenColors: [
          { scope: "comment", settings: { fontStyle: "italic" } },
          { scope: "comment.block", settings: { fontStyle } },
        ],
      }),
    );
    expect(theme.syntax).toEqual({ italicComments: fontStyle === "italic" });
    expect(importTheme(exportTheme(theme))).toEqual(theme);
  }
  expect(
    importTheme(JSON.stringify({ colors, tokenColors: "./ignored.json" })).syntax,
  ).toBeUndefined();
});

test.each(["1.0.0", 1, 2])("editor colours take precedence over file version %s", (version) => {
  const theme = importTheme(
    JSON.stringify({
      version,
      colors: { "editor.background": "#142", "editor.foreground": "#eef" },
      tokenColors: [{ scope: "string", settings: { foreground: "#ffe" } }],
    }),
  );
  expect(theme).toMatchObject({
    scheme: "dark",
    surface: "#114422",
    text: "#eeeeff",
    syntax: { string: "#ffffee" },
  });
});

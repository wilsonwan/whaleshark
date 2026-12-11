import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import {
  convertTokens,
  cssLimit,
  nonPairColourTokens,
  writeTokens,
} from "./android-tokens-convert.ts";

const realCss = new URL("../apps/web/src/theme/tokens.css", import.meta.url);
const tokensTest = new URL("../apps/web/src/theme/tokens.test.ts", import.meta.url);

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ws-tokens-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("three tokens give exactly the expected Kotlin", () => {
  const css = `:root {
  --bg-canvas: light-dark(#ffffff, #101216);
  --bg-surface-2:light-dark( #EDEFF3 ,#1d222b );
  --accent: light-dark(#1D5BD6, #5b9bff);
}
`;
  expect(convertTokens(css).kotlin).toBe(`package io.github.wilsonwan.whaleshark.theme

import androidx.compose.ui.graphics.Color

class ColorToken(val cssName: String, val light: Color, val dark: Color)

object ColorTokens {
  val bgCanvas = ColorToken("--bg-canvas", light = Color(0xFFFFFFFF), dark = Color(0xFF101216))
  val bgSurface2 = ColorToken("--bg-surface-2", light = Color(0xFFEDEFF3), dark = Color(0xFF1D222B))
  val accent = ColorToken("--accent", light = Color(0xFF1D5BD6), dark = Color(0xFF5B9BFF))
  val entries: List<ColorToken> = listOf(bgCanvas, bgSurface2, accent)
}
`);
});

test("the listed colour tokens and tokens that hold no colour are skipped once each and listed", () => {
  const css = `--a: light-dark(#111111, #222222);
--shadow-float: 0 1px light-dark(rgb(0 0 0 / 0.1), rgb(0 0 0 / 0.5));
--backdrop: light-dark(rgb(1 2 3 / 0.2), rgb(0 0 0 / 0.5));
--btn-primary-bg-hover: color-mix(in srgb, var(--a) 86%, var(--b));
--font: "Geist", system-ui;
--font: system-ui;
--radius-*: initial;
`;
  const { kotlin, skipped } = convertTokens(css);
  expect(skipped).toEqual([
    "--shadow-float",
    "--backdrop",
    "--btn-primary-bg-hover",
    "--font",
    "--radius-*",
  ]);
  expect(kotlin).not.toContain("backdrop");
});

test.each([
  ["light-dark() of oklch()", "--x: light-dark(oklch(0.5 0.1 250), oklch(0.8 0.1 250));"],
  ["rgb()", "--y: rgb(1 2 3);"],
  ["rgba()", "--y: rgba(1, 2, 3, 0.5);"],
  ["hsl()", "--y: hsl(210 50% 40%);"],
  ["oklch()", "--y: oklch(0.5 0.1 250);"],
  ["color()", "--y: color(display-p3 1 0 0);"],
  ["color-mix()", "--y: color-mix(in srgb, red 50%, blue);"],
  ["a shadow with light-dark()", "--y: 0 1px light-dark(rgb(0 0 0 / 0.1), rgb(0 0 0 / 0.5));"],
])("an unlisted token written as %s fails and names its line", (_name, line) => {
  const css = `--ok: light-dark(#111111, #222222);\n${line}\n`;
  expect(() => convertTokens(css)).toThrow(/^line 2: a colour token written another way/);
});

test.each([...nonPairColourTokens.keys()])(
  "taking %s off the list makes the real tokens.css fail",
  (name) => {
    const css = readFileSync(realCss, "utf8");
    const list = new Map([...nonPairColourTokens].filter(([listed]) => listed !== name));
    expect(convertTokens(css).skipped).toContain(name);
    expect(() => convertTokens(css, list)).toThrow(new RegExp(`a colour token .*${name}:`));
  },
);

test.each([
  ["a three-digit hex", "--a: light-dark(#abc, #def);"],
  ["an eight-digit hex", "--a: light-dark(#aabbccdd, #112233);"],
  ["a bare hex", "--a: #aabbcc;"],
  ["a hex after a shadow", "--a: 0 1px #aabbcc;"],
  ["a colour name", "--a: light-dark(red, blue);"],
  ["a missing semicolon", "--a: light-dark(#abc, #def)"],
])("%s fails and names its line", (_name, line) => {
  const css = `/* a
  comment */
--ok: light-dark(#111111, #222222);
${line}
`;
  expect(() => convertTokens(css)).toThrow(
    new RegExp(`line 4: a colour token written another way.*${line.replace(/[()#]/g, ".")}`),
  );
});

test("a token that is commented out is not read", () => {
  const css = "/* --a: #abc; */\n--b: light-dark(#111111, #222222);\n";
  expect(convertTokens(css).kotlin).toContain("val b =");
});

test("a name that is not lower case fails", () => {
  expect(() => convertTokens("--Bg: light-dark(#111111, #222222);")).toThrow(/line 1.*--Bg/);
});

test("a colour token defined twice fails", () => {
  const css = "--a: light-dark(#111111, #222222);\n--a: light-dark(#111111, #222222);\n";
  expect(() => convertTokens(css)).toThrow(/line 2: --a is defined twice/);
});

test("two names that become the same Kotlin name fail", () => {
  const css = "--a-b: light-dark(#111111, #222222);\n--a--b: light-dark(#111111, #222222);\n";
  expect(() => convertTokens(css)).toThrow(/line 2/);
});

test("a stylesheet with no colour token fails", () => {
  expect(() => convertTokens("--font: system-ui;")).toThrow(/no colour tokens/);
});

test("a file over 64 KiB fails and one at 64 KiB is read", () => {
  const css = join(root, "tokens.css");
  const line = "--a: light-dark(#111111, #222222);\n";
  writeFileSync(css, line + " ".repeat(cssLimit - line.length));
  expect(writeTokens(css, join(root, "ok", "Tokens.kt"))).toEqual([]);
  writeFileSync(css, line + " ".repeat(cssLimit - line.length + 1));
  expect(() => writeTokens(css, join(root, "over", "Tokens.kt"))).toThrow(/larger than 65536/);
  expect(existsSync(join(root, "over"))).toBe(false);
});

test("the real tokens.css converts, and lists every token tokens.test.ts lists", () => {
  const out = join(root, "deep", "folder", "ColorTokens.kt");
  const skipped = writeTokens(realCss.pathname, out);
  const kotlin = readFileSync(out, "utf8");

  const source = readFileSync(tokensTest, "utf8");
  const record = /const colourTokens[^=]*=\s*\{([\s\S]*?)\n\};/.exec(source)?.[1] ?? "";
  const listed = [...record.matchAll(/"(--[a-z0-9-]+)":\s*\[\s*"([^"]+)",\s*"([^"]+)"\s*\]/g)];
  expect(listed.length).toBeGreaterThan(30);
  for (const [, name, light, dark] of listed) {
    if (/^#[0-9a-f]{6}$/.test(light!) && /^#[0-9a-f]{6}$/.test(dark!)) {
      const color = (hex: string) => `Color(0xFF${hex.slice(1).toUpperCase()})`;
      expect(kotlin).toContain(`("${name}", light = ${color(light!)}, dark = ${color(dark!)})`);
    } else {
      expect(skipped, `${name} is skipped`).toContain(name);
    }
  }
  expect(skipped).toEqual(expect.arrayContaining(["--shadow-float", "--backdrop"]));
});

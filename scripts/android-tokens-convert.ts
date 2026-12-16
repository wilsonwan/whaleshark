import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { readBounded } from "./android-bounded-read.ts";

export const cssLimit = 64 * 1024;

export interface Converted {
  kotlin: string;
  skipped: string[];
}

/**
 * The tokens of tokens.css that hold a colour but no `light-dark(#rrggbb, #rrggbb)` pair, with why
 * each has no Kotlin form. Any other declaration that holds a colour and does not convert fails.
 */
export const nonPairColourTokens: ReadonlyMap<string, string> = new Map([
  ["--shadow-float", "a whole box shadow, whose colour part alone switches with light-dark()"],
  ["--composer-shadow-1", "rgb() colours with an alpha, which the pair form has no place for"],
  ["--composer-shadow-2", "rgb() colours with an alpha, which the pair form has no place for"],
  ["--backdrop", "rgb() colours with an alpha, which the pair form has no place for"],
  ["--composer-shadow-1", "an rgb() colour with an alpha, like the backdrop"],
  ["--composer-shadow-2", "an rgb() colour with an alpha, like the backdrop"],
  ["--btn-primary-bg-hover", "a color-mix() of two other tokens, worked out by the browser"],
]);

const colourForm = /light-dark\(|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\(|#/i;
const lightDark = /^light-dark\(\s*#([0-9a-f]{6})\s*,\s*#([0-9a-f]{6})\s*\)$/i;
const declaration = /^\s*(--[^\s:]+)\s*:\s*(.*?)\s*;?\s*$/;

/** Turns the `light-dark(#rrggbb, #rrggbb)` tokens of a stylesheet into Kotlin source. */
export function convertTokens(
  css: string,
  nonPairTokens: ReadonlyMap<string, string> = nonPairColourTokens,
): Converted {
  const lines = blankOutComments(css).split(/\r?\n/);
  const tokens: { name: string; cssName: string; light: string; dark: string }[] = [];
  const skipped = new Set<string>();
  lines.forEach((line, index) => {
    const found = declaration.exec(line);
    if (!found) return;
    const [, cssName, value] = found as unknown as [string, string, string];
    const pair = lightDark.exec(value);
    if (pair) {
      if (!/^--[a-z][a-z0-9-]*$/.test(cssName)) {
        throw new Error(`line ${index + 1}: ${cssName} is not a name this script converts`);
      }
      const name = lowerCamel(cssName);
      if (tokens.some((token) => token.name === name)) {
        throw new Error(`line ${index + 1}: ${cssName} is defined twice`);
      }
      tokens.push({ name, cssName, light: pair[1]!, dark: pair[2]! });
    } else if (colourForm.test(value) && !nonPairTokens.has(cssName)) {
      throw new Error(
        `line ${index + 1}: a colour token written another way, not as light-dark(#rrggbb, #rrggbb): ${line.trim()}`,
      );
    } else {
      skipped.add(cssName);
    }
  });
  if (tokens.length === 0) throw new Error("The stylesheet has no colour tokens");

  const color = (hex: string) => `Color(0xFF${hex.toUpperCase()})`;
  const kotlin = [
    "package io.github.wilsonwan.whaleshark.theme",
    "",
    "import androidx.compose.ui.graphics.Color",
    "",
    "class ColorToken(val cssName: String, val light: Color, val dark: Color)",
    "",
    "object ColorTokens {",
    ...tokens.map(
      (token) =>
        `  val ${token.name} = ColorToken("${token.cssName}", light = ${color(token.light)}, dark = ${color(token.dark)})`,
    ),
    `  val entries: List<ColorToken> = listOf(${tokens.map((token) => token.name).join(", ")})`,
    "}",
    "",
  ].join("\n");
  return { kotlin, skipped: [...skipped] };
}

function blankOutComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ""));
}

function lowerCamel(cssName: string): string {
  return cssName
    .slice(2)
    .split("-")
    .map((part, index) => (index === 0 ? part : part.charAt(0).toUpperCase() + part.slice(1)))
    .join("");
}

/** Writes the Kotlin file, creating its folder, and returns the names of the tokens it skipped. */
export function writeTokens(cssPath: string, outPath: string): string[] {
  const { kotlin, skipped } = convertTokens(readBounded(cssPath, cssLimit).toString());
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, kotlin);
  return skipped;
}

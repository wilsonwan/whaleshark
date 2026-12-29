import { fileURLToPath } from "node:url";
import { pageRanges } from "./font-ranges.ts";

const rangeModule = fileURLToPath(new URL("./font-ranges.ts", import.meta.url)).replaceAll(
  "\\",
  "/",
);

export function loadFontRanges(id: string) {
  if (id.split("?")[0] === rangeModule)
    return `export const pageRanges = ${JSON.stringify(pageRanges)};`;
}

const weightSheet =
  /\/@fontsource-variable\/(?:geist|geist-mono|inter|jetbrains-mono)\/wght\.css(?:\?|$)/;

// Fontsource 6 includes a separate extra symbol set in each weight stylesheet.
export function fontStyles(css: string, id: string) {
  if (!weightSheet.test(id)) return;
  return css.replace(/@font-face\s*\{[^{}]*-extra-wght-normal\.woff2[^{}]*\}/g, "");
}

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const resolve = createRequire(import.meta.url).resolve;

function ranges(id: string) {
  const sheet = readFileSync(resolve(`@fontsource-variable/${id}/wght.css`), "utf8");
  const faces = sheet.split("@font-face");
  function range(subset: string) {
    const file = `${id}-${subset}-wght-normal.woff2`;
    const face = faces.find((rule) => rule.includes(`/${file}`));
    const value = face?.match(/unicode-range:\s*([^;{}]+)/)?.[1].trim();
    if (!value) throw new Error(`Missing unicode-range for ${file}`);
    return value;
  }
  return { latin: range("latin"), extended: range("latin-ext") };
}

export const pageRanges = {
  "Geist Variable": ranges("geist"),
  "Geist Mono Variable": ranges("geist-mono"),
  "Inter Variable": ranges("inter"),
  "JetBrains Mono Variable": ranges("jetbrains-mono"),
};

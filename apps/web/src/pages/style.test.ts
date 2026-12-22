import { readFileSync } from "node:fs";
import { expect, test } from "vite-plus/test";
import { visualColours } from "@whaleshark/protocol";
import { colourTokens } from "./style";
import { facesOf } from "./fonts";

const css = readFileSync(new URL("../theme/tokens.css", import.meta.url), "utf8");

test("every colour a page can use comes from a token of the theme", () => {
  expect(Object.keys(colourTokens)).toEqual([...visualColours]);
  for (const token of Object.values(colourTokens))
    expect(css).toMatch(new RegExp(`\\s${token}:\\s*light-dark\\(`));
});

test("a page gets every font the app bundles and nothing for the system's", async () => {
  const lists = new Set(
    [...css.matchAll(/--font-(?:sans|mono): ([^;]+);/g)].map(([, list]) => list!),
  );
  expect(lists.size).toBeGreaterThan(4);
  for (const list of lists) {
    const faces = await facesOf(list);
    const family = /^"([^"]+)"/.exec(list)?.[1];
    expect(faces.map((face) => face.family)).toEqual(family ? [family, family] : []);
    for (const face of faces) expect(face.range).toMatch(/^U\+/);
  }
});

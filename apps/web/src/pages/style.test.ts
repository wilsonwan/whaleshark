import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { expect, test } from "vite-plus/test";
import { visualColours, visualFontCss, visualStyleSchema } from "@whaleshark/protocol";
import { fontStyles, loadFontRanges } from "../../font-styles";
import { pageRanges } from "../../font-ranges";
import { colourTokens } from "./style";
import { facesOf } from "./fonts";

const css = readFileSync(new URL("../theme/tokens.css", import.meta.url), "utf8");
const resolve = createRequire(import.meta.url).resolve;
const styles = readFileSync(new URL("../styles.ts", import.meta.url), "utf8");
const shared = ["cyrillic", "cyrillic-ext", "latin", "latin-ext", "vietnamese"];
const fonts = [
  { id: "geist", family: "Geist Variable", weight: "100 900", subsets: shared },
  {
    id: "geist-mono",
    family: "Geist Mono Variable",
    weight: "100 900",
    subsets: [...shared, "symbols2"],
  },
  {
    id: "inter",
    family: "Inter Variable",
    weight: "100 900",
    subsets: [...shared, "greek", "greek-ext"],
  },
  {
    id: "jetbrains-mono",
    family: "JetBrains Mono Variable",
    weight: "100 800",
    subsets: [...shared, "greek"],
  },
];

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

test("the browser gets the page ranges without the stylesheet reader", async () => {
  const id = resolve("../../font-ranges.ts").replaceAll("\\", "/");
  const source = loadFontRanges(id)!;
  expect(source).not.toContain("node:");
  const data = await import(`data:text/javascript,${encodeURIComponent(source)}`);
  expect(data.pageRanges).toEqual(pageRanges);
  expect(loadFontRanges(id + "?v=1")).toBe(source);
  expect(loadFontRanges(resolve("./fonts.ts"))).toBeUndefined();
  expect(fontStyles("@font-face {}", "/other/wght.css")).toBeUndefined();
});

test.each(fonts)(
  "$family keeps its normal weights and local script files",
  async ({ id, family, weight, subsets }) => {
    const entry = `@fontsource-variable/${id}/wght.css`;
    expect(styles).toContain(`import "${entry}"`);
    const path = resolve(entry);
    const source = readFileSync(path, "utf8");
    const sheet = fontStyles(source, path.replaceAll("\\", "/"))!;
    expect(fontStyles(source, path.replaceAll("\\", "/") + "?v=1")).toBe(sheet);
    const rules = [...sheet.matchAll(/@font-face\s*\{([^}]+)\}/g)];
    expect(rules).toHaveLength(subsets.length);
    const files = new Map<string, string>();
    for (const [, rule] of rules) {
      expect(rule).toContain(`font-family: '${family}'`);
      expect(rule).toContain("font-style: normal");
      expect(rule).toContain(`font-weight: ${weight}`);
      const file = /url\(\.\/files\/([^/)]+)\)/.exec(rule)![1];
      const range = /unicode-range:\s*([^;]+)/.exec(rule)![1];
      const data = readFileSync(join(dirname(path), "files", file));
      expect(data.toString("ascii", 0, 4)).toBe("wOF2");
      files.set(file, range);
    }
    expect([...files.keys()].sort()).toEqual(
      subsets.map((s) => `${id}-${s}-wght-normal.woff2`).sort(),
    );
    const faces = await facesOf(`"${family}", monospace`);
    expect(visualStyleSchema.shape.faces.safeParse(faces).success).toBe(true);
    for (const [index, subset] of ["latin-ext", "latin"].entries()) {
      const file = `${id}-${subset}-wght-normal.woff2`;
      const face = faces[index];
      expect(face.range).toBe(files.get(file));
      const bytes = readFileSync(join(dirname(path), "files", file));
      expect(Buffer.from(face.data.split(",")[1], "base64").equals(bytes)).toBe(true);
      expect(visualFontCss(faces)).toContain(`unicode-range:${face.range}`);
    }
  },
);

test("only the first family supplies a page's fonts", async () => {
  const faces = await facesOf('"Geist Variable"');
  expect(await facesOf("  'Geist Variable', sans-serif")).toEqual(faces);
  expect(await facesOf("Geist Variable, sans-serif")).toEqual(faces);
  expect(await facesOf('system-ui, "Geist Variable"')).toEqual([]);
  expect(await facesOf('"Geist Variable" suffix')).toEqual([]);
});

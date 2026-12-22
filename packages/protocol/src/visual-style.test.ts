import { expect, test } from "vite-plus/test";
import {
  visualBaseStyle,
  visualColours,
  visualStyleSchema,
  visualVariables,
  type VisualStyle,
} from "./visual-style.ts";

const style: VisualStyle = {
  scheme: "dark",
  colours: Object.fromEntries(
    visualColours.map((name, index) => [name, `rgb(${index}, 0, 0)`]),
  ) as VisualStyle["colours"],
  font: '"Geist Variable", system-ui, sans-serif',
  mono: "monospace",
  radius: 5,
  textSize: 14,
  lineHeight: 1.6,
  faces: [
    {
      family: "Geist Variable",
      data: "data:font/woff2;base64,AAAA",
      range: "U+0000-00FF,U+0131",
    },
  ],
};

test("a page can use exactly the variables the protocol promises", () => {
  expect(visualVariables).toEqual([
    "--bg",
    "--surface",
    "--text",
    "--muted",
    "--line",
    "--accent",
    "--on-accent",
    "--accent-soft",
    "--good",
    "--warning",
    "--bad",
    "--chart-1",
    "--chart-2",
    "--chart-3",
    "--chart-4",
    "--chart-5",
    "--chart-6",
    "--font",
    "--mono",
    "--radius",
  ]);
  const css = visualBaseStyle(style);
  const defined = [...css.matchAll(/[{;](--[\w-]+):/g)].map(([, name]) => name);
  expect(defined).toEqual([...visualVariables]);
});

test("the base style is one layer without a margin or a background, in the app's type", () => {
  expect(visualStyleSchema.parse(style)).toEqual(style);
  const css = visualBaseStyle(style);
  const [faces, layer] = css.split("@layer whaleshark{");
  expect(faces).toContain('@font-face{font-family:"Geist Variable"');
  expect(layer).toContain("color-scheme:dark");
  expect(layer).toContain("background:transparent");
  expect(layer).toContain("color:var(--text)");
  expect(layer).toContain("font-family:var(--font)");
  expect(layer).toContain("font-size:14px;line-height:1.6");
  expect(layer).toContain("body{margin:0}");
  expect(css).not.toContain("!important");
});

test.each([
  { scheme: "blue" },
  { colours: { ...style.colours, "--bg": "red;}</style>" } },
  { colours: { ...style.colours, "--bg": "url(https://example.test/)" } },
  { colours: { ...style.colours, "--other": "#fff" } },
  { colours: { "--bg": "#fff" } },
  { font: "x;}body{" },
  { mono: "x</style>" },
  { radius: -1 },
  { radius: Number.NaN },
  { textSize: 0 },
  { lineHeight: 40 },
  { faces: [{ ...style.faces[0], data: "https://example.test/a.woff2" }] },
  { faces: [{ ...style.faces[0], family: 'a"' }] },
  { faces: [{ ...style.faces[0], range: "U+0;}" }] },
  { faces: Array(9).fill(style.faces[0]) },
  { more: 1 },
])("a style with %j is refused", (change) => {
  expect(visualStyleSchema.safeParse({ ...style, ...change }).success).toBe(false);
});

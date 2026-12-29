import { readFileSync } from "node:fs";
import { expect, test } from "vite-plus/test";
import { derive, presets } from "./colours";

type Triple = readonly [number, number, number];
type Matrix = readonly [Triple, Triple, Triple];

/*
  Each kind of colour blindness at full strength, on linear RGB, from Machado, Oliveira and
  Fernandes, "A Physiologically-based Model for Simulation of Color Vision Deficiency" (2009).
*/
const sight: Record<string, Matrix> = {
  full: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
};

const css = readFileSync(new URL("./tokens.css", import.meta.url), "utf8");

function pair(name: string): string[] {
  const value = new RegExp(`${name}:\\s*light-dark\\(([^)]+)\\)`).exec(css);
  return value![1]!.split(",").map((colour) => colour.trim());
}

const linear = (channel: number) =>
  channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;

const parse = (hex: string) =>
  [1, 3, 5].map((at) => linear(parseInt(hex.slice(at, at + 2), 16) / 255)) as unknown as Triple;

const seen = (matrix: Matrix, [r, g, b]: Triple) =>
  matrix.map(([x, y, z]) => Math.min(1, Math.max(0, x * r + y * g + z * b))) as unknown as Triple;

const luminance = ([r, g, b]: Triple) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

function contrast(a: Triple, b: Triple) {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high! + 0.05) / (low! + 0.05);
}

function lab([r, g, b]: Triple): Triple {
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047);
  const y = f(luminance([r, g, b]));
  const z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

const radians = Math.PI / 180;

/** CIEDE2000, where 1 is about the smallest difference a person can see side by side. */
function difference([l1, a1, b1]: Triple, [l2, a2, b2]: Triple) {
  const meanChroma = (Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2;
  const power = meanChroma ** 7;
  const stretch = 1 + 0.5 * (1 - Math.sqrt(power / (power + 25 ** 7)));
  const c1 = Math.hypot(a1 * stretch, b1);
  const c2 = Math.hypot(a2 * stretch, b2);
  const hue = (a: number, b: number) => (Math.atan2(b, a * stretch) / radians + 360) % 360;
  const h1 = hue(a1, b1);
  const h2 = hue(a2, b2);
  const turn = ((h2 - h1 + 540) % 360) - 180;
  const deltaHue = 2 * Math.sqrt(c1 * c2) * Math.sin((turn / 2) * radians);
  const h = h1 + turn / 2;
  const l = (l1 + l2) / 2 - 50;
  const c = (c1 + c2) / 2;
  const cos = (factor: number, offset: number) => Math.cos((factor * h + offset) * radians);
  const t = 1 - 0.17 * cos(1, -30) + 0.24 * cos(2, 0) + 0.32 * cos(3, 6) - 0.2 * cos(4, -63);
  const lightness = (l2 - l1) / (1 + (0.015 * l * l) / Math.sqrt(20 + l * l));
  const chroma = (c2 - c1) / (1 + 0.045 * c);
  const hueTerm = deltaHue / (1 + 0.015 * c * t);
  const around = (((h % 360) + 360) % 360) - 275;
  const rotation =
    -2 *
    Math.sqrt(c ** 7 / (c ** 7 + 25 ** 7)) *
    Math.sin(60 * Math.exp(-((around / 25) ** 2)) * radians);
  return Math.sqrt(lightness ** 2 + chroma ** 2 + hueTerm ** 2 + rotation * chroma * hueTerm);
}

test("the colour difference matches the published reference pairs", () => {
  expect(difference([50, 2.6772, -79.7751], [50, 0, -82.7485])).toBeCloseTo(2.0425, 4);
  expect(difference([50, 2.5, 0], [73, 25, -18])).toBeCloseTo(27.1492, 4);
  expect(difference([22.7233, 20.0904, -46.694], [23.0331, 14.973, -42.5619])).toBeCloseTo(
    2.0373,
    4,
  );
});

test.each([
  ["light", 0],
  ["dark", 1],
] as const)("the chart colours stay apart for every kind of sight in %s", (_scheme, side) => {
  const colours = [1, 2, 3, 4, 5, 6].map((n) => parse(pair(`--chart-${n}`)[side]!));
  const canvas = parse(pair("--bg-sheet")[side]!);
  for (const colour of colours) expect(contrast(colour, canvas)).toBeGreaterThanOrEqual(3);
  for (const matrix of Object.values(sight)) {
    const labs = colours.map((colour) => lab(seen(matrix, colour)));
    for (let a = 0; a < labs.length; a++)
      for (let b = a + 1; b < labs.length; b++)
        expect(difference(labs[a]!, labs[b]!)).toBeGreaterThanOrEqual(b === a + 1 ? 20 : 12);
  }
});

test.each([
  ["light", 0],
  ["dark", 1],
] as const)("the parts of a turn stay apart from their neighbours in %s", (_scheme, side) => {
  const parts = ["agent", "tests", "tools", "first", "person"];
  const colours = parts.map((part) => parse(pair(`--time-${part}`)[side]!));
  for (const matrix of Object.values(sight)) {
    const labs = colours.map((colour) => lab(seen(matrix, colour)));
    labs.slice(1).forEach((own, index) => {
      expect(difference(own, labs[index]!)).toBeGreaterThanOrEqual(12);
    });
  }
});

test.each([
  ["light", 0],
  ["dark", 1],
] as const)("blue and orange changes stay apart for every kind of sight in %s", (_scheme, side) => {
  const theme = (["light", "dark"] as const)[side];
  const own = (name: string) => pair(name)[side]!;
  const themes = [
    ["bg", "fg", "word"].map((part) => [own(`--diff-blue-${part}`), own(`--diff-orange-${part}`)]),
    ...presets[theme].slice(1).map((preset) => {
      const { tokens } = derive(preset, "blue-orange");
      return ["bg", "fg", "word"].map((part) => [
        tokens[`--diff-add-${part}`]!,
        tokens[`--diff-del-${part}`]!,
      ]);
    }),
  ];
  for (const matrix of Object.values(sight))
    for (const parts of themes) {
      const apart = parts.map((part) => {
        const [added, removed] = part.map((colour) => lab(seen(matrix, parse(colour))));
        return difference(added!, removed!);
      });
      expect(apart[0]).toBeGreaterThanOrEqual(5);
      expect(apart[1]).toBeGreaterThanOrEqual(20);
      expect(apart[2]).toBeGreaterThanOrEqual(12);
    }
});

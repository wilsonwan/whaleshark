import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import {
  agentMarks,
  folderIconsKotlin,
  lucideIcons,
  marksKotlin,
  ownIcons,
  pathData,
  readMark,
  writeIcons,
  writeMarks,
  writeMissionIcons,
  type Shape,
} from "./android-icons-convert.ts";
import { missionIcons } from "../packages/protocol/src/mission-icons.ts";
import { folderMarkColors } from "../packages/protocol/src/folder-marks.ts";

test("the phone gets the protocol's folder palette, symbols and emoji rules", () => {
  const kotlin = folderIconsKotlin();
  const colors = kotlin.split("\n").filter((line) => line.startsWith("    FolderMarkColor("));
  expect(colors).toEqual(
    folderMarkColors.map(
      ({ name, light, dark }) =>
        `    FolderMarkColor("${name}", 0xff${light.slice(1)}L, 0xff${dark.slice(1)}L),`,
    ),
  );
  for (const { icon } of missionIcons) expect(kotlin).toContain(`FolderSymbol("${icon}",`);
  expect(kotlin).toContain("Regex(");
  expect(kotlin).not.toContain("\\p{Emoji");
});

test("each shape becomes path data", () => {
  expect(pathData(["path", { d: "M7 12h5" }])).toBe("M7 12h5");
  expect(pathData(["line", { x1: "8", x2: "16", y1: "21", y2: "20" }])).toBe("M8 21L16 20");
  expect(pathData(["circle", { cx: "9", cy: "8", r: "2" }])).toBe(
    "M7 8a2 2 0 1 0 4 0a2 2 0 1 0 -4 0Z",
  );
  expect(pathData(["ellipse", { cx: "12", cy: "5", rx: "9", ry: "3" }])).toBe(
    "M3 5a9 3 0 1 0 18 0a9 3 0 1 0 -18 0Z",
  );
  expect(pathData(["polyline", { points: "3 7 12 13 21 7" }])).toBe("M3 7 12 13 21 7");
  expect(pathData(["rect", { x: "2", y: "3", width: "20", height: "14", rx: "2" }])).toBe(
    "M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1 -2 2h-16a2 2 0 0 1 -2 -2v-10a2 2 0 0 1 2 -2Z",
  );
});

test.each<[string, Shape]>([
  ["an unknown shape", ["polygon", { points: "1 2" }]],
  ["a path that holds more than path data", ["path", { d: 'M1 1"' }]],
  ["a missing number", ["line", { x1: "8", x2: "16", y1: "21" }]],
  ["two corner radii", ["rect", { x: "2", y: "3", width: "9", height: "9", rx: "2", ry: "1" }]],
])("%s fails", (_name, shape) => {
  expect(() => pathData(shape)).toThrow();
});

test("the installed Lucide has every icon", async () => {
  const folder = mkdtempSync(join(tmpdir(), "ws-icons-"));
  try {
    const out = join(folder, "deep", "LineIcons.kt");
    await writeIcons(out);
    const kotlin = readFileSync(out, "utf8");
    for (const name of [...Object.keys(lucideIcons), ...Object.keys(ownIcons)]) {
      expect(kotlin).toContain(`val ${name} = lineIcon("${name}", "`);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("the installed Lucide has the icon of every row for projects", async () => {
  const folder = mkdtempSync(join(tmpdir(), "ws-mission-icons-"));
  try {
    const out = join(folder, "deep", "MissionPictures.kt");
    await writeMissionIcons(missionIcons, out);
    const rows = readFileSync(out, "utf8")
      .split("\n")
      .filter((line) => line.startsWith("  MissionPicture("));
    expect(rows).toHaveLength(missionIcons.length);
    for (const [index, { emoji, icon, label, color, words }] of missionIcons.entries())
      expect(rows[index]).toMatch(
        new RegExp(
          `^  MissionPicture\\("${emoji}", "${icon}", "${label}", MissionColor\\.${color.toUpperCase()}, "${words.join(" ")}"(, "[\\w\\s.,-]+")+\\),$`,
          "u",
        ),
      );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a mark keeps its colours, and takes the text's colour where it has none", () => {
  const mark = readMark(
    '<svg fill="currentColor" viewBox="0 0 24 24"><path d="M1 1h2z"></path><path d="M3 3z" fill="#d97757"/></svg>',
  );
  expect(mark).toEqual({
    size: 24,
    paths: [
      { data: "M1 1h2z", fill: null },
      { data: "M3 3z", fill: "D97757" },
    ],
  });
  if ("outline" in mark) throw new Error("expected a solid mark");
  const drawn = marksKotlin({ one: mark }, mark);
  expect(drawn).toContain('val gitHubMark = agentMark("github", 24f, "M1 1h2z" to null, ');
  expect(drawn).toContain(
    '  "one" to agentMark("one", 24f, "M1 1h2z" to null, "M3 3z" to Color(0xFFD97757)),\n',
  );
});

const blurredSvg =
  '<svg viewBox="0 0 24 24">' +
  '<mask id="m"><path d="M1 1h22v22H1z" fill="#fff"></path></mask>' +
  '<g mask="url(#m)"><g filter="url(#f)"><path d="M5 3C6.1 3 7 3.9 7 5C7 6.1 6.1 7 5 7C3.9 7 3 6.1 3 5C3 3.9 3.9 3 5 3Z" fill="#D97757"></path></g></g>' +
  '<defs><filter id="f"><feGaussianBlur stdDeviation="1"></feGaussianBlur></filter></defs>' +
  "</svg>";

test("a masked mark becomes gradients inside its outline", () => {
  const mark = readMark(blurredSvg);
  if (!("outline" in mark)) throw new Error("expected a blurred mark");
  expect(mark.size).toBe(24);
  expect(mark.outline).toBe("M1 1h22v22H1z");
  expect(mark.layers).toHaveLength(1);
  const [layer] = mark.layers;
  expect(layer!.color).toBe("D97757");
  expect(layer!.x).toBeCloseTo(5, 2);
  expect(layer!.y).toBeCloseTo(5, 2);
  expect(layer!.radiusX).toBeCloseTo(2, 2);
  expect(layer!.radiusY).toBeCloseTo(2, 2);
  expect(layer!.radius).toBeGreaterThan(1);
  expect(layer!.alphas).toHaveLength(25);
  expect(layer!.alphas[0]).toBeGreaterThan(0);
  expect(layer!.alphas.at(-1)).toBe(0);
  const kotlin = marksKotlin({ one: mark }, { size: 24, paths: [] });
  expect(kotlin).toContain('"one" to gradientMark(');
  expect(kotlin).toContain("color = Color(0xFFD97757)");
  expect(kotlin).toContain("alphas = floatArrayOf(");
  expect(kotlin).not.toContain('agentMark("one"');
});

test.each<[string, string]>([
  [
    "a group with no filter",
    '<svg viewBox="0 0 24 24"><mask id="m"><path d="M1 1h22v22H1z"></path></mask><g mask="url(#m)"><path d="M5 3C6.1 3 7 3.9 7 5C7 6.1 6.1 7 5 7C3.9 7 3 6.1 3 5C3 3.9 3.9 3 5 3Z" fill="#FFE432"></path></g></svg>',
  ],
  [
    "a filter with another drawing",
    blurredSvg.replace(
      '<feGaussianBlur stdDeviation="1"></feGaussianBlur>',
      '<feColorMatrix type="saturate" values="0"></feColorMatrix>',
    ),
  ],
  ["a blur with two deviations", blurredSvg.replace('stdDeviation="1"', 'stdDeviation="1 2"')],
  [
    "a path with an arc",
    blurredSvg.replace(
      "M5 3C6.1 3 7 3.9 7 5C7 6.1 6.1 7 5 7C3.9 7 3 6.1 3 5C3 3.9 3.9 3 5 3Z",
      "M3 5a2 2 0 1 0 4 0a2 2 0 1 0 -4 0Z",
    ),
  ],
])("a masked mark with %s fails", (_name, svg) => {
  expect(() => readMark(svg)).toThrow(/filter|group|shape|command|deviation/);
});

test.each([
  ["no view box", '<svg><path d="M1 1z"/></svg>'],
  ["no paths", '<svg viewBox="0 0 24 24"></svg>'],
  ["a path that holds more than path data", '<svg viewBox="0 0 24 24"><path d="M1 (z"/></svg>'],
])("a mark with %s fails", (_name, svg) => {
  expect(() => readMark(svg)).toThrow();
});

test("the installed marks cover every agent the web app has a mark for", () => {
  const web = readFileSync(
    new URL("../apps/web/src/agent-line/AgentMark.tsx", import.meta.url),
    "utf8",
  );
  const named = /Object\.entries\(\{([^}]*)\}/
    .exec(web)![1]!
    .split(",")
    .map((id) => id.trim());
  expect([...Object.keys(agentMarks), "pi"].toSorted()).toEqual(named.filter(Boolean).toSorted());
  const folder = mkdtempSync(join(tmpdir(), "ws-marks-"));
  try {
    const out = join(folder, "deep", "AgentMarks.kt");
    writeMarks(out);
    const kotlin = readFileSync(out, "utf8");
    expect(kotlin).toContain('"antigravity" to gradientMark(\n    "antigravity", 24f, "M21.751');
    expect(kotlin).toContain('val gitHubMark = agentMark("github", 24f, "M12 0c');
    expect(kotlin.match(/RadialLayer\(/g)).toHaveLength(11);
    for (const color of ["FFE432", "FC413D", "00B95C", "3186FF", "FBBC04", "749BFF", "FFEE48"])
      expect(kotlin).toContain(`Color(0xFF${color})`);
    for (const id of named.filter(Boolean).filter((id) => id !== "antigravity"))
      expect(kotlin).toContain(`"${id}" to agentMark("${id}"`);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("the web app draws its own icons the same way", () => {
  const web = readFileSync(
    new URL("../apps/web/src/machines/ConnectionIcon.tsx", import.meta.url),
    "utf8",
  );
  const drawn = [...web.matchAll(/\[\s*"(?:path|rect)",\s*\{([^}]*)\}/g)].map(([, attributes]) =>
    Object.fromEntries(
      [...attributes!.matchAll(/(\w+): "([^"]*)"/g)]
        .map(([, name, value]) => [name, value])
        .filter(([name]) => name !== "key"),
    ),
  );
  expect(drawn).toEqual(
    Object.values(ownIcons)
      .flat()
      .map(([, attributes]) => attributes),
  );
});

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import {
  iconsKotlin,
  lucideIcons,
  ownIcons,
  pathData,
  writeIcons,
  type Shape,
} from "./android-icons-convert.ts";

test("each shape becomes path data", () => {
  expect(pathData(["path", { d: "M7 12h5" }])).toBe("M7 12h5");
  expect(pathData(["line", { x1: "8", x2: "16", y1: "21", y2: "20" }])).toBe("M8 21L16 20");
  expect(pathData(["circle", { cx: "9", cy: "8", r: "2" }])).toBe(
    "M7 8a2 2 0 1 0 4 0a2 2 0 1 0 -4 0Z",
  );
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

test("an icon becomes one line of Kotlin", () => {
  expect(iconsKotlin({ dash: [["path", { d: "M7 12h5" }]] })).toContain(
    '  val dash = lineIcon("dash", "M7 12h5")\n',
  );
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

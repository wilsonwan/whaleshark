import { globSync, readFileSync } from "node:fs";
import { expect, test } from "vite-plus/test";
import { androidLayer, desktopIcon, favicon } from "./app-icons-make.ts";

function pngChunk(png: Buffer, wanted: string) {
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at);
    if (png.toString("latin1", at + 4, at + 8) === wanted)
      return png.subarray(at + 8, at + 8 + length);
    at += length + 12;
  }
  throw new Error(`The PNG has no ${wanted}`);
}

test.each([desktopIcon, favicon])("$path has smooth transparent corners", ({ path, size }) => {
  const png = readFileSync(path);
  const header = pngChunk(png, "IHDR");
  expect([header.readUInt32BE(0), header.readUInt32BE(4)]).toEqual([size, size]);
  const alphas = new Set(pngChunk(png, "tRNS"));
  expect(alphas).toContain(0);
  expect([...alphas].filter((alpha) => alpha > 0 && alpha < 255).length).toBeGreaterThan(4);
});

test("the Android launcher picture covers the whole layer without transparency", () => {
  const webp = readFileSync(androidLayer.path);
  expect(webp.toString("latin1", 8, 16)).toBe("WEBPVP8 ");
  expect([webp.readUInt16LE(26), webp.readUInt16LE(28)]).toEqual([
    androidLayer.size,
    androidLayer.size,
  ]);
});

test("only nightly releases layer a ribbon over both Android launcher designs", () => {
  const app = "apps/android/app";
  const launcher = (source: string) =>
    readFileSync(`${app}/src/${source}/res/mipmap-anydpi/ic_launcher.xml`, "utf8");
  expect(readFileSync(`${app}/build.gradle.kts`, "utf8")).toContain(
    'if (appVersion.nightly) sourceSets.getByName("release").res.srcDir("src/nightly/res")',
  );
  expect(launcher("main")).not.toContain("nightly_ribbon");
  const [colour, themed] = launcher("nightly").split("<monochrome>");
  expect(colour).toMatch(
    /<foreground>.*@drawable\/ic_launcher_picture.*@drawable\/nightly_ribbon/s,
  );
  expect(colour).not.toContain('android:shape="oval"');
  expect(colour).toContain('android:fillColor="#FFFFFF"');
  expect(themed).toMatch(/@drawable\/ic_whale_shark.*@drawable\/nightly_ribbon/s);
});

test("nightly resources leave the notification drawable alone", () => {
  expect(globSync("apps/android/app/src/nightly/res/drawable*/ic_whale_shark.*")).toEqual([]);
});

test("the nightly band crosses the mask at 45 degrees and keeps the N inside the safe circle", () => {
  const vector = readFileSync(
    "apps/android/app/src/nightly/res/drawable/nightly_ribbon.xml",
    "utf8",
  );
  const path = vector.match(/android:pathData="([^"]+)"/)?.[1] ?? "";
  expect(vector).toContain('android:viewportWidth="108"');
  expect(vector).toContain('android:viewportHeight="108"');
  expect(vector).toContain('android:fillType="evenOdd"');
  expect(vector).toContain('android:fillColor="#202044"');
  expect(vector).toContain('android:pivotX="54"');
  expect(vector).toContain('android:pivotY="54"');
  expect(vector).toContain('android:rotation="-45"');
  expect(vector).not.toMatch(/android:(?:fillAlpha|alpha)=/);
  const [band, letter, end] = path.split("Z");
  expect(band.trim()).toBe("M0,69 H108 V81 H0");
  expect(end).toBe("");
  const points = letter.trim().split(/\s+/);
  expect(points).toHaveLength(10);
  for (const point of points) {
    expect(point).toMatch(/^[ML]/);
    const [x, y] = point.slice(1).split(",").map(Number);
    expect(y).toBeGreaterThan(69);
    expect(y).toBeLessThan(81);
    expect(Math.hypot(x - 54, y - 54)).toBeLessThanOrEqual(33);
  }
});

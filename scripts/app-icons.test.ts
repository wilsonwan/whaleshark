import { readFileSync } from "node:fs";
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

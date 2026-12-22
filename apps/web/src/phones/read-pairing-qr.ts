import jsQR from "jsqr";
import { expect } from "vite-plus/test";
export function readPairingQr(svg: HTMLElement) {
  const width = Number(svg.getAttribute("width"));
  const size = Number(svg.getAttribute("viewBox")!.split(" ")[2]);
  const scale = width / size;
  expect(Number(svg.getAttribute("height"))).toBe(width);
  expect(svg.getAttribute("viewBox")).toBe(`0 0 ${size} ${size}`);
  expect(scale).toBe(Math.floor(384 / size));
  expect(svg.getAttribute("shape-rendering")).toBe("crispEdges");
  expect(svg.classList.contains("bg-(--qr-light)")).toBe(true);
  const paths = svg.querySelectorAll("path");
  expect(paths).toHaveLength(1);
  expect(paths[0]!.getAttribute("fill")).toBe("var(--qr-dark)");
  const pixels = new Uint8ClampedArray(width * width * 4).fill(255);
  const d = paths[0]!.getAttribute("d")!;
  const runs = [...d.matchAll(/M(\d+) (\d+)h(\d+)v1H\1z/g)];
  expect(runs.map((run) => run[0]).join("")).toBe(d);
  const bounds = [size, size, size, size];
  for (const run of runs) {
    const [x, y, length] = run.slice(1).map(Number);
    bounds[0] = Math.min(bounds[0]!, x!);
    bounds[1] = Math.min(bounds[1]!, y!);
    bounds[2] = Math.min(bounds[2]!, size - x! - length!);
    bounds[3] = Math.min(bounds[3]!, size - y! - 1);
    for (let row = y! * scale; row < (y! + 1) * scale; row++)
      for (let col = x! * scale; col < (x! + length!) * scale; col++) {
        const offset = (row * width + col) * 4;
        pixels.fill(0, offset, offset + 3);
      }
  }
  expect(bounds).toEqual([4, 4, 4, 4]);
  return jsQR(pixels, width, width, { inversionAttempts: "dontInvert" });
}

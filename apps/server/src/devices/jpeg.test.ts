import { describe, expect, test } from "vite-plus/test";
import { encodeJpeg, shrink } from "./jpeg.ts";

type Colour = [number, number, number];

function photo(width: number, height: number, colour: (x: number, y: number) => Colour) {
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) pixels.set([...colour(x, y), 255], (y * width + x) * 4);
  return { width, height, pixels };
}

/** Reads a file of three parts, of which the first has four blocks in each unit and the others one. */
function decode(file: Buffer) {
  const steps: number[][] = [];
  const codes = new Map<number, Map<string, number>>();
  let [width, height, at] = [0, 0, 2];
  for (let marker = 0; marker !== 0xda;) {
    marker = file[at + 1]!;
    const size = file.readUInt16BE(at + 2);
    const part = file.subarray(at + 4, at + 2 + size);
    if (marker === 0xdb) steps[part[0]!] = [...part.subarray(1)];
    if (marker === 0xc0) [height, width] = [part.readUInt16BE(1), part.readUInt16BE(3)];
    if (marker === 0xc4) {
      const table = new Map<string, number>();
      let [code, next] = [0, 17];
      for (let length = 1; length <= 16; length++, code <<= 1)
        for (let count = part[length]!; count > 0; count--)
          table.set((code++).toString(2).padStart(length, "0"), part[next++]!);
      codes.set(part[0]!, table);
    }
    at += 2 + size;
  }
  const data = file.subarray(at, -2).toString("latin1").replaceAll("\xff\0", "\xff");
  const bits = [...Buffer.from(data, "latin1")]
    .map((byte) => byte.toString(2).padStart(8, "0"))
    .join("");
  let read = 0;
  const symbol = (table: Map<string, number>) => {
    for (let length = 1; length <= 16; length++) {
      const found = table.get(bits.slice(read, read + length));
      if (found === undefined) continue;
      read += length;
      return found;
    }
    throw new Error("No such code");
  };
  const number = (count: number) => {
    if (!count) return 0;
    const value = parseInt(bits.slice(read, (read += count)), 2);
    return value < 1 << (count - 1) ? value - (1 << count) + 1 : value;
  };
  const order = Array.from({ length: 64 }, (_, i) => i).sort((a, b) => {
    const [first, second] = [(a % 8) + (a >> 3), (b % 8) + (b >> 3)];
    return first - second || (first % 2 ? a - b : b - a);
  });
  const last = [0, 0, 0];
  const block = (which: number) => {
    const [table, id] = [steps[which ? 1 : 0]!, which ? 1 : 0];
    const values = new Float64Array(64);
    values[0] = (last[which]! += number(symbol(codes.get(id)!))) * table[0]!;
    for (let i = 1; i < 64; i++) {
      const next = symbol(codes.get(0x10 | id)!);
      if (next === 0) break;
      i += next >> 4;
      const value = number(next & 15);
      if (value) values[order[i]!] = value * table[i]!;
    }
    return (x: number, y: number) => {
      let sum = 0;
      for (let i = 0; i < 64; i++) {
        const [u, v] = [i % 8, i >> 3];
        const scale = (u ? 1 : Math.SQRT1_2) * (v ? 1 : Math.SQRT1_2) * 0.25;
        sum +=
          scale *
          values[i]! *
          Math.cos(((2 * x + 1) * u * Math.PI) / 16) *
          Math.cos(((2 * y + 1) * v * Math.PI) / 16);
      }
      return sum;
    };
  };
  const colours = new Map<string, Colour>();
  for (let top = 0; top < height; top += 16)
    for (let left = 0; left < width; left += 16) {
      const light = [block(0), block(0), block(0), block(0)];
      const [blue, red] = [block(1), block(2)];
      for (let y = 0; y < 16; y++)
        for (let x = 0; x < 16; x++) {
          const base = light[(y >> 3) * 2 + (x >> 3)]!(x % 8, y % 8) + 128;
          const [b, r] = [blue(x >> 1, y >> 1), red(x >> 1, y >> 1)];
          colours.set(`${left + x} ${top + y}`, [
            base + 1.402 * r,
            base - 0.344 * b - 0.714 * r,
            base + 1.772 * b,
          ]);
        }
    }
  return {
    width,
    height,
    bitsLeft: bits.length - read,
    colour: (x: number, y: number) => colours.get(`${x} ${y}`)!,
  };
}

describe("a picture as a JPEG file", () => {
  test("has the size and the colours of the picture, also at its uneven edge", () => {
    const colour = (x: number, y: number): Colour =>
      y < 16 ? (x < 16 ? [220, 40, 30] : [20, 160, 70]) : [x * 8, x * 8, 250 - x * 8];
    const made = decode(encodeJpeg(photo(29, 43, colour), 90));
    expect([made.width, made.height]).toEqual([29, 43]);
    expect(made.bitsLeft).toBeLessThan(8);
    for (const [x, y] of [
      [4, 4],
      [28, 3],
      [10, 30],
      [28, 42],
      [0, 42],
    ] as const)
      for (const [part, value] of made.colour(x, y).entries())
        expect(Math.abs(value - colour(x, y)[part]!), `${x} ${y}`).toBeLessThan(14);
  });

  test("keeps fine lines, and is smaller with a lower quality", () => {
    const lines = photo(64, 64, (x) => (x % 4 < 2 ? [0, 0, 0] : [255, 255, 255]));
    const [fine, rough] = [encodeJpeg(lines, 95), encodeJpeg(lines, 20)];
    expect(fine.length).toBeGreaterThan(rough.length);
    const made = decode(fine);
    expect(made.colour(20, 20)[1]).toBeLessThan(30);
    expect(made.colour(22, 20)[1]).toBeGreaterThan(225);
  });
});

test("a picture gets smaller by the mean of its pixels, and never larger", () => {
  const board = photo(40, 80, (x, y) => ((x + y) % 2 ? [200, 100, 0] : [0, 100, 200]));
  const small = shrink(board, 20);
  expect([small.width, small.height]).toEqual([10, 20]);
  expect([...small.pixels.subarray(0, 4)]).toEqual([100, 100, 100, 255]);
  expect(shrink(board, 80)).toBe(board);
});

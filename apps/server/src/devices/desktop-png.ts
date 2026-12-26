import { crc32, deflateSync } from "node:zlib";
import type { Photo } from "./platform.ts";

function chunk(name: string, data: Buffer) {
  const result = Buffer.allocUnsafe(data.length + 12);
  result.writeUInt32BE(data.length);
  result.write(name, 4);
  result.set(data, 8);
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4);
  return result;
}

export function desktopPng({ width, height, pixels }: Photo) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header.set([8, 2], 8);
  const rows = Buffer.allocUnsafe((width * 3 + 1) * height);
  let from = 0,
    to = 0;
  for (let y = 0; y < height; y++) {
    rows[to++] = 0;
    for (let x = 0; x < width; x++) {
      rows[to++] = pixels[from++]!;
      rows[to++] = pixels[from++]!;
      rows[to++] = pixels[from++]!;
      from++;
    }
  }
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows, { level: 1 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

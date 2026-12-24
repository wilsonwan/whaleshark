export const codec = Buffer.from("h264");

export function session(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(12);
  bytes[0] = 0x80;
  bytes.writeUInt32BE(width, 4);
  bytes.writeUInt32BE(height, 8);
  return bytes;
}

export function packet(
  { settings = false, full = false, micros = 0n },
  bytes: readonly number[],
): Buffer {
  const head = Buffer.alloc(12);
  head.writeBigUInt64BE(micros);
  head[0]! |= (settings ? 0x40 : 0) | (full ? 0x20 : 0);
  head.writeUInt32BE(bytes.length, 8);
  return Buffer.concat([head, Buffer.from(bytes)]);
}

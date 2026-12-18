const blockBytes = 512;

function text(header: Buffer, start: number, length: number): string {
  const field = header.subarray(start, start + length);
  const end = field.indexOf(0);
  return field.subarray(0, end === -1 ? length : end).toString("utf8");
}

function entryName(header: Buffer): string {
  const name = text(header, 0, 100);
  const ustar = header.subarray(257, 262).toString("latin1") === "ustar";
  const prefix = ustar ? text(header, 345, 155) : "";
  return prefix ? `${prefix}/${name}` : name;
}

function entrySize(header: Buffer): number {
  const field = text(header, 124, 12).trim();
  const size = /^[0-7]+$/.test(field) ? Number.parseInt(field, 8) : Number.NaN;
  if (!Number.isSafeInteger(size)) throw new Error("A tar header has no size");
  return size;
}

function isRegularFile(header: Buffer): boolean {
  return header[156] === 0x30 || header[156] === 0;
}

/**
 * Gives `onData` the content of the regular file `name` in a tar stream, in order, and resolves
 * whether the stream holds it. Names are read from ustar headers only, so a GNU or pax long name
 * does not match. It stops reading at the end of that file.
 */
export async function readTarMember(
  stream: AsyncIterable<Buffer>,
  name: string,
  onData: (chunk: Buffer) => Promise<void>,
): Promise<boolean> {
  let header = Buffer.alloc(0);
  let remaining = 0;
  let padding = 0;
  let wanted = false;
  for await (const input of stream) {
    let chunk = input;
    while (chunk.length > 0) {
      if (remaining > 0) {
        const data = chunk.subarray(0, Math.min(remaining, chunk.length));
        if (wanted) await onData(data);
        remaining -= data.length;
        chunk = chunk.subarray(data.length);
        if (wanted && remaining === 0) return true;
        continue;
      }
      if (padding > 0) {
        const skipped = Math.min(padding, chunk.length);
        padding -= skipped;
        chunk = chunk.subarray(skipped);
        continue;
      }
      const missing = blockBytes - header.length;
      header = Buffer.concat([header, chunk.subarray(0, missing)]);
      chunk = chunk.subarray(missing);
      if (header.length < blockBytes) continue;
      if (header.every((byte) => byte === 0)) return false;
      remaining = entrySize(header);
      padding = (blockBytes - (remaining % blockBytes)) % blockBytes;
      wanted = isRegularFile(header) && entryName(header) === name;
      header = Buffer.alloc(0);
      if (wanted && remaining === 0) return true;
    }
  }
  return false;
}

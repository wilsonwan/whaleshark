import { deflateRawSync } from "node:zlib";

const regular = 0o100000;
const folder = 0o040000;
const mark = 0xffffffff;

/** A ZIP archive of the files, in which a name that ends with `/` is a folder. */
export function testZip(
  files: [name: string, plain: Buffer, rights?: number][],
  {
    isDeflated = true,
    /** Writes the sizes as for files of 4 GiB and more. */
    isWide = false,
  } = {},
): Buffer {
  const bodies: Buffer[] = [];
  const entries: Buffer[] = [];
  let at = 0;
  for (const [name, plain, rights = 0o644] of files) {
    const bytes = isDeflated ? deflateRawSync(plain) : plain;
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(name.length, 26);
    bodies.push(head, Buffer.from(name), bytes);
    const more = Buffer.alloc(isWide ? 26 : 0);
    if (isWide) {
      more.writeUInt16LE(0x9999, 0);
      more.writeUInt16LE(2, 2);
      more.writeUInt16LE(0x0001, 6);
      more.writeUInt16LE(16, 8);
      more.writeBigUInt64LE(BigInt(plain.length), 10);
      more.writeBigUInt64LE(BigInt(bytes.length), 18);
    }
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(isDeflated ? 8 : 0, 10);
    entry.writeUInt32LE(isWide ? mark : bytes.length, 20);
    entry.writeUInt32LE(isWide ? mark : plain.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt16LE(more.length, 30);
    entry.writeUInt32LE((((name.endsWith("/") ? folder : regular) | rights) << 16) >>> 0, 38);
    entry.writeUInt32LE(at, 42);
    entries.push(entry, Buffer.from(name), more);
    at += head.length + name.length + bytes.length;
  }
  const directory = Buffer.concat(entries);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...bodies, directory, end]);
}

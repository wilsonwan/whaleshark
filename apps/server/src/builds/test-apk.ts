import { deflateRawSync } from "node:zlib";

const strings = (texts: string[], isUtf8: boolean): Buffer => {
  const parts = texts.map((text) => {
    const bytes = Buffer.from(text, isUtf8 ? "utf8" : "utf16le");
    if (isUtf8) return Buffer.from([text.length, bytes.length, ...bytes, 0]);
    const length = Buffer.alloc(2);
    length.writeUInt16LE(text.length);
    return Buffer.concat([length, bytes, Buffer.alloc(2)]);
  });
  const head = Buffer.alloc(28 + texts.length * 4);
  let at = 0;
  parts.forEach((part, index) => {
    head.writeUInt32LE(at, 28 + index * 4);
    at += part.length;
  });
  head.writeUInt16LE(0x0001, 0);
  head.writeUInt16LE(28, 2);
  head.writeUInt32LE(head.length + at, 4);
  head.writeUInt32LE(texts.length, 8);
  head.writeUInt32LE(isUtf8 ? 0x100 : 0, 16);
  head.writeUInt32LE(head.length, 20);
  return Buffer.concat([head, ...parts]);
};

const manifestOf = (app: string, isUtf8: boolean): Buffer => {
  const pool = strings(["manifest", "package", app], isUtf8);
  const element = Buffer.alloc(16 + 20 + 20);
  element.writeUInt16LE(0x0102, 0);
  element.writeUInt16LE(16, 2);
  element.writeUInt32LE(element.length, 4);
  element.writeUInt16LE(20, 16 + 8);
  element.writeUInt16LE(20, 16 + 10);
  element.writeUInt16LE(1, 16 + 12);
  element.writeUInt32LE(1, 36 + 4);
  element.writeUInt32LE(2, 36 + 8);
  const head = Buffer.alloc(8);
  head.writeUInt16LE(0x0003, 0);
  head.writeUInt16LE(8, 2);
  head.writeUInt32LE(8 + pool.length + element.length, 4);
  return Buffer.concat([head, pool, element]);
};

const zip = (files: [string, Buffer][], isDeflated: boolean): Buffer => {
  const bodies: Buffer[] = [];
  const entries: Buffer[] = [];
  let at = 0;
  for (const [name, plain] of files) {
    const bytes = isDeflated ? deflateRawSync(plain) : plain;
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(name.length, 26);
    bodies.push(head, Buffer.from(name), bytes);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(isDeflated ? 8 : 0, 10);
    entry.writeUInt32LE(bytes.length, 20);
    entry.writeUInt32LE(plain.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(at, 42);
    entries.push(entry, Buffer.from(name));
    at += head.length + name.length + bytes.length;
  }
  const directory = Buffer.concat(entries);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...bodies, directory, end]);
};

/** The file of an app that has nothing but its name. */
export function testApk(
  app = "com.example.pantry",
  { isUtf8 = false, isDeflated = true, more = "" } = {},
): Buffer {
  return zip(
    [
      ["classes.dex", Buffer.from(`dex ${more}`)],
      ["AndroidManifest.xml", manifestOf(app, isUtf8)],
    ],
    isDeflated,
  );
}

export const otherArchive = zip([["readme.txt", Buffer.from("No app")]], false);

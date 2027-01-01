import { crc32, deflateRawSync } from "node:zlib";

/** A Windows program of one section, for tests: its headers are real and its code is empty. */
export function peFile(
  options: { machine?: number; magic?: number; imports?: readonly string[]; cut?: boolean } = {},
): Buffer {
  const imports = options.imports ?? [];
  const headerAt = 0x40;
  const optionalAt = headerAt + 24;
  const optionalBytes = 240;
  const sectionAt = optionalAt + optionalBytes;
  const rawAt = 0x200;
  const address = 0x1000;
  const table = Buffer.alloc((imports.length + 1) * 20);
  const names: Buffer[] = [];
  let nameAt = table.length;
  imports.forEach((name, index) => {
    table.writeUInt32LE(address + nameAt, index * 20 + 12);
    const bytes = Buffer.from(`${name}\0`, "latin1");
    names.push(bytes);
    nameAt += bytes.length;
  });
  const raw = Buffer.concat([table, ...names, Buffer.alloc(16)]);
  const file = Buffer.alloc(rawAt + raw.length);
  file.write("MZ", 0, "latin1");
  file.writeUInt32LE(headerAt, 0x3c);
  file.writeUInt32LE(0x00004550, headerAt);
  file.writeUInt16LE(options.machine ?? 0x8664, headerAt + 4);
  file.writeUInt16LE(1, headerAt + 6);
  file.writeUInt16LE(optionalBytes, headerAt + 20);
  file.writeUInt16LE(options.magic ?? 0x20b, optionalAt);
  if (imports.length > 0) {
    file.writeUInt32LE(address, optionalAt + 112 + 8);
    file.writeUInt32LE(table.length, optionalAt + 112 + 12);
  }
  file.write(".rdata", sectionAt, "latin1");
  file.writeUInt32LE(raw.length, sectionAt + 8);
  file.writeUInt32LE(address, sectionAt + 12);
  file.writeUInt32LE(raw.length, sectionAt + 16);
  file.writeUInt32LE(rawAt, sectionAt + 20);
  raw.copy(file, rawAt);
  return options.cut ? file.subarray(0, rawAt + 4) : file;
}

/** A zip archive of the members, packed by deflating unless `stored`. */
export function zipFile(
  members: Readonly<Record<string, Buffer | string>>,
  options: { stored?: boolean; method?: number } = {},
): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let at = 0;
  for (const [name, content] of Object.entries(members)) {
    const bytes = Buffer.from(content);
    const packed = options.stored ? bytes : deflateRawSync(bytes);
    const method = options.method ?? (options.stored ? 0 : 8);
    const nameBytes = Buffer.from(name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc32(bytes), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc32(bytes), 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(bytes.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(at, 42);
    locals.push(local, nameBytes, packed);
    centrals.push(central, nameBytes);
    at += local.length + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(members).length, 8);
  end.writeUInt16LE(Object.keys(members).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, directory, end]);
}

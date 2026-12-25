interface Box {
  type: string;
  body: Buffer;
}

/** The boxes that follow each other in some bytes. */
export function boxes(bytes: Buffer): Box[] {
  const found: Box[] = [];
  for (let at = 0; at < bytes.length;) {
    const size = bytes.readUInt32BE(at);
    if (size < 8 || at + size > bytes.length) throw new Error("A box does not fit");
    found.push({
      type: bytes.toString("latin1", at + 4, at + 8),
      body: bytes.subarray(at + 8, at + size),
    });
    at += size;
  }
  return found;
}

export function boxAt(bytes: Buffer, ...path: string[]): Buffer {
  return path.reduce((within, type) => {
    const found = boxes(within).find((box) => box.type === type);
    if (!found) throw new Error(`No box ${type}`);
    return found.body;
  }, bytes);
}

const numbersAt = (bytes: Buffer, from: number) =>
  Array.from({ length: (bytes.length - from) / 4 }, (_, index) =>
    bytes.readUInt32BE(from + index * 4),
  );

export interface ReadPicture {
  at: number;
  lasts: number;
  isFull: boolean;
  units: string[];
}

/** Finds each picture the way a player does, through the tables of the index. */
export function readMp4(file: Buffer) {
  const track = boxAt(file, "moov", "trak");
  const media = boxAt(track, "mdia", "minf", "stbl");
  const fulls = numbersAt(boxAt(media, "stss"), 8);
  const sizes = numbersAt(boxAt(media, "stsz"), 12);
  const starts = numbersAt(boxAt(media, "stco"), 8);
  const counts = numbersAt(boxAt(media, "stsc"), 8);
  const times = numbersAt(boxAt(media, "stts"), 8);
  const lengths = times.flatMap((count, index) =>
    index % 2 ? [] : Array.from({ length: count }, () => times[index + 1]!),
  );
  const pictures: ReadPicture[] = [];
  let at = 0;
  for (const [piece, start] of starts.entries()) {
    let offset = start;
    for (let count = counts[piece * 3 + 1]!; count > 0; count--) {
      const index = pictures.length;
      const units: string[] = [];
      const end = offset + sizes[index]!;
      while (offset < end) {
        const length = file.readUInt32BE(offset);
        units.push(file.toString("hex", offset + 4, offset + 4 + length));
        offset += 4 + length;
      }
      const lasts = lengths[index]!;
      pictures.push({ at, lasts, isFull: fulls.includes(index + 1), units });
      at += lasts;
    }
  }
  const head = boxAt(track, "tkhd");
  const description = boxAt(media, "stsd").subarray(8);
  return {
    types: boxes(file).map(({ type }) => type),
    duration: boxAt(file, "moov", "mvhd").readUInt32BE(16),
    width: head.readUInt32BE(76) / 0x10000,
    height: head.readUInt32BE(80) / 0x10000,
    settings: boxAt(boxes(description)[0]!.body.subarray(78), "avcC").toString("hex"),
    pictures,
  };
}

const unit = (...bytes: number[]) => Buffer.from([0, 0, 0, 1, ...bytes]);

/** A full picture with its settings. `mark` tells one from another. */
export const fullPicture = (mark = 1) =>
  Buffer.concat([
    unit(0x67, 0x42, 0xc0, 0x1f, mark),
    unit(0x68, 0xce, mark),
    unit(0x65, 0x88, mark),
  ]);
export const change = (mark = 1) => unit(0x41, 0x9a, mark);

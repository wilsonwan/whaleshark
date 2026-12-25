import type { FileHandle } from "node:fs/promises";

const maxDirectoryBytes = 64 * 1024 * 1024;

const directoryEnd = { signature: 0x06054b50, size: 22, maxComment: 0xffff };
const directoryEntry = { signature: 0x02014b50, size: 46 };
const fileHeader = { signature: 0x04034b50, size: 30 };
/** The place of a number that does not fit is in a part of the entry with this kind. */
const large = { kind: 0x0001, mark: 0xffffffff };

export class BrokenArchive extends Error {}

/** A file or folder of a ZIP archive, whose directory is what counts. */
export interface ZipEntry {
  /** As the archive has it. The name of a folder ends with `/`. */
  name: string;
  isDeflated: boolean;
  /** The bytes in the archive. */
  packed: number;
  size: number;
  /** The file type and rights as Unix has them. 0 when the archive was made elsewhere. */
  mode: number;
  /** Where its own header begins. */
  start: number;
}

async function bytesAt(file: FileHandle, from: number, length: number): Promise<Buffer> {
  const bytes = Buffer.alloc(length);
  const { bytesRead } = await file.read(bytes, 0, length, from);
  if (bytesRead < length) throw new BrokenArchive("The file is cut off");
  return bytes;
}

/** Those of `numbers` that are marked as too large, from the further parts of the entry. */
function wide(numbers: number[], parts: Buffer): number[] {
  if (!numbers.includes(large.mark)) return numbers;
  for (let at = 0; at + 4 <= parts.length; at += 4 + parts.readUInt16LE(at + 2)) {
    if (parts.readUInt16LE(at) !== large.kind) continue;
    let next = at + 4;
    return numbers.map((number) => {
      if (number !== large.mark) return number;
      const whole = Number(parts.readBigUInt64LE(next));
      next += 8;
      return whole;
    });
  }
  throw new BrokenArchive("The archive lacks a size");
}

/** What is in a ZIP archive of `size` bytes, of at most 4 GiB. Rejects when it cannot be read. */
export async function zipEntries(file: FileHandle, size: number): Promise<ZipEntry[]> {
  const tailSize = Math.min(size, directoryEnd.size + directoryEnd.maxComment);
  const tail = await bytesAt(file, size - tailSize, tailSize);
  const signature = Buffer.alloc(4);
  signature.writeUInt32LE(directoryEnd.signature);
  const end = tail.lastIndexOf(signature, tailSize - directoryEnd.size);
  if (end < 0) throw new BrokenArchive("The file is no archive");
  const directorySize = tail.readUInt32LE(end + 12);
  if (directorySize > maxDirectoryBytes) throw new BrokenArchive("The archive has too many files");
  const directory = await bytesAt(file, tail.readUInt32LE(end + 16), directorySize);
  const entries: ZipEntry[] = [];
  for (let at = 0; at + directoryEntry.size <= directorySize;) {
    if (directory.readUInt32LE(at) !== directoryEntry.signature) break;
    const nameEnd = at + directoryEntry.size + directory.readUInt16LE(at + 28);
    const partsEnd = nameEnd + directory.readUInt16LE(at + 30);
    const [whole, packed, start] = wide(
      [
        directory.readUInt32LE(at + 24),
        directory.readUInt32LE(at + 20),
        directory.readUInt32LE(at + 42),
      ],
      directory.subarray(nameEnd, partsEnd),
    ) as [number, number, number];
    entries.push({
      name: directory.toString("utf8", at + directoryEntry.size, nameEnd),
      isDeflated: directory.readUInt16LE(at + 10) === 8,
      packed,
      size: whole,
      mode: directory.readUInt32LE(at + 38) >>> 16,
      start,
    });
    at = partsEnd + directory.readUInt16LE(at + 32);
  }
  return entries;
}

/** Where the bytes of an entry begin in the archive. */
export async function dataStart(file: FileHandle, { start }: ZipEntry): Promise<number> {
  const head = await bytesAt(file, start, fileHeader.size);
  if (head.readUInt32LE(0) !== fileHeader.signature)
    throw new BrokenArchive("The archive is damaged");
  return start + fileHeader.size + head.readUInt16LE(26) + head.readUInt16LE(28);
}

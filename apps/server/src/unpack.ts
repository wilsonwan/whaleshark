import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, open, type FileHandle } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createInflateRaw } from "node:zlib";
import { BrokenArchive, dataStart, zipEntries, type ZipEntry } from "./zip.ts";

const fileType = { mask: 0o170000, regular: 0o100000, folder: 0o040000 };

/** Refuses a name that leads out of the folder. */
function placeOf(folder: string, { name }: ZipEntry): string {
  const parts = name.replace(/\/$/, "").split("/");
  if (/[\\\0]/.test(name) || parts.some((part) => part === "" || part === "." || part === ".."))
    throw new BrokenArchive("The archive has a name that is not allowed");
  return join(folder, ...parts);
}

/** Lets through as many bytes as the archive says, and no more. */
function measured({ size }: ZipEntry): Transform {
  let left = size;
  return new Transform({
    transform(bytes: Buffer, _encoding, next) {
      left -= bytes.length;
      if (left < 0) next(new BrokenArchive("A file of the archive is too long"));
      else next(null, bytes);
    },
    flush(next) {
      next(left === 0 ? null : new BrokenArchive("A file of the archive is cut off"));
    },
  });
}

export async function unpackFile(
  file: FileHandle,
  archive: string,
  entry: ZipEntry,
  to: string,
  signal: AbortSignal,
): Promise<void> {
  const mode = (entry.mode & 0o111 ? 0o755 : 0o644) & ~process.umask();
  await mkdir(dirname(to), { recursive: true });
  const start = entry.packed === 0 ? 0 : await dataStart(file, entry);
  const output = createWriteStream(to, { flags: "wx", mode });
  if (entry.packed === 0) {
    await pipeline([], measured(entry), output, { signal });
    return;
  }
  const input = createReadStream(archive, { start, end: start + entry.packed - 1 });
  if (entry.isDeflated)
    await pipeline(input, createInflateRaw(), measured(entry), output, { signal });
  else await pipeline(input, measured(entry), output, { signal });
}

/**
 * Unpacks a ZIP archive into a folder. Rejects when the archive is broken or holds anything but
 * files and folders, or when the signal aborts, and leaves what it has unpacked until then.
 */
export async function unpackZip(
  archive: string,
  folder: string,
  signal: AbortSignal,
): Promise<void> {
  const file = await open(archive);
  try {
    const { size } = await file.stat();
    for (const entry of await zipEntries(file, size)) {
      const to = placeOf(folder, entry);
      const type = entry.mode & fileType.mask;
      if (entry.name.endsWith("/")) await mkdir(to, { recursive: true });
      else if (type === 0 || type === fileType.regular)
        await unpackFile(file, archive, entry, to, signal);
      else throw new BrokenArchive("The archive has something that is no file");
    }
  } finally {
    await file.close();
  }
}

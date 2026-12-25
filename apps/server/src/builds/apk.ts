import type { FileHandle } from "node:fs/promises";
import { inflateRawSync } from "node:zlib";
import { dataStart, zipEntries } from "../zip.ts";

const maxManifestBytes = 8 * 1024 * 1024;

const chunk = { strings: 0x0001, startElement: 0x0102 };
const isUtf8 = 0x100;
const none = 0xffffffff;

export class NotAnApp extends Error {}

/** One file of a ZIP archive, unpacked. */
async function unpacked(file: FileHandle, size: number, wanted: string): Promise<Buffer> {
  const entry = (await zipEntries(file, size)).find(({ name }) => name === wanted);
  if (!entry) throw new NotAnApp(`The archive has no ${wanted}`);
  if (entry.packed > maxManifestBytes) throw new NotAnApp("The manifest is too large");
  const bytes = Buffer.alloc(entry.packed);
  const { bytesRead } = await file.read(bytes, 0, entry.packed, await dataStart(file, entry));
  if (bytesRead < entry.packed) throw new NotAnApp("The file is cut off");
  return entry.isDeflated ? inflateRawSync(bytes, { maxOutputLength: maxManifestBytes }) : bytes;
}

/** A string of the pool, which begins with its length in one or two units. */
function stringAt(pool: Buffer, index: number): string {
  const from = pool.readUInt32LE(20) + pool.readUInt32LE(28 + index * 4);
  if (pool.readUInt32LE(16) & isUtf8) {
    const lengthSize = (at: number) => (pool[at]! & 0x80 ? 2 : 1);
    const at = from + lengthSize(from);
    const isLong = lengthSize(at) === 2;
    const length = isLong ? ((pool[at]! & 0x7f) << 8) | pool[at + 1]! : pool[at]!;
    const start = at + lengthSize(at);
    return pool.toString("utf8", start, start + length);
  }
  const first = pool.readUInt16LE(from);
  const isLong = (first & 0x8000) !== 0;
  const length = isLong ? ((first & 0x7fff) << 16) | pool.readUInt16LE(from + 2) : first;
  const start = from + (isLong ? 4 : 2);
  return pool.toString("utf16le", start, start + length * 2);
}

/** The `package` of the binary XML that a build makes of `AndroidManifest.xml`. */
function packageOf(manifest: Buffer): string | undefined {
  let pool: Buffer | undefined;
  for (let at = manifest.readUInt16LE(2); at + 8 <= manifest.length;) {
    const kind = manifest.readUInt16LE(at);
    const size = manifest.readUInt32LE(at + 4);
    if (size < 8) return;
    const part = manifest.subarray(at, at + size);
    if (kind === chunk.strings) pool = part;
    if (kind === chunk.startElement) {
      if (!pool) return;
      const body = part.readUInt16LE(2);
      const first = body + part.readUInt16LE(body + 8);
      const each = part.readUInt16LE(body + 10);
      for (let index = 0; index < part.readUInt16LE(body + 12); index++) {
        const attribute = first + index * each;
        const value = part.readUInt32LE(attribute + 8);
        if (stringAt(pool, part.readUInt32LE(attribute + 4)) === "package" && value !== none)
          return stringAt(pool, value);
      }
      return;
    }
    at += size;
  }
}

/** The name of the app in an `.apk` file, such as `com.example.app`. Rejects with `NotAnApp`. */
export async function appOf(file: FileHandle, size: number): Promise<string> {
  try {
    const app = packageOf(await unpacked(file, size, "AndroidManifest.xml"));
    if (app && /^[a-zA-Z]\w*(?:\.[a-zA-Z]\w*)+$/.test(app) && app.length <= 255) return app;
  } catch (error) {
    if (error instanceof NotAnApp) throw error;
    throw new NotAnApp("The file cannot be read as an app", { cause: error });
  }
  throw new NotAnApp("The manifest names no app");
}

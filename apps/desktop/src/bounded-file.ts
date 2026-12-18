import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";

export function readBounded(path: string, limit: number): string {
  return new TextDecoder("utf-8", { fatal: true }).decode(readBoundedBytes(path, limit));
}

export function readBoundedBytes(path: string, limit: number): Buffer {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > limit) throw new Error("Expected a small regular file");
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const read = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!read) throw new Error("Incomplete file");
      offset += read;
    }
    return bytes;
  } finally {
    closeSync(fd);
  }
}

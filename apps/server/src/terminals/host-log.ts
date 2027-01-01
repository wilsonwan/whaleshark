import { fileMode } from "../private-files.ts";
import { closeSync, openSync, readSync, statSync, writeFileSync, writeSync } from "node:fs";

export const maxLogBytes = 2 * 1024 * 1024;
export const keptLogBytes = 1024 * 1024;

/**
 * Appends lines to the host's log file, mode 0600. When the file passes `maxLogBytes`, it is cut to
 * its last `keptLogBytes`, from the start of a line. A line that cannot be written is dropped.
 */
export function hostLogger(path: string): (line: string) => void {
  let size: number;
  try {
    size = statSync(path).size;
  } catch {
    size = 0;
  }
  return (line) => {
    const bytes = Buffer.from(`${new Date().toISOString()} ${line}\n`);
    try {
      const fd = openSync(path, "a", fileMode(path));
      try {
        writeSync(fd, bytes);
      } finally {
        closeSync(fd);
      }
      size += bytes.length;
      if (size > maxLogBytes) size = cut(path, size);
    } catch {
      return;
    }
  };
}

function cut(path: string, size: number): number {
  const fd = openSync(path, "r");
  const tail = Buffer.alloc(keptLogBytes);
  let read: number;
  try {
    read = readSync(fd, tail, 0, keptLogBytes, size - keptLogBytes);
  } finally {
    closeSync(fd);
  }
  const start = tail.indexOf(0x0a) + 1;
  const kept = tail.subarray(start, read);
  writeFileSync(path, kept, { mode: fileMode(path) });
  return kept.length;
}

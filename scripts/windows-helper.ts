import { closeSync, openSync, readSync, writeSync } from "node:fs";

// The PE optional header's Subsystem field is 68 bytes after the signature and COFF header.
// A GUI executable inherits OpenSSH's pipes without asking Windows for a console.
export function useWindowlessSubsystem(path: string) {
  const file = openSync(path, "r+");
  try {
    const header = Buffer.alloc(64);
    if (readSync(file, header, 0, 64, 0) !== 64 || header.toString("ascii", 0, 2) !== "MZ")
      throw new Error("Missing DOS header");
    const offset = header.readUInt32LE(60);
    const pe = Buffer.alloc(4 + 20 + 68 + 2);
    if (
      readSync(file, pe, 0, pe.length, offset) !== pe.length ||
      pe.readUInt32LE(0) !== 0x4550 ||
      pe.readUInt16LE(92) !== 3
    )
      throw new Error("Expected a console executable");
    pe.writeUInt16LE(2, 92);
    if (writeSync(file, pe, 92, 2, offset + 92) !== 2)
      throw new Error("Cannot update the helper subsystem");
  } finally {
    closeSync(file);
  }
}

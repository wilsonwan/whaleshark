import { openPrivateSync } from "./private-files.ts";
import { closeSync, constants, fsyncSync, readFileSync, writeSync } from "node:fs";

const bytesPerStop = Buffer.byteLength("00000000-0000-0000-0000-000000000000\n");

export class PendingStops {
  readonly #path: string;
  readonly #log: (line: string) => void;
  #offset = 0;

  constructor(path: string, log: (line: string) => void) {
    this.#path = path;
    this.#log = log;
  }

  load(limit: number): Set<string> {
    let bytes: Buffer;
    try {
      const fd = openPrivateSync(this.#path, constants.O_RDONLY);
      try {
        bytes = readFileSync(fd);
      } finally {
        closeSync(fd);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      bytes = Buffer.alloc(0);
    }
    const end = bytes.lastIndexOf("\n") + 1;
    this.#offset = end;
    const reserve = limit * bytesPerStop;
    if (bytes.length < reserve) {
      try {
        this.#write(Buffer.alloc(reserve - bytes.length), bytes.length, constants.O_CREAT);
      } catch (error) {
        this.#log(`Could not reserve space for stops: ${String(error)}`);
      }
    }
    return new Set(bytes.toString("utf8", 0, end).split("\n").filter(Boolean));
  }

  save(ids: string[]): boolean {
    if (!ids.length) return true;
    const bytes = Buffer.from(ids.join("\n") + "\n");
    try {
      this.#write(bytes, this.#offset);
      this.#offset += bytes.length;
      return true;
    } catch (error) {
      this.#log(`Could not save stops: ${String(error)}`);
      return false;
    }
  }

  clear(): void {
    if (!this.#offset) return;
    this.#write(Buffer.alloc(this.#offset), 0);
    this.#offset = 0;
  }

  #write(bytes: Buffer, offset: number, flags = 0): void {
    const fd = openPrivateSync(this.#path, constants.O_WRONLY | flags);
    try {
      if (writeSync(fd, bytes, 0, bytes.length, offset) !== bytes.length)
        throw new Error("Incomplete write of pending stops");
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }
}

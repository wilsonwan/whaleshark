import type { FileHandle } from "node:fs/promises";
import { errorCode } from "@whaleshark/protocol";
import { MethodError } from "./method-error.ts";

export const logCapacity = 64 * 1024 * 1024;
export const stride = 1000;
export const blockSize = 64 * 1024;

export interface LogIndex {
  size: number;
  total: number;
  dropped: number;
  offsets: number[];
  capacity: number;
}

export class LogFileError extends MethodError {}

export function diskFailure() {
  return new LogFileError(errorCode.forgeFailed, "The server could not store or read the job log.");
}

export async function* blocks(
  file: FileHandle,
  { size, capacity }: Pick<LogIndex, "size" | "capacity">,
  start: number,
  check: () => void,
) {
  const buffer = Buffer.allocUnsafe(blockSize);
  while (start < size) {
    check();
    const position = start % capacity;
    const length = Math.min(buffer.length, size - start, capacity - position);
    const { bytesRead } = await file.read(buffer, 0, length, position);
    if (!bytesRead) throw diskFailure();
    check();
    yield buffer.subarray(0, bytesRead);
    start += bytesRead;
  }
}

export class LogWriter {
  #file: FileHandle;
  #capacity: number;
  #size = 0;
  #feeds = 0;
  #terminated = true;
  #boundary = true;
  #check: () => void;
  #reserve: (size: number) => void;

  constructor(
    file: FileHandle,
    check: () => void,
    reserve: (size: number) => void,
    capacity = logCapacity,
  ) {
    this.#file = file;
    this.#check = check;
    this.#reserve = reserve;
    this.#capacity = capacity;
  }

  async write(chunk: Buffer) {
    const capacity = this.#capacity;
    this.#check();
    this.#reserve(Math.min(capacity, this.#size + chunk.length));
    for (let i = 0; i < chunk.length; i++) if (chunk[i] === 10) this.#feeds++;
    if (chunk.length) this.#terminated = chunk.at(-1) === 10;
    for (let at = 0; at < chunk.length;) {
      this.#check();
      const position = this.#size % capacity;
      const length = Math.min(chunk.length - at, capacity - position);
      if (this.#size >= capacity) {
        const previous = Buffer.allocUnsafe(1);
        if (!(await this.#file.read(previous, 0, 1, position + length - 1)).bytesRead)
          throw diskFailure();
        this.#boundary = previous[0] === 10;
      }
      for (let written = 0; written < length;) {
        this.#check();
        const { bytesWritten } = await this.#file.write(
          chunk,
          at + written,
          length - written,
          position + written,
        );
        if (!bytesWritten) throw diskFailure();
        written += bytesWritten;
      }
      at += length;
      this.#size += length;
    }
  }

  async finish(): Promise<LogIndex> {
    const size = this.#size;
    const capacity = this.#capacity;
    let offset = Math.max(0, size - capacity);
    let lineStart = this.#boundary;
    let total = 0;
    const offsets: number[] = [];
    for await (const chunk of blocks(this.#file, { size, capacity }, offset, this.#check)) {
      for (let i = 0; i < chunk.length; i++) {
        if (lineStart) {
          if (total % stride === 0) offsets.push(offset + i);
          total++;
        }
        lineStart = chunk[i] === 10;
      }
      offset += chunk.length;
    }
    return {
      size,
      capacity,
      total,
      offsets,
      dropped: this.#feeds + Number(!this.#terminated) - total,
    };
  }
}

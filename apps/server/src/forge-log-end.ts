import {
  maxForgeLogEndBytes,
  maxForgeLogEndLines,
  type ForgeLogLine,
  type Result,
} from "@whaleshark/protocol";
import { cleanLogLine } from "./forge-log-lines.ts";

export const keptTailBytes = 256 * 1024;

const groupMarker = /^##\[(?:group|endgroup)\]/;
const errorMarker = /^##\[error\]/;

export class LogTail {
  #chunks: Buffer[] = [];
  #size = 0;
  #newlines = 0;
  #trimmed = false;

  push(chunk: Buffer) {
    for (let at = chunk.indexOf(10); at !== -1; at = chunk.indexOf(10, at + 1)) this.#newlines++;
    this.#chunks.push(chunk);
    this.#size += chunk.length;
    while (this.#size - this.#chunks[0]!.length >= keptTailBytes) {
      this.#size -= this.#chunks.shift()!.length;
      this.#trimmed = true;
    }
  }

  lines(): { lines: ForgeLogLine[]; total: number } {
    let text = Buffer.concat(this.#chunks, this.#size);
    if (this.#size > keptTailBytes) {
      text = text.subarray(this.#size - keptTailBytes);
      this.#trimmed = true;
    }
    if (this.#trimmed) {
      const newline = text.indexOf(10);
      text = newline === -1 ? Buffer.alloc(0) : text.subarray(newline + 1);
    }
    const pieces: Buffer[] = [];
    let start = 0;
    for (let end = text.indexOf(10); end !== -1; end = text.indexOf(10, start)) {
      pieces.push(text.subarray(start, end));
      start = end + 1;
    }
    const unfinished = start < text.length;
    if (unfinished) pieces.push(text.subarray(start));
    const total = this.#newlines + (unfinished ? 1 : 0);
    const first = total - pieces.length + 1;
    return {
      lines: pieces.map((bytes, index) => cleanLogLine(first + index, stripReturn(bytes))),
      total,
    };
  }
}

function stripReturn(bytes: Buffer) {
  return bytes.at(-1) === 13 ? bytes.subarray(0, -1) : bytes;
}

function matters(line: ForgeLogLine) {
  return line.text.trim() !== "" && !groupMarker.test(line.text);
}

/**
 * Picks the lines that explain a failure: up to the last `##[error]` line, or the end when there is
 * none, leaving out blank lines and group markers. The result keeps the last of them that fit in
 * `maxForgeLogEndLines` lines and `maxForgeLogEndBytes` of JSON.
 */
export function linesThatMatter(
  lines: readonly ForgeLogLine[],
  total: number,
): Result<"forge.logEnd"> {
  const kept = lines.filter(matters);
  const lastError = kept.findLastIndex((line) => errorMarker.test(line.text));
  const end = lastError === -1 ? kept.length : lastError + 1;
  const chosen = kept.slice(Math.max(0, end - maxForgeLogEndLines), end);
  while (
    chosen.length > 1 &&
    Buffer.byteLength(JSON.stringify({ lines: chosen, total })) > maxForgeLogEndBytes
  )
    chosen.shift();
  return { lines: chosen, total };
}

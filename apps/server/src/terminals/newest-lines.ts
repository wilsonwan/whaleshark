import { maxTerminalReadBytes, maxTerminalReadLines, type Result } from "@whaleshark/protocol";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** The end of `text` that fits in `bytes` as UTF-8, without half a character. */
function endOf(text: string, bytes: number): string {
  const encoded = encoder.encode(text);
  let start = Math.max(0, encoded.length - bytes);
  while (start < encoded.length && (encoded[start]! & 0xc0) === 0x80) start++;
  return decoder.decode(encoded.subarray(start));
}

/** The newest of `lines` that one reply may hold. A newest line that is too long keeps its end. */
export function newestLines(lines: readonly string[]): Result<"terminals.read"> {
  let left = maxTerminalReadBytes;
  let start = lines.length;
  while (start > 0 && lines.length - start < maxTerminalReadLines) {
    const size = Buffer.byteLength(lines[start - 1]!);
    if (size > left) break;
    left -= size;
    start--;
  }
  if (start === lines.length && start > 0)
    return { lines: [endOf(lines[start - 1]!, maxTerminalReadBytes)], cut: true };
  return { lines: lines.slice(start), cut: start > 0 || lines.length >= maxTerminalReadLines };
}

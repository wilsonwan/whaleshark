/** The most leading bytes of a WAV file `wavDurationMs` reads to find its format and its sound. */
export const wavHeaderBytes = 4096;

const text = (bytes: Uint8Array, at: number, length: number) =>
  String.fromCharCode(...bytes.subarray(at, at + length));

/** Whether the bytes start as a WAV file does: `RIFF`, a size, then `WAVE`. */
export function isWav(head: Uint8Array): boolean {
  return head.length >= 12 && text(head, 0, 4) === "RIFF" && text(head, 8, 4) === "WAVE";
}

/**
 * The length of a WAV file's sound, in milliseconds, from its `fmt ` and `data` chunks within its
 * first `wavHeaderBytes`. Undefined when they are not there, or when the format has no byte rate.
 * A `data` chunk that claims more than the file holds counts only what the file holds.
 */
export function wavDurationMs(header: Uint8Array, size: number): number | undefined {
  if (!isWav(header)) return undefined;
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
  let byteRate: number | undefined;
  let at = 12;
  while (at + 8 <= header.length) {
    const id = text(header, at, 4);
    const length = view.getUint32(at + 4, true);
    const body = at + 8;
    if (id === "fmt " && body + 16 <= header.length) byteRate = view.getUint32(body + 8, true);
    if (id === "data") {
      if (!byteRate) return undefined;
      const sound = Math.max(0, Math.min(length, size - body));
      return Math.floor((sound * 1000) / byteRate);
    }
    at = body + length + (length % 2);
  }
  return undefined;
}

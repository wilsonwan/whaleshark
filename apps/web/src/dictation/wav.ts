import { sampleRateHz } from "./pcm";

const headerBytes = 44;

/** A mono 16-bit PCM WAV file of the samples, at the microphone's rate. */
export function encodeWav(samples: readonly Int16Array[]): Uint8Array {
  const count = samples.reduce((sum, chunk) => sum + chunk.length, 0);
  const bytes = new Uint8Array(headerBytes + count * 2);
  const view = new DataView(bytes.buffer);
  const text = (at: number, value: string) => {
    for (let index = 0; index < value.length; index++)
      view.setUint8(at + index, value.charCodeAt(index));
  };
  text(0, "RIFF");
  view.setUint32(4, bytes.length - 8, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRateHz, true);
  view.setUint32(28, sampleRateHz * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, count * 2, true);
  let at = headerBytes;
  for (const chunk of samples)
    for (const sample of chunk) {
      view.setInt16(at, sample, true);
      at += 2;
    }
  return bytes;
}

/** The samples of a WAV file `encodeWav` wrote, or null for any other bytes. */
export function decodeWav(bytes: Uint8Array): Int16Array | null {
  if (bytes.length < headerBytes) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (text(0) !== "RIFF" || text(8) !== "WAVE" || text(36) !== "data") return null;
  if (view.getUint16(22, true) !== 1 || view.getUint32(24, true) !== sampleRateHz) return null;
  const count = Math.min(view.getUint32(40, true), bytes.length - headerBytes) >> 1;
  const samples = new Int16Array(count);
  for (let index = 0; index < count; index++)
    samples[index] = view.getInt16(headerBytes + index * 2, true);
  return samples;
}

/** The length of the samples, in milliseconds. */
export function durationOf(samples: readonly Int16Array[]): number {
  const count = samples.reduce((sum, chunk) => sum + chunk.length, 0);
  return Math.floor((count * 1000) / sampleRateHz);
}

/** The loudness of each of `bars` equal parts of the samples, from 0 to 1. */
export function levelsOf(samples: readonly Int16Array[], bars: number): number[] {
  const all = samples.flatMap((chunk) => Array.from(chunk));
  const size = Math.max(1, Math.ceil(all.length / bars));
  const levels: number[] = [];
  for (let bar = 0; bar < bars; bar++) {
    const part = all.slice(bar * size, (bar + 1) * size);
    if (!part.length) {
      levels.push(0);
      continue;
    }
    const power = part.reduce((sum, sample) => sum + sample * sample, 0) / part.length;
    levels.push(Math.min(1, Math.sqrt(power) / 8192));
  }
  return levels;
}

/** A length such as 0:07 or 2:41. */
export function lengthText(milliseconds: number): string {
  const seconds = Math.round(milliseconds / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

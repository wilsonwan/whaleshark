import { sampleRateHz } from "../dictation/pcm";

const samplesOf = (ms: number) => Math.round((sampleRateHz * ms) / 1000);

/** Made-up quiet room noise, the same every time for the same `seed`. */
export function hush(ms: number, seed = 1, amplitude = 40): Int16Array {
  const out = new Int16Array(samplesOf(ms));
  let state = seed;
  for (let index = 0; index < out.length; index++) {
    state = (state * 1103515245 + 12345) % 2147483648;
    out[index] = Math.round(((state / 2147483648) * 2 - 1) * amplitude);
  }
  return out;
}

/** A made-up voice: a tone that rises and falls in loudness like syllables. */
export function voice(ms: number, amplitude = 6000): Int16Array {
  const out = new Int16Array(samplesOf(ms));
  for (let index = 0; index < out.length; index++) {
    const time = index / sampleRateHz;
    const syllable = 0.6 + 0.4 * Math.sin(2 * Math.PI * 4 * time);
    out[index] = Math.round(amplitude * syllable * Math.sin(2 * Math.PI * 180 * time));
  }
  return out;
}

export function joined(...parts: Int16Array[]): Int16Array {
  const out = new Int16Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** Splits audio into the 200 ms chunks the microphone delivers. */
export function chunks(samples: Int16Array, size = 3200): Int16Array[] {
  const out: Int16Array[] = [];
  for (let at = 0; at < samples.length; at += size) out.push(samples.slice(at, at + size));
  return out;
}

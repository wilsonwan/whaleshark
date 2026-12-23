import { readAloudSampleRate } from "@whaleshark/protocol";

/** Mono samples of 16 bits. */
export interface Sound {
  pcm: Int16Array;
  /** Samples a second. */
  rate: number;
}

/** Signed 16-bit little-endian samples. An odd last byte is left out. */
export function readPcm(bytes: Buffer): Int16Array {
  const pcm = new Int16Array(bytes.length >> 1);
  for (let index = 0; index < pcm.length; index++) pcm[index] = bytes.readInt16LE(index * 2);
  return pcm;
}

const formatPcm = 1;
const formatExtensible = 0xfffe;

/** The first channel of a WAV file of 16-bit PCM, or undefined for anything else. */
export function readWave(file: Buffer): Sound | undefined {
  if (file.toString("latin1", 0, 4) !== "RIFF" || file.toString("latin1", 8, 12) !== "WAVE")
    return undefined;
  let format: { channels: number; rate: number } | undefined;
  for (let at = 12; at + 8 <= file.length;) {
    const name = file.toString("latin1", at, at + 4);
    const start = at + 8;
    // A file sent while it is made gives a length past its end, or the largest there is.
    const end = Math.min(start + file.readUInt32LE(at + 4), file.length);
    if (name === "fmt " && end - start >= 16) {
      const kind = file.readUInt16LE(start);
      if (kind !== formatPcm && kind !== formatExtensible) return undefined;
      if (file.readUInt16LE(start + 14) !== 16) return undefined;
      format = { channels: file.readUInt16LE(start + 2), rate: file.readUInt32LE(start + 4) };
      if (!format.channels || format.rate < 8000 || format.rate > 192_000) return undefined;
    }
    if (name === "data" && format) {
      const all = readPcm(file.subarray(start, end));
      const { channels, rate } = format;
      if (channels === 1) return { pcm: all, rate };
      const pcm = new Int16Array(Math.floor(all.length / channels));
      for (let index = 0; index < pcm.length; index++) pcm[index] = all[index * channels]!;
      return { pcm, rate };
    }
    at = end + ((end - start) % 2);
  }
  return undefined;
}

/** The same sound at the rate of a reading. */
export function atReadingRate({ pcm, rate }: Sound): Int16Array {
  if (rate === readAloudSampleRate) return pcm;
  const step = rate / readAloudSampleRate;
  const out = new Int16Array(Math.floor(pcm.length / step));
  for (let index = 0; index < out.length; index++) {
    const from = index * step;
    if (step > 1) {
      let sum = 0;
      const end = Math.min(from + step, pcm.length);
      for (let at = Math.floor(from); at < end; at++)
        sum += pcm[at]! * (Math.min(at + 1, end) - Math.max(at, from));
      out[index] = Math.round(sum / (end - from));
    } else {
      const at = Math.floor(from);
      const next = pcm[at + 1] ?? pcm[at]!;
      out[index] = Math.round(pcm[at]! + (next - pcm[at]!) * (from - at));
    }
  }
  return out;
}

/** The length of one stretch of sound that is laid over the next by half: 30 ms. */
const frame = Math.round(readAloudSampleRate * 0.03);
const half = frame / 2;
/** How far a stretch is moved to fit the one before it: 10 ms, a whole wave of a low voice. */
const reach = Math.round(readAloudSampleRate * 0.01);
const coarse = 4;

function fit(pcm: Int16Array, natural: number, near: number): number {
  let best = near;
  let bestScore = -Infinity;
  const last = pcm.length - frame;
  for (let at = Math.max(0, near - reach); at <= Math.min(last, near + reach); at += coarse) {
    let score = 0;
    let power = 1;
    for (let index = 0; index < half; index += coarse) {
      const sample = pcm[at + index]!;
      score += sample * (pcm[natural + index] ?? 0);
      power += sample * sample;
    }
    score /= Math.sqrt(power);
    if (score > bestScore) {
      bestScore = score;
      best = at;
    }
  }
  return best;
}

/** The same speech said faster or slower, at the same pitch. */
export function atSpeed(pcm: Int16Array, speed: number): Int16Array {
  if (speed === 1 || pcm.length <= frame * 2) return pcm;
  const out = new Int16Array(Math.floor(pcm.length / speed));
  out.set(pcm.subarray(0, half));
  let from = 0;
  let written = half;
  while (written < out.length) {
    const natural = from + half;
    const near = Math.min(Math.round(written * speed), pcm.length - frame);
    from = fit(pcm, natural, Math.max(0, near));
    for (let index = 0; index < half && written + index < out.length; index++) {
      const weight = index / half;
      out[written + index] = Math.round(
        (pcm[natural + index] ?? 0) * (1 - weight) + pcm[from + index]! * weight,
      );
    }
    written += half;
  }
  return out;
}

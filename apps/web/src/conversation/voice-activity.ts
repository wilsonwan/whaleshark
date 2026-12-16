import { sampleRateHz } from "../dictation/pcm";

export const frameMs = 20;
const frameSamples = (sampleRateHz * frameMs) / 1000;

export interface VoiceActivityOptions {
  /** How long a pause ends what is said, in milliseconds. */
  pauseMs: number;
  /** How much voiced sound starts speech, in milliseconds. */
  startMs: number;
  /** How much voiced sound starts speech while the app is speaking itself. */
  strictStartMs: number;
}

export type VoiceEvent =
  /** `backMs`: how long before the end of the audio fed so far the speech began. */
  { kind: "start"; backMs: number } | { kind: "end" };

const quietestSpeech = 0.012;
const quietestStrictSpeech = 0.03;
const aboveNoise = 3;
const strictAboveNoise = 6;
const firstNoise = 0.003;
const noiseRise = 0.002;
const warmUpFrames = 15;

/** The root mean square of the samples, from 0 for silence to 1 for full scale. */
export function rms(samples: Int16Array): number {
  if (!samples.length) return 0;
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.sqrt(sum / samples.length) / 32768;
}

/** A level for a meter, from 0 at -60 dBFS or below to 1 at full scale. */
export function meterLevel(level: number): number {
  if (level <= 0) return 0;
  return Math.min(1, Math.max(0, (20 * Math.log10(level) + 60) / 60));
}

/**
  Finds where speech starts and ends in 16 kHz audio. Time is counted in samples, so the result
  depends only on the audio. In strict mode, used while the app's own voice may be heard, speech
  has to be louder and last longer before it counts.
*/
export function createVoiceActivity(options: VoiceActivityOptions) {
  let noise = firstNoise;
  let frames = 0;
  let voicedMs = 0;
  let silentMs = 0;
  let speaking = false;
  let level = 0;
  let pending = new Int16Array(0);

  function frame(samples: Int16Array, strict: boolean): VoiceEvent | undefined {
    const value = rms(samples);
    level = value;
    if (frames < warmUpFrames) {
      noise = frames ? Math.max(noise, value) : value;
      frames++;
      return undefined;
    }
    const floor = strict ? quietestStrictSpeech : quietestSpeech;
    const voiced = value > Math.max(floor, noise * (strict ? strictAboveNoise : aboveNoise));
    noise = value < noise ? value : noise + (value - noise) * noiseRise;
    if (!speaking) {
      voicedMs = voiced ? voicedMs + frameMs : Math.max(0, voicedMs - frameMs);
      if (voicedMs >= (strict ? options.strictStartMs : options.startMs)) {
        speaking = true;
        silentMs = 0;
        const backMs = voicedMs * 2;
        voicedMs = 0;
        return { kind: "start", backMs };
      }
      return undefined;
    }
    silentMs = voiced ? 0 : silentMs + frameMs;
    if (silentMs >= options.pauseMs) {
      speaking = false;
      silentMs = 0;
      return { kind: "end" };
    }
    return undefined;
  }

  return {
    /** Feeds audio in order. Returns what happened in it, in order. */
    feed(samples: Int16Array, strict = false): VoiceEvent[] {
      const all = new Int16Array(pending.length + samples.length);
      all.set(pending);
      all.set(samples, pending.length);
      const events: VoiceEvent[] = [];
      let at = 0;
      for (; at + frameSamples <= all.length; at += frameSamples) {
        const event = frame(all.subarray(at, at + frameSamples), strict);
        if (event?.kind === "start")
          events.push({
            kind: "start",
            backMs: event.backMs + ((all.length - at - frameSamples) * 1000) / sampleRateHz,
          });
        else if (event) events.push(event);
      }
      pending = all.slice(at);
      return events;
    },
    /** The level of the last frame, from 0 to 1, as `rms` gives it. */
    level: () => level,
    speaking: () => speaking,
    /** Forgets speech in progress, keeping what it learnt of the noise. */
    reset() {
      speaking = false;
      voicedMs = 0;
      silentMs = 0;
      pending = new Int16Array(0);
    },
  };
}

export type VoiceActivity = ReturnType<typeof createVoiceActivity>;

import { useEffect, useState } from "react";
import { levelMs, type Sound, type SoundFeed } from "../ui/SoundBars";
import { usePageVisible } from "../ui/usePageVisible";
import { sampleRateHz } from "./pcm";

const quietestDb = -52;
const loudestDb = -20;
const heardLevel = 0.2;
export const unheardAfterMs = 5000;

const samplesPerLevel = (sampleRateHz * levelMs) / 1000;

/** The height for a loudness between 0 and 1: 0 for a quiet room, near 1 for a normal voice. */
export function soundLevel(rms: number): number {
  if (rms <= 0) return 0;
  const db = 20 * Math.log10(rms);
  return Math.min(1, Math.max(0, (db - quietestDb) / (loudestDb - quietestDb)));
}

function measure(pcm: Int16Array): Sound {
  const levels: number[] = [];
  let silent = true;
  for (let at = 0; at < pcm.length; at += samplesPerLevel) {
    const part = pcm.subarray(at, at + samplesPerLevel);
    let sum = 0;
    for (const sample of part) sum += sample * sample;
    if (sum) silent = false;
    levels.push(soundLevel(Math.sqrt(sum / part.length) / 32768));
  }
  return { levels, silent };
}

/** A feed of the sound given to `hear`. Sound is not measured while nobody listens to the feed. */
export function createSoundFeed(): SoundFeed & { hear: (pcm: Int16Array) => void } {
  const listeners = new Set<(sound: Sound) => void>();
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    hear(pcm) {
      if (!listeners.size || !pcm.length) return;
      const sound = measure(pcm);
      for (const listener of listeners) listener(sound);
    },
  };
}

export const silentLine = "No sound from the microphone. Is it muted?";
const unheardLines = {
  silent: silentLine,
  quiet: "Nothing heard. Check the microphone.",
} as const;

/** A line to show once nothing was heard for `unheardAfterMs` while `listening`. */
export function useUnheard(feed: SoundFeed, listening: boolean): string | undefined {
  const [unheard, setUnheard] = useState<keyof typeof unheardLines>();
  const visible = usePageVisible();
  useEffect(() => {
    if (!listening || !visible) return;
    let last: keyof typeof unheardLines = "silent";
    let shown: typeof unheard;
    const show = (next: typeof unheard) => {
      if (next !== shown) setUnheard(next);
      shown = next;
    };
    const wait = () => setTimeout(() => show(last), unheardAfterMs);
    let timer = wait();
    const stop = feed.subscribe(({ levels, silent }) => {
      last = silent ? "silent" : "quiet";
      if (levels.some((level) => level >= heardLevel)) {
        clearTimeout(timer);
        timer = wait();
        show(undefined);
      } else if (shown) show(last);
    });
    return () => {
      stop();
      clearTimeout(timer);
      show(undefined);
    };
  }, [feed, listening, visible]);
  return unheard && unheardLines[unheard];
}

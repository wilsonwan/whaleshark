import { useSyncExternalStore } from "react";
import { registerDictation } from "./shortcut";
import type { DictationSource } from "./source";

interface Running {
  /** Where speech becomes text. Missing for a recording that goes as raw audio. */
  dictation?: DictationSource;
  finish: () => void;
}

interface Entry extends Running {
  done: Promise<void>;
}

let running: readonly Entry[] = [];
let level = 0;
const levelListeners = new Set<() => void>();

/** A level for a meter, from 0 at -60 dBFS or below to 1 at full scale. */
export function meterLevel(level: number): number {
  if (level <= 0) return 0;
  return Math.min(1, Math.max(0, (20 * Math.log10(level) + 60) / 60));
}

function setLevel(next: number) {
  if (next === level) return;
  level = next;
  for (const listener of levelListeners) listener();
}

const together = (entries: readonly Entry[]) =>
  entries.length ? Promise.all(entries.map((entry) => entry.done)).then(() => {}) : undefined;

/**
 * Notes a dictation or recording that begins, and finishes those before it: one listens at a
 * time. `ready` resolves once the same connection can take this one, and is missing when it can now.
 */
export function startOngoing(started: Running) {
  const before = running;
  for (const entry of before) entry.finish();
  const busy = running.filter(
    (entry) => entry.dictation && entry.dictation === started.dictation && before.includes(entry),
  );
  let settle!: () => void;
  const done = new Promise<void>((resolve) => {
    settle = resolve;
  });
  const entry: Entry = { ...started, done };
  running = [...running, entry];
  const letGo = registerDictation({
    start: () => {},
    listening: () => true,
    finish: started.finish,
    rank: "away",
  });
  setLevel(0);
  return {
    ready: together(busy),
    sound: (pcm: Int16Array) => {
      if (entry !== running.at(-1) || !levelListeners.size || !pcm.length) return;
      let sum = 0;
      for (const sample of pcm) sum += sample * sample;
      setLevel(meterLevel(Math.sqrt(sum / pcm.length) / 32768));
    },
    end: () => {
      letGo();
      running = running.filter((other) => other !== entry);
      settle();
    },
  };
}

/** Whether a dictation of this window still uses the source, so that waiting for it is enough. */
export const usedHere = (dictation: DictationSource) =>
  running.some((entry) => entry.dictation === dictation);

/** Finishes what listens, and resolves once its words are in their box. Undefined when nothing does. */
export function finishOngoing(): Promise<void> | undefined {
  const entries = running;
  for (const entry of entries) entry.finish();
  return together(entries.filter((entry) => running.includes(entry)));
}

/** How loud the microphone of the dictation is now, from 0 to 1. */
export const useOngoingLevel = () =>
  useSyncExternalStore(
    (listener) => {
      levelListeners.add(listener);
      return () => {
        levelListeners.delete(listener);
      };
    },
    () => level,
    () => level,
  );

/** Finishes everything and forgets it, as when the app goes away. */
export function forgetOngoing() {
  void finishOngoing();
  running = [];
}

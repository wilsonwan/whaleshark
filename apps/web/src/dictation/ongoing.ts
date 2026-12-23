import { registerDictation } from "./shortcut";
import { createSoundFeed } from "./sound";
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
const { hear, ...feed } = createSoundFeed();

/** What the microphone of the latest dictation or recording hears. */
export const ongoingSound = feed;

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
  return {
    ready: together(busy),
    sound: (pcm: Int16Array) => {
      if (entry === running.at(-1)) hear(pcm);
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

/** Finishes everything and forgets it, as when the app goes away. */
export function forgetOngoing() {
  void finishOngoing();
  running = [];
}

import { availableParallelism, totalmem } from "node:os";
import type { ModelEntry } from "./models.ts";

/** What decides how well a computer turns speech into text. */
export interface SpeechComputer {
  /** Bytes in all. */
  memory: number;
  threads: number;
}

export const thisComputer = (): SpeechComputer => ({
  memory: totalmem(),
  threads: availableParallelism(),
});

/** The threads of the Ryzen 4750U that `measured` comes from. */
const measuredThreads = 16;
/** Seconds of speech turned into text in one second, for the words to keep up with the speaker. */
const leastSpeed = 2;
const memoryForOthers = 1e9;
const memoryPerModelByte = 1.5;

function runsWell(
  { bytes, measured }: ModelEntry,
  { memory, threads, gpu }: SpeechComputer & { gpu: boolean },
): boolean {
  if (bytes * memoryPerModelByte + memoryForOthers > memory) return false;
  if (!measured) return true;
  const share = Math.min(1, threads / measuredThreads);
  return (gpu ? measured.gpuSpeed : measured.cpuSpeed * share) >= leastSpeed;
}

const primary = (tag: string) => tag.split("-")[0]!.toLowerCase();

/**
 * The first model that runs well and hears every one of the languages, else the first that runs
 * well and hears the most used one, which is the first.
 */
export function recommendModel(
  models: readonly ModelEntry[],
  languages: readonly string[],
  computer: SpeechComputer & { gpu: boolean },
): string | null {
  const spoken = languages.map(primary);
  const able = models.filter((model) => !model.manualOnly && runsWell(model, computer));
  const best =
    able.find(({ hears }) => spoken.every((language) => hears.includes(language))) ??
    able.find(({ hears }) => hears.includes(spoken[0]!));
  return best?.id ?? null;
}

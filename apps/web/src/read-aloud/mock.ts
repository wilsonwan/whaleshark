import { readAloudSampleRate, type ReadAloudState } from "@whaleshark/protocol";
import { failed, ok } from "../sessions/project-actions";
import type { ReadAloudSource, ReadAloudStatus } from "./source";

/** How long the sample voice takes to say one character. */
const msPerCharacter = 55;

const sampleState: ReadAloudState = {
  model: {
    id: "kokoro-82m",
    name: "Kokoro 82M",
    bytes: 103_183_000,
    licence: "Apache-2.0",
    download: { state: "ready" },
  },
  voices: [
    { id: "af_heart", name: "Heart", language: "American English" },
    { id: "af_bella", name: "Bella", language: "American English" },
    { id: "am_michael", name: "Michael", language: "American English" },
  ],
  engine: { state: "stopped" },
};

/** Silence as base64 PCM, in whole groups of three samples, which are six bytes. */
function silence(characters: number, speed: number): string {
  const seconds = (characters * msPerCharacter) / 1000 / speed;
  const groups = Math.round((seconds * readAloudSampleRate) / 3);
  return "AAAAAAAA".repeat(groups);
}

/** A voice that says nothing, at the pace of speech, for sample data and tests. */
export function createMockReadAloud(): ReadAloudSource {
  let status: ReadAloudStatus = { status: "available", state: sampleState };
  const listeners = new Set<() => void>();
  const readings = new Map<
    string,
    { text: string; pieces: { start: number; end: number }[]; next: number; speed: number }
  >();
  let count = 0;
  const publish = (state: ReadAloudState) => {
    status = { status: "available", state };
    for (const listener of listeners) listener();
  };
  return {
    sample: true,
    status: () => status,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    download: () => {
      publish({ ...sampleState, model: { ...sampleState.model, download: { state: "ready" } } });
      return Promise.resolve(ok(undefined));
    },
    cancelDownload: () => Promise.resolve(ok(undefined)),
    deleteModel: () => {
      publish({ ...sampleState, model: { ...sampleState.model, download: { state: "absent" } } });
      return Promise.resolve(ok(undefined));
    },
    start({ text, speed }) {
      const pieces: { start: number; end: number }[] = [];
      for (const match of text.matchAll(/[^\n.!?]+[.!?]*/g)) {
        const start = match.index + (match[0].length - match[0].trimStart().length);
        const end = match.index + match[0].trimEnd().length;
        if (end > start) pieces.push({ start, end });
      }
      const reading = `sample-${++count}`;
      readings.set(reading, { text, pieces, next: 0, speed });
      return Promise.resolve(ok({ reading, pieces }));
    },
    async next({ reading, speed }) {
      const entry = readings.get(reading);
      if (!entry) return failed("The reading has ended", "not_found");
      if (speed !== undefined) entry.speed = speed;
      const piece = entry.next++;
      const { start, end } = entry.pieces[piece]!;
      await new Promise((resolve) => setTimeout(resolve, 30));
      const last = piece === entry.pieces.length - 1;
      if (last) readings.delete(reading);
      return ok({ piece, audio: silence(end - start, entry.speed), last });
    },
    stop(reading) {
      readings.delete(reading);
    },
  };
}

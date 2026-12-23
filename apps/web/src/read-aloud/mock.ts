import {
  readAloudSampleRate,
  type ReadAloudCloud,
  type ReadAloudService,
  type ReadAloudState,
} from "@whaleshark/protocol";
import { failed, ok } from "../sessions";
import type { ReadAloudSource, ReadAloudStatus } from "./source";

/** How long the sample voice takes to say one character. */
const msPerCharacter = 55;

const service = (
  id: ReadAloudService,
  model: string | null,
  voice: string | null,
  hasModels = true,
) => ({ id, keySet: false, consented: false, hasModels, model, voice });

type ServiceState = ReadAloudCloud["services"][number];

export const sampleCloud: ReadAloudCloud = {
  customAddress: null,
  services: [
    service("xai", null, "eve", false),
    service("groq", "canopylabs/orpheus-v1-english", "hannah"),
    service("openrouter", null, null),
    {
      ...service("elevenlabs", "eleven_flash_v2_5", "george"),
      keySet: true,
      consented: true,
    },
    service("custom", null, null),
  ],
};

const sampleModels: Partial<Record<ReadAloudService, { id: string; name: string }[]>> = {
  groq: [{ id: "canopylabs/orpheus-v1-english", name: "Orpheus English" }],
  openrouter: [{ id: "hexgrad/kokoro-82m", name: "Kokoro 82M" }],
  elevenlabs: [
    { id: "eleven_flash_v2_5", name: "Eleven Flash v2.5" },
    { id: "eleven_multilingual_v2", name: "Eleven Multilingual v2" },
  ],
};

const sampleVoices: Partial<
  Record<ReadAloudService, { id: string; name: string; note?: string }[]>
> = {
  xai: [{ id: "eve", name: "Eve" }],
  groq: [{ id: "hannah", name: "Hannah" }],
  openrouter: [{ id: "af_heart", name: "af_heart" }],
  elevenlabs: [
    { id: "george", name: "George", note: "british, male" },
    { id: "sarah", name: "Sarah", note: "american, female" },
  ],
};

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
export function createMockReadAloud(initial = sampleCloud): ReadAloudSource {
  let state: ReadAloudState = { ...sampleState, cloud: initial };
  let status: ReadAloudStatus = { status: "available", state };
  const listeners = new Set<() => void>();
  const readings = new Map<
    string,
    { text: string; pieces: { start: number; end: number }[]; next: number; speed: number }
  >();
  let count = 0;
  const publish = (change: Partial<ReadAloudState>) => {
    state = { ...state, ...change };
    status = { status: "available", state };
    for (const listener of listeners) listener();
    return Promise.resolve(ok(undefined));
  };
  const cloud = () => state.cloud ?? initial;
  const change = (id: ReadAloudService, next: Partial<ServiceState>) =>
    publish({
      cloud: {
        ...cloud(),
        services: cloud().services.map((entry) =>
          entry.id === id ? { ...entry, ...next } : entry,
        ),
      },
    });
  return {
    sample: true,
    status: () => status,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    download: () => publish({ model: { ...state.model, download: { state: "ready" } } }),
    cancelDownload: () => Promise.resolve(ok(undefined)),
    deleteModel: () => publish({ model: { ...state.model, download: { state: "absent" } } }),
    async configure({ customAddress }) {
      if (customAddress !== cloud().customAddress) await change("custom", { consented: false });
      return publish({ cloud: { ...cloud(), customAddress } });
    },
    setKey: ({ service }) => change(service, { keySet: true, keySharing: undefined }),
    removeKey: ({ service }) => change(service, { keySet: false, keySharing: undefined }),
    consent: ({ service, given }) => change(service, { consented: given }),
    cloudModels: ({ service }) => Promise.resolve(ok({ models: sampleModels[service] ?? [] })),
    cloudVoices: ({ service }) => Promise.resolve(ok({ voices: sampleVoices[service] ?? [] })),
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

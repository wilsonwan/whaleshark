import {
  maxCloudVoices,
  maxReadAloudPieceSamples,
  maxReadAloudTextFieldLength,
  readAloudSampleRate,
  type ReadAloudService,
  type Result,
} from "@whaleshark/protocol";
import type { IncomingMessage } from "node:http";
import { checkedLookup, parseAddress, type Resolve } from "../dictation/cloud-address.ts";
import {
  askProvider,
  ProviderError,
  readBody,
  refusal,
  unreadable,
} from "../dictation/cloud-request.ts";
import type { SessionClock } from "../timeline.ts";
import { cutText } from "../dictation/piece-text.ts";
import { longPiece } from "./pieces.ts";
import { atReadingRate, readPcm, readWave } from "./sound.ts";

export type CloudModel = Result<"readAloud.cloudModels">["models"][number];
export type CloudVoice = Result<"readAloud.cloudVoices">["voices"][number];

export interface ServiceVoice {
  service: ReadAloudService;
  model: string | null;
  voice: string | null;
}

export interface ServiceAccess {
  key: () => string;
  customAddress: string | null;
  clock: SessionClock;
  signal: AbortSignal;
  resolve?: Resolve;
  /** Takes the place of each service's own origin, for tests. */
  origin?: string;
}

interface Service {
  name: string;
  /** The base of its interface, or null for the address the person typed. */
  address: string | null;
  hasModels: boolean;
  model: string | null;
  voice: string | null;
  /** The longest text of one request, in UTF-16 code units. */
  longest: number;
  speech: (voice: ServiceVoice, text: string) => { path: string; body: object };
  /** The rate of the samples of a service asked for them without a WAV header. */
  bareRate?: (model: string | null) => number;
  authorization?: (key: string) => Record<string, string>;
}

const openAiSpeech =
  (format: "pcm" | "wav") =>
  ({ model, voice }: ServiceVoice, text: string) => ({
    path: "/audio/speech",
    body: { model, input: text, ...(voice !== null && { voice }), response_format: format },
  });

export const services: Record<ReadAloudService, Service> = {
  xai: {
    name: "xAI",
    address: "https://api.grok.com/v1",
    hasModels: false,
    model: null,
    voice: "eve",
    longest: longPiece,
    speech: ({ voice }, text) => ({
      path: "/tts",
      body: {
        text,
        voice_id: voice,
        language: "auto",
        output_format: { codec: "pcm", sample_rate: readAloudSampleRate },
      },
    }),
    bareRate: () => readAloudSampleRate,
  },
  groq: {
    name: "Groq",
    address: "https://api.groq.com/openai/v1",
    hasModels: true,
    model: "canopylabs/orpheus-v1-english",
    voice: "hannah",
    longest: 200,
    speech: openAiSpeech("wav"),
  },
  openrouter: {
    name: "OpenRouter",
    address: "https://openrouter.ai/api/v1",
    hasModels: true,
    model: null,
    voice: null,
    longest: longPiece,
    speech: openAiSpeech("pcm"),
    bareRate: (model) => (model?.startsWith("heygen/") ? 44_100 : readAloudSampleRate),
  },
  elevenlabs: {
    name: "ElevenLabs",
    address: "https://api.elevenlabs.io",
    hasModels: true,
    model: "eleven_flash_v2_5",
    voice: "JBFqnCBsd6RMkjVDRZzb",
    longest: longPiece,
    speech: ({ model, voice }, text) => ({
      path: `/v1/text-to-speech/${encodeURIComponent(voice ?? "")}?output_format=pcm_${readAloudSampleRate}`,
      body: { text, model_id: model },
    }),
    bareRate: () => readAloudSampleRate,
    authorization: (key) => ({ "xi-api-key": key }),
  },
  custom: {
    name: "Custom",
    address: null,
    hasModels: true,
    model: null,
    voice: null,
    longest: longPiece,
    speech: openAiSpeech("wav"),
  },
};

const groqVoices: Record<string, readonly string[]> = {
  "canopylabs/orpheus-v1-english": ["Autumn", "Diana", "Hannah", "Austin", "Daniel", "Troy"],
  "canopylabs/orpheus-arabic-saudi": ["Abdullah", "Fahad", "Sultan", "Lulwa", "Noura", "Aisha"],
};

const maxSoundBytes = 4 * maxReadAloudPieceSamples * 2;
const maxListBytes = 8 * 1024 * 1024;
const maxVoicePages = 10;

/** Several voices take words in brackets as directions, and would act them instead of saying them. */
const withoutDirections = (text: string) =>
  text
    .replace(/<(\/?[a-z][^<>]*)>/gi, " $1 ")
    .replaceAll("[", "(")
    .replaceAll("]", ")");

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function parsed(body: Buffer | undefined): unknown {
  try {
    return body && JSON.parse(body.toString("utf8"));
  } catch {
    return undefined;
  }
}

function failureDetail(body: Buffer | undefined): unknown {
  const value = parsed(body);
  if (!isRecord(value)) return undefined;
  for (const part of [value.error, value.detail]) {
    if (typeof part === "string") return part;
    if (isRecord(part) && typeof part.message === "string") return part.message;
  }
  return value.message;
}

const word = (value: unknown) =>
  typeof value === "string" && value.trim()
    ? cutText(value.trim(), maxReadAloudTextFieldLength)
    : undefined;

function ask<Reply>(
  service: ReadAloudService,
  request: { path: string; body?: object },
  access: ServiceAccess,
  read: (response: IncomingMessage) => Promise<Reply>,
): Promise<Reply> {
  const { name, address, authorization } = services[service];
  const base = address === null ? parseAddress(access.customAddress ?? "") : new URL(address);
  const [path = "", query = ""] = request.path.split("?");
  const url = access.origin && address !== null ? new URL(access.origin) : new URL(base.origin);
  url.pathname = base.pathname.replace(/\/$/, "") + path;
  url.search = query;
  const key = access.key();
  const body = request.body && Buffer.from(JSON.stringify(request.body));
  return askProvider({
    name,
    url,
    method: body ? "POST" : "GET",
    headers: {
      ...(authorization?.(key) ?? { Authorization: `Bearer ${key}` }),
      ...(body && { "Content-Type": "application/json", "Content-Length": body.length }),
    },
    ...(body && { body }),
    ...(address === null && { lookup: checkedLookup(access.resolve) }),
    clock: access.clock,
    signal: access.signal,
    read: async (response) => {
      if (response.statusCode === 200) return read(response);
      throw await refusal(response, {
        name,
        key,
        page: "Read aloud",
        detail: failureDetail,
        quotesKeyRefusal: true,
      });
    },
  });
}

/** Says a text at the voice's own speed, as samples at 24 kHz. */
export function sayWith(
  voice: ServiceVoice,
  text: string,
  access: ServiceAccess,
): Promise<Int16Array> {
  const { name, speech, bareRate } = services[voice.service];
  return ask(voice.service, speech(voice, withoutDirections(text)), access, async (response) => {
    const type = response.headers["content-type"] ?? "";
    const bytes = await readBody(response, maxSoundBytes);
    if (!bytes) throw new ProviderError(`${name} sent more sound than a sentence takes.`);
    const wave = readWave(bytes);
    const rate = /json|text|mpeg|ogg|flac|wav/i.test(type) ? undefined : bareRate?.(voice.model);
    if (!wave && rate === undefined) throw unreadable(name);
    const pcm = atReadingRate(wave ?? { pcm: readPcm(bytes), rate: rate! });
    if (!pcm.length) throw new ProviderError(`${name} sent no sound.`);
    return pcm;
  });
}

async function list(
  service: ReadAloudService,
  path: string,
  access: ServiceAccess,
): Promise<unknown> {
  return ask(service, { path }, access, async (response) => {
    const value = parsed(await readBody(response, maxListBytes));
    if (value === undefined) throw unreadable(services[service].name);
    return value;
  });
}

function rows(service: ReadAloudService, value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw unreadable(services[service].name);
  return value.filter(isRecord).slice(0, maxCloudVoices);
}

/** The speech models of OpenRouter whose weights are on Hugging Face, as read there in December 2026. */
const openWeights = new Set([
  "canopylabs/orpheus-3b-0.1-ft",
  "fish-audio/s2-pro",
  "hexgrad/kokoro-82m",
  "mistralai/voxtral-mini-tts-2603",
  "qwen/qwen3-tts-1.7b",
  "resembleai/chatterbox-multilingual",
  "resembleai/chatterbox-turbo",
  "sesame/csm-1b",
]);

const hasOpenWeights = ({ id, hugging_face_id }: Record<string, unknown>) =>
  !!word(hugging_face_id) || (typeof id === "string" && openWeights.has(id));

async function openRouterModels(access: ServiceAccess) {
  const reply = await list("openrouter", "/audio/speech/models", access);
  return rows("openrouter", isRecord(reply) ? reply.data : undefined);
}

/** The models of the service that speak, or none where it has no list of them. */
export async function modelsOf(
  service: ReadAloudService,
  access: ServiceAccess,
): Promise<CloudModel[]> {
  switch (service) {
    case "xai":
    case "custom":
      return [];
    case "groq":
      return [
        { id: "canopylabs/orpheus-v1-english", name: "Orpheus English" },
        { id: "canopylabs/orpheus-arabic-saudi", name: "Orpheus Arabic (Saudi)" },
      ];
    case "openrouter":
      return named((await openRouterModels(access)).filter(hasOpenWeights), "id", "name");
    case "elevenlabs":
      return named(
        rows(service, await list(service, "/v1/models", access)).filter(
          (model) => model.can_do_text_to_speech === true,
        ),
        "model_id",
        "name",
      );
  }
}

function named(
  items: Record<string, unknown>[],
  id: string,
  name: string,
  note?: (item: Record<string, unknown>) => string | undefined,
): CloudVoice[] {
  return items.flatMap((item) => {
    const own = item[id];
    if (typeof own !== "string" || !own) return [];
    const about = note?.(item);
    return [{ id: own, name: word(item[name]) ?? own, ...(about && { note: about }) }];
  });
}

/** The voices of the model, or none where the service has no list of them. */
export async function voicesOf(
  service: ReadAloudService,
  model: string | null,
  access: ServiceAccess,
): Promise<CloudVoice[]> {
  switch (service) {
    case "custom":
      return [];
    case "groq":
      return (groqVoices[model ?? ""] ?? []).map((name) => ({ id: name.toLowerCase(), name }));
    case "xai": {
      const reply = await list(service, "/tts/voices", access);
      return named(
        rows(service, isRecord(reply) ? reply.voices : undefined),
        "voice_id",
        "name",
        (voice) => word(voice.language),
      );
    }
    case "openrouter": {
      const found = (await openRouterModels(access)).find((item) => item.id === model);
      return openRouterVoices(found).map((id) => ({ id, name: word(id) ?? id }));
    }
    case "elevenlabs": {
      const voices: Record<string, unknown>[] = [];
      let next: unknown;
      for (let page = 0; page < maxVoicePages; page++) {
        const query = new URLSearchParams({
          page_size: "100",
          include_total_count: "false",
          ...(typeof next === "string" && { next_page_token: next }),
        });
        const reply = await list(service, `/v2/voices?${query.toString()}`, access);
        if (!isRecord(reply)) throw unreadable(services[service].name);
        voices.push(...rows(service, reply.voices));
        next = reply.next_page_token;
        if (reply.has_more !== true || typeof next !== "string") break;
      }
      return named(voices.slice(0, maxCloudVoices), "voice_id", "name", ({ labels }) =>
        isRecord(labels) ? word([labels.accent, labels.gender].filter(word).join(", ")) : undefined,
      );
    }
  }
}

function openRouterVoices(model: Record<string, unknown> | undefined): string[] {
  const outputs = Array.isArray(model?.output_modalities) ? model.output_modalities : [];
  const speech: unknown = outputs.find((item: unknown) => isRecord(item) && item.type === "speech");
  const parameters = isRecord(speech) && speech.supported_parameters;
  const voice = isRecord(parameters) && parameters.voice;
  const values: unknown = isRecord(voice) && voice.values;
  return Array.isArray(values)
    ? values
        .filter((id): id is string => typeof id === "string" && id !== "")
        .slice(0, maxCloudVoices)
    : [];
}

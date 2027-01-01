import { dictationSampleRate, type CloudProvider } from "@whaleshark/protocol";
import type { IncomingMessage } from "node:http";
import type { SessionClock } from "../timeline.ts";
import { checkedLookup, parseAddress, type Resolve } from "./cloud-address.ts";
import { askProvider, ProviderError, readBody, refusal, unreadable } from "./cloud-request.ts";
import type { Transcript } from "./speech-engine.ts";
import { cutText } from "./piece-text.ts";

export const providers = {
  openai: {
    name: "OpenAI",
    model: "gpt-transcribe",
    address: "https://api.openai.com/v1/audio/transcriptions",
  },
  xai: {
    name: "xAI",
    model: "grok-voice-transcribe-2.0",
    address: "https://api.x.ai/v1/stt",
  },
  groq: {
    name: "Groq",
    model: "whisper-large-v3-turbo",
    address: "https://api.groq.com/openai/v1/audio/transcriptions",
  },
  openrouter: {
    name: "OpenRouter",
    model: "openai/whisper-large-v3",
    address: "https://openrouter.ai/api/v1/audio/transcriptions",
  },
  custom: { name: "Custom", model: null, address: null },
} as const;

export interface CloudTranscriber {
  transcribe(
    pcm: Int16Array,
    wordList: readonly string[],
    signal: AbortSignal,
  ): Promise<Transcript>;
}

interface CloudOptions {
  provider: CloudProvider;
  model: string;
  customAddress: string | null;
  key: () => string;
  clock: SessionClock;
  resolve?: Resolve;
  origin?: string;
}

function endpoint({ provider, customAddress, origin }: CloudOptions): URL {
  const { address } = providers[provider];
  if (address !== null) {
    const url = new URL(address);
    return origin ? new URL(url.pathname, origin) : url;
  }
  const url = parseAddress(customAddress ?? "");
  url.pathname = `${url.pathname.replace(/\/$/, "")}/audio/transcriptions`;
  return url;
}

function wave(pcm: Int16Array): Blob {
  const file = Buffer.alloc(44 + pcm.byteLength);
  file.write("RIFF");
  file.writeUInt32LE(36 + pcm.byteLength, 4);
  file.write("WAVEfmt ", 8);
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20);
  file.writeUInt16LE(1, 22);
  file.writeUInt32LE(dictationSampleRate, 24);
  file.writeUInt32LE(2 * dictationSampleRate, 28);
  file.writeUInt16LE(2, 32);
  file.writeUInt16LE(16, 34);
  file.write("data", 36);
  file.writeUInt32LE(pcm.byteLength, 40);
  for (const [index, sample] of pcm.entries()) file.writeInt16LE(sample, 44 + 2 * index);
  return new Blob([file], { type: "audio/wav" });
}

function prompt(wordList: readonly string[]): string {
  let text = "";
  for (const word of wordList) {
    const next = text ? `${text}, ${word}` : `Terms: ${word}`;
    if (Array.from(next).length > 600) break;
    text = next;
  }
  return text;
}

function multipart(
  { provider, model }: CloudOptions,
  pcm: Int16Array,
  wordList: readonly string[],
) {
  const form = new FormData();
  if (provider === "xai") {
    form.append("model", model);
    for (const word of wordList.slice(0, 100)) form.append("keyterm", cutText(word, 50));
    form.append("file", wave(pcm), "piece.wav");
  } else {
    form.append("file", wave(pcm), "piece.wav");
    form.append("model", model);
    form.append("response_format", "json");
    form.append("prompt", prompt(wordList));
  }
  return new Response(form);
}

function parseBody(
  body: Buffer | undefined,
): { text?: unknown; language?: unknown; error?: { message?: unknown } } | null {
  if (!body) return null;
  try {
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
    if (!value || typeof value !== "object") return null;
    const error = "error" in value && value.error;
    return {
      language: "language" in value ? value.language : undefined,
      text: "text" in value ? value.text : undefined,
      error:
        error && typeof error === "object" && "message" in error
          ? { message: error.message }
          : undefined,
    };
  } catch {
    return null;
  }
}

const errorMessage = (body: Buffer | undefined) => parseBody(body)?.error?.message;

async function readReply(
  response: IncomingMessage,
  name: string,
  key: string,
): Promise<Transcript> {
  const status = response.statusCode ?? 0;
  if (status === 200) {
    const { text, language } = parseBody(await readBody(response, 1024 * 1024)) ?? {};
    if (typeof text !== "string") throw unreadable(name);
    const clean = cutText(text.replace(/\p{Cc}/gu, " ").replaceAll(key, " "), 20_000);
    return typeof language === "string" && /^[a-zA-Z-]{2,25}$/.test(language)
      ? { text: clean, language }
      : clean;
  }
  if (status === 413) throw new ProviderError(`${name} refused the audio as too large.`);
  throw await refusal(response, { name, key, page: "Dictation", detail: errorMessage });
}

export function createCloudTranscriber(options: CloudOptions): CloudTranscriber {
  const { clock, provider } = options;
  const { name } = providers[provider];
  return {
    async transcribe(pcm, wordList, signal) {
      const url = endpoint(options);
      const form = multipart(options, pcm, wordList);
      const body = Buffer.from(await form.arrayBuffer());
      signal.throwIfAborted();
      const key = options.key();
      return askProvider({
        name,
        url,
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": form.headers.get("content-type")!,
          "Content-Length": body.length,
        },
        body,
        ...(provider === "custom" && { lookup: checkedLookup(options.resolve) }),
        clock,
        signal,
        read: (response) => readReply(response, name, key),
      });
    },
  };
}

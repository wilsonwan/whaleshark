import { dictationSampleRate, type CloudProvider } from "@whaleshark/protocol";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isSystemError } from "../exit.ts";
import { MethodError } from "../method-error.ts";
import type { SessionClock } from "../timeline.ts";
import { checkedLookup, parseAddress, type Resolve } from "./cloud-address.ts";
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
  transcribe(pcm: Int16Array, wordList: readonly string[], signal: AbortSignal): Promise<string>;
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

function readBody(response: IncomingMessage, limit: number): Promise<Buffer | undefined> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let length = 0;
    response.on("readable", () => {
      const available = response.readableLength;
      if (length + available > limit) {
        resolve(undefined);
        response.destroy();
        return;
      }
      const chunk: unknown = response.read();
      if (Buffer.isBuffer(chunk)) {
        chunks.push(chunk);
        length += chunk.length;
      }
    });
    response.on("error", reject);
    response.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

function parseBody(
  body: Buffer | undefined,
): { text?: unknown; error?: { message?: unknown } } | null {
  if (!body) return null;
  try {
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
    if (!value || typeof value !== "object") return null;
    const error = "error" in value && value.error;
    return {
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

class ProviderError extends Error {}

export class ProviderReplyError extends ProviderError {
  constructor(name: string, status: number, detail: string) {
    const reason = status < 500 ? "refused the request" : "failed";
    super(`${name} ${reason}: ${detail || `HTTP ${status}`}`);
    this.logMessage = `${name} ${reason}: HTTP ${status}`;
  }

  readonly logMessage: string;
}

function unreadable(name: string): ProviderError {
  return new ProviderError(`${name} gave an answer the server cannot read.`);
}

async function readReply(response: IncomingMessage, name: string, key: string): Promise<string> {
  const status = response.statusCode ?? 0;
  if (status === 200) {
    const text = parseBody(await readBody(response, 1024 * 1024))?.text;
    if (typeof text !== "string") throw unreadable(name);
    return cutText(text.replace(/\p{Cc}/gu, " ").replaceAll(key, " "), 20_000);
  }
  if (status >= 300 && status < 400) {
    throw new ProviderError(`${name} answered with a redirect, which is not followed.`);
  }
  if (status === 401 || status === 403) {
    throw new ProviderError(`${name} refused the key. Set a new key in Dictation settings.`);
  }
  if (status === 413) throw new ProviderError(`${name} refused the audio as too large.`);
  if (status === 429)
    throw new ProviderError(`${name} is limiting requests. Try again in a while.`);
  if (status >= 400 && status < 600) {
    const raw = parseBody(await readBody(response, 64 * 1024))?.error?.message;
    const detail =
      typeof raw === "string"
        ? cutText(
            raw
              .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "")
              .replaceAll(key, " ")
              .trim(),
            300,
          )
        : "";
    throw new ProviderReplyError(name, status, detail);
  }
  throw unreadable(name);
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
      const deadline = new AbortController();
      const timer = clock.setTimeout(() => deadline.abort(), 30_000);
      let response: IncomingMessage | undefined;
      try {
        response = await new Promise<IncomingMessage>((resolve, reject) => {
          const send = url.protocol === "http:" ? httpRequest : httpsRequest;
          const request = send(
            url,
            {
              method: "POST",
              agent: false,
              signal: AbortSignal.any([signal, deadline.signal]),
              lookup: provider === "custom" ? checkedLookup(options.resolve) : undefined,
              maxHeaderSize: 8 * 1024,
              headers: {
                Authorization: `Bearer ${key}`,
                "Content-Type": form.headers.get("content-type")!,
                "Content-Length": body.length,
              },
            },
            resolve,
          );
          request.on("error", reject);
          request.on("upgrade", (_, socket) => {
            socket.destroy();
            reject(unreadable(name));
          });
          request.end(body);
        });
        return await readReply(response, name, key);
      } catch (error) {
        if (deadline.signal.aborted)
          throw new ProviderError(`${name} did not answer within 30 seconds.`);
        if (error instanceof MethodError || error instanceof ProviderError) throw error;
        if (isSystemError(error) && error.code.startsWith("HPE_")) throw unreadable(name);
        throw new ProviderError(
          `Could not reach ${name}. Check the network of this connection's computer.`,
        );
      } finally {
        clock.clearTimeout(timer);
        response?.destroy();
      }
    },
  };
}

import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import type { LookupFunction } from "node:net";
import { isSystemError } from "../exit.ts";
import { MethodError } from "../method-error.ts";
import type { SessionClock } from "../timeline.ts";
import { cutText } from "./piece-text.ts";

/** Gives the whole body, or undefined when it is larger than `limit` bytes. */
export function readBody(response: IncomingMessage, limit: number): Promise<Buffer | undefined> {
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

/** Its message is for the person, and holds no key. */
export class ProviderError extends Error {}

export class ProviderReplyError extends ProviderError {
  constructor(name: string, status: number, detail: string) {
    const reason = status < 500 ? "refused the request" : "failed";
    super(`${name} ${reason}: ${detail || `HTTP ${status}`}`);
    this.logMessage = `${name} ${reason}: HTTP ${status}`;
  }

  readonly logMessage: string;
}

export function unreadable(name: string): ProviderError {
  return new ProviderError(`${name} gave an answer the server cannot read.`);
}

interface ProviderFailure {
  name: string;
  key: string;
  /** The settings page where the key is. */
  page: string;
  /** Finds the provider's own words in the body of a failure. */
  detail: (body: Buffer | undefined) => unknown;
  /** Adds the provider's words to a refused key, for one that refuses other things that way too. */
  quotesKeyRefusal?: boolean;
}

/** What to tell the person about an answer that is not the one asked for. */
export async function refusal(
  response: IncomingMessage,
  { name, key, page, detail, quotesKeyRefusal }: ProviderFailure,
): Promise<ProviderError> {
  const status = response.statusCode ?? 0;
  if (status >= 300 && status < 400)
    return new ProviderError(`${name} answered with a redirect, which is not followed.`);
  if (status === 429)
    return new ProviderError(`${name} is limiting requests. Try again in a while.`);
  const keyRefused = status === 401 || status === 403;
  const refusedKey = `${name} refused the key. Set a new key in ${page} settings.`;
  if (keyRefused && !quotesKeyRefusal) return new ProviderError(refusedKey);
  if (status < 400 || status >= 600) return unreadable(name);
  const raw = detail(await readBody(response, 64 * 1024));
  const words =
    typeof raw === "string"
      ? cutText(
          raw
            .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "")
            .replaceAll(key, " ")
            .trim(),
          300,
        )
      : "";
  if (keyRefused) return new ProviderError(words ? `${refusedKey} It says: ${words}` : refusedKey);
  return new ProviderReplyError(name, status, words);
}

interface ProviderRequest<Reply> {
  name: string;
  url: URL;
  method: "GET" | "POST";
  headers: Record<string, string | number>;
  body?: Buffer;
  /** Checks where the host leads, for an address the person typed. */
  lookup?: LookupFunction;
  clock: SessionClock;
  signal: AbortSignal;
  read: (response: IncomingMessage) => Promise<Reply>;
}

/** Sends one request, without a retry or a redirect, and gives it 30 seconds in all. */
export async function askProvider<Reply>({
  name,
  url,
  method,
  headers,
  body,
  lookup,
  clock,
  signal,
  read,
}: ProviderRequest<Reply>): Promise<Reply> {
  const deadline = new AbortController();
  const timer = clock.setTimeout(() => deadline.abort(), 30_000);
  let response: IncomingMessage | undefined;
  try {
    response = await new Promise<IncomingMessage>((resolve, reject) => {
      const send = url.protocol === "http:" ? httpRequest : httpsRequest;
      const request = send(
        url,
        {
          method,
          agent: false,
          signal: AbortSignal.any([signal, deadline.signal]),
          lookup,
          maxHeaderSize: 8 * 1024,
          headers,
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
    return await read(response);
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
}

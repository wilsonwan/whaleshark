import { LineSplitter } from "./agent-process.ts";
import { cutString } from "./item-size.ts";
import type { SessionClock } from "./timeline.ts";

/** In bytes of UTF-8. */
export const maxCodexLine = 16 * 1024 * 1024;

export const maxPendingRequests = 16;

export const maxUnreadBytes = 1024 * 1024;

export const maxErrorLength = 2000;
export const unknownErrorText = "Codex reported an error";

const maxRequestIdLength = 256;
const methodNotFound = -32601;

export type Fields = Readonly<Record<string, unknown>>;

export function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The message is Codex's own. */
export class CodexAnswerError extends Error {
  readonly code?: number;

  constructor(message: string, code?: number) {
    super(message);
    this.code = code;
  }
}

export class CodexSilentError extends Error {}

export class CodexEndedError extends Error {}

export interface CodexRpcOptions {
  write: (text: string) => void;
  unreadBytes: () => number;
  onNotification: (method: string, params: unknown) => void;
  /** The reason must hold none of Codex's text. */
  drop: (reason: string) => void;
  rawLog: (text: string) => void;
  clock: SessionClock;
}

interface PendingRequest {
  onResult?: (result: unknown) => void;
  method: string;
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timer: unknown;
}

/** Codex's app server speaks JSON-RPC 2.0, one message per line, without the `jsonrpc` field. */
export class CodexRpc {
  #options: CodexRpcOptions;
  #lines: LineSplitter;
  #pending = new Map<number, PendingRequest>();
  #lastId = 0;
  #ended = false;

  constructor(options: CodexRpcOptions) {
    this.#options = options;
    this.#lines = new LineSplitter(
      maxCodexLine,
      (line) => this.#line(line),
      () => {
        options.rawLog("(a line over 16 MiB was left out)");
        options.drop("a line from Codex over 16 MiB");
      },
      (piece) => Buffer.byteLength(piece),
    );
  }

  push(text: string): void {
    this.#lines.push(text);
  }

  /**
   * Rejects with `CodexAnswerError` on an error answer, `CodexSilentError` on a timeout or too many
   * open requests, and `CodexEndedError` after `end`.
   */
  request(
    method: string,
    params: Fields,
    timeoutMs: number,
    onResult?: (result: unknown) => void,
  ): Promise<unknown> {
    if (this.#ended) return Promise.reject(new CodexEndedError("Codex has ended"));
    if (this.#pending.size >= maxPendingRequests) {
      return Promise.reject(new CodexSilentError("Codex leaves too many requests unanswered"));
    }
    const id = ++this.#lastId;
    const line = JSON.stringify({ id, method, params });
    if (Buffer.byteLength(line) >= maxCodexLine)
      return Promise.reject(new CodexAnswerError("The message is too large for Codex"));
    return new Promise((resolve, reject) => {
      const timer = this.#options.clock.setTimeout(() => {
        this.#pending.delete(id);
        reject(new CodexSilentError(`Codex did not answer ${method} in time`));
      }, timeoutMs);
      this.#pending.set(id, { method, resolve, reject, timer, onResult });
      this.#send(line);
    });
  }

  notify(method: string): void {
    if (!this.#ended) this.#send(JSON.stringify({ method }));
  }

  interrupted(): void {
    for (const [id, pending] of this.#pending) {
      if (pending.method !== "turn/steer" && pending.method !== "turn/interrupt") continue;
      this.#pending.delete(id);
      this.#options.clock.clearTimeout(pending.timer);
      pending.reject(new CodexEndedError("The turn was interrupted"));
    }
  }

  end(): void {
    if (this.#ended) return;
    this.#lines.end();
    this.#ended = true;
    for (const { reject, timer } of this.#pending.values()) {
      this.#options.clock.clearTimeout(timer);
      reject(new CodexEndedError("Codex ended before it answered"));
    }
    this.#pending.clear();
  }

  #send(line: string): void {
    this.#options.rawLog(`sent: ${line}`);
    this.#options.write(`${line}\n`);
  }

  #line(line: string): void {
    if (line.trim() === "") return;
    this.#options.rawLog(line);
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return this.#options.drop("a line from Codex that is not JSON");
    }
    if (!isFields(message)) return this.#options.drop("a message from Codex that is not an object");
    const { id, method } = message;
    if (typeof method === "string") {
      if (id === undefined) this.#options.onNotification(method, message.params);
      else this.#refuse(id);
      return;
    }
    if (method === undefined && id !== undefined && ("result" in message || "error" in message)) {
      return this.#answered(id, message);
    }
    this.#options.drop("a message from Codex that is no request, response or notification");
  }

  #answered(id: unknown, message: Fields): void {
    const pending = typeof id === "number" ? this.#pending.get(id) : undefined;
    if (pending === undefined) {
      return this.#options.drop("a response from Codex to a request never sent");
    }
    this.#pending.delete(id as number);
    this.#options.clock.clearTimeout(pending.timer);
    if ("error" in message) {
      const error = message.error;
      const code = isFields(error) && typeof error.code === "number" ? error.code : undefined;
      if (
        "result" in message ||
        !isFields(error) ||
        !Number.isSafeInteger(code) ||
        typeof error.message !== "string"
      ) {
        pending.reject(new Error(errorText(error)));
      } else pending.reject(new CodexAnswerError(errorText(error), code));
      return;
    }
    pending.onResult?.(message.result);
    pending.resolve(message.result);
  }

  #refuse(id: unknown): void {
    const usable =
      typeof id === "number" || (typeof id === "string" && id.length <= maxRequestIdLength);
    if (!usable) return this.#options.drop("a request from Codex without a usable id");
    if (this.#options.unreadBytes() > maxUnreadBytes) {
      return this.#options.drop("a request from Codex, which does not read its answers");
    }
    this.#options.drop("a request from Codex, which was refused");
    this.#send(
      JSON.stringify({
        id,
        error: { code: methodNotFound, message: "Whaleshark does not handle this request" },
      }),
    );
  }
}

function errorText(error: unknown): string {
  const message = isFields(error) ? error.message : undefined;
  return typeof message === "string" && /\S/u.test(message)
    ? structuredClone(cutString(message, maxErrorLength).replace(/\p{Cc}/gu, " "))
    : unknownErrorText;
}

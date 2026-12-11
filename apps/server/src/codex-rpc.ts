import { LineSplitter } from "./agent-process.ts";
import { cutString } from "./item-size.ts";
import type { SessionClock } from "./timeline.ts";

/** The longest line read from Codex, in UTF-16 code units: 16 MiB of ASCII. */
export const maxCodexLine = 16 * 1024 * 1024;

export const maxPendingRequests = 16;

/** Codex's requests get no answer while this much of what was written to it is still unread. */
export const maxUnreadBytes = 1024 * 1024;

export const maxErrorLength = 2000;
export const unknownErrorText = "Codex reported an error";

const maxRequestIdLength = 256;
const methodNotFound = -32601;

export type Fields = Readonly<Record<string, unknown>>;

export function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Codex answered a request with an error. The message is Codex's own, cut to 2,000 characters. */
export class CodexAnswerError extends Error {}

export class CodexSilentError extends Error {}

export class CodexEndedError extends Error {}

export interface CodexRpcOptions {
  /** Writes to Codex's input. */
  write: (text: string) => void;
  /** How many bytes written to Codex it has not read yet. */
  unreadBytes: () => number;
  onNotification: (method: string, params: unknown) => void;
  /** Reports something from Codex that is not used, with a reason that holds none of its text. */
  drop: (reason: string) => void;
  rawLog: (text: string) => void;
  clock: SessionClock;
}

interface PendingRequest {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timer: unknown;
}

/**
 * The client's side of Codex's app server protocol: JSON-RPC 2.0, one message per line, without
 * the `jsonrpc` field, which Codex neither sends nor needs. Every request Codex makes is refused.
 */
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
    );
  }

  /** Takes what Codex wrote to its output, in pieces of any size. */
  push(text: string): void {
    this.#lines.push(text);
  }

  /**
   * Sends a request and gives its result. It rejects with a `CodexAnswerError` when Codex answers
   * with an error, a `CodexSilentError` when it does not answer in time, and a `CodexEndedError`
   * once `end` was called.
   */
  request(method: string, params: Fields, timeoutMs: number): Promise<unknown> {
    if (this.#ended) return Promise.reject(new CodexEndedError("Codex has ended"));
    if (this.#pending.size >= maxPendingRequests) {
      return Promise.reject(new CodexSilentError("Codex leaves too many requests unanswered"));
    }
    const id = ++this.#lastId;
    return new Promise((resolve, reject) => {
      const timer = this.#options.clock.setTimeout(() => {
        this.#pending.delete(id);
        reject(new CodexSilentError(`Codex did not answer ${method} in time`));
      }, timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      this.#send({ id, method, params });
    });
  }

  notify(method: string): void {
    if (!this.#ended) this.#send({ method });
  }

  /** Codex's output has ended: what is left of it is read, and every open request is rejected. */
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

  #send(message: Fields): void {
    const line = JSON.stringify(message);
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
    if ("error" in message) pending.reject(new CodexAnswerError(errorText(message.error)));
    else pending.resolve(message.result);
  }

  #refuse(id: unknown): void {
    const usable =
      typeof id === "number" || (typeof id === "string" && id.length <= maxRequestIdLength);
    if (!usable) return this.#options.drop("a request from Codex without a usable id");
    if (this.#options.unreadBytes() > maxUnreadBytes) {
      return this.#options.drop("a request from Codex, which does not read its answers");
    }
    this.#options.drop("a request from Codex, which was refused");
    this.#send({
      id,
      error: { code: methodNotFound, message: "Whaleshark does not handle this request" },
    });
  }
}

function errorText(error: unknown): string {
  const message = isFields(error) ? error.message : undefined;
  return typeof message === "string" && /\S/u.test(message)
    ? cutString(message, maxErrorLength)
    : unknownErrorText;
}

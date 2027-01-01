import { writeSync } from "node:fs";
import { LineSplitter } from "./agent-process.ts";
import type { TextCleaner } from "./clean-text.ts";
import { isRawJSON, parseExactly } from "./hub/exact-json.ts";
import type { SessionClock } from "./timeline.ts";

/** In bytes of UTF-8. */
export const maxCodexLine = 16 * 1024 * 1024;

export const maxPendingRequests = 16;

export const maxUnreadBytes = 1024 * 1024;

export const maxErrorLength = 2000;
export const unknownErrorText = "Codex reported an error";

const maxRequestIdLength = 256;
const methodNotFound = -32601;

export const commandApproval = "item/commandExecution/requestApproval";
export const editApproval = "item/fileChange/requestApproval";
export const permissionsApproval = "item/permissions/requestApproval";
export const userInput = "item/tool/requestUserInput";
export const elicitation = "mcpServer/elicitation/request";

export const supportedRequests = new Set([
  commandApproval,
  editApproval,
  permissionsApproval,
  userInput,
  elicitation,
]);

const checkCounts = new Map<string, number>();
export function countCodexDrop(category: "method" | "item" | "unreadable", value: string) {
  if (process.env.WHALESHARK_CODEX_CHECK !== "1") return;
  const name =
    category === "unreadable" ? value : /^[a-zA-Z0-9_./-]{1,60}$/u.test(value) ? value : "(other)";
  let key = category + " " + name;
  if (checkCounts.size >= 256 && !checkCounts.has(key)) key = category + " (other)";
  if (!checkCounts.size)
    process.once("exit", () => {
      for (const [label, n] of checkCounts)
        writeSync(2, "Codex check count " + n + " " + label + "\n");
    });
  checkCounts.set(key, (checkCounts.get(key) ?? 0) + 1);
}

export type RpcId = number | string;
export type Fields = Readonly<Record<string, unknown>>;

export function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !isRawJSON(value);
}

/** Keeps tool numbers as written. An unreadable request has no fields, so it is cancelled. */
export function elicitationFields(text: string): Fields {
  try {
    const fields = parseExactly(text);
    return isFields(fields) ? fields : {};
  } catch {
    return {};
  }
}

/** The message is Codex's own. */
export class CodexAnswerError extends Error {
  readonly code?: number;

  constructor(message: string, code?: number) {
    super(message);
    this.code = code;
  }
}

export class CodexReplyTooLarge extends Error {}

export class CodexSilentError extends Error {}

export class CodexEndedError extends Error {}

export interface CodexRpcOptions {
  clean: TextCleaner;
  write: (text: string, beforeWrite?: () => void) => void;
  unreadBytes: () => number;
  onRequest?: (id: RpcId, method: string, params: unknown) => boolean;
  onInvalidRequest?: () => void;
  onOverflow?: () => void;
  onNotification: (method: string, params: unknown) => void;
  /** The reason must hold none of Codex's text. */
  drop: (reason: string) => void;
  rawLog: (text: string) => void;
  scrub?: (line: string) => string;
  mainThread?: () => string | undefined;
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
    let object: boolean | undefined;
    this.#lines = new LineSplitter(
      maxCodexLine,
      (line) => {
        object = undefined;
        this.#line(line);
      },
      () => {
        options.rawLog("(a line over 16 MiB was left out)");
        options.drop("a line from Codex over 16 MiB");
        if (object !== false) options.onOverflow?.();
        for (const [id, pending] of this.#pending) {
          if (pending.method !== "thread/turns/list") continue;
          this.#pending.delete(id);
          options.clock.clearTimeout(pending.timer);
          pending.reject(new CodexReplyTooLarge());
        }
        object = undefined;
      },
      (piece) => {
        if (object === undefined) {
          const start = piece.trimStart();
          if (start.length) object = start.startsWith("{");
        }
        return Buffer.byteLength(piece);
      },
    );
  }

  push(text: string): void {
    this.#lines.push(text);
  }

  /**
   * Rejects with `CodexAnswerError` on an error answer, `CodexSilentError` on a timeout or too many
   * open requests, and `CodexEndedError` after `end`.
   */
  /** `sent` is told the request's id as it is sent. */
  request(
    method: string,
    params: Fields,
    timeoutMs: number,
    onResult?: (result: unknown) => void,
    sent?: (id: number) => void,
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
      const logged =
        params.developerInstructions === undefined
          ? line
          : JSON.stringify({
              id,
              method,
              params: { ...params, developerInstructions: "[instructions]" },
            });
      this.#send(line, sent && (() => sent(id)), logged);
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

  reply(id: RpcId, result?: Fields): boolean {
    if (this.#ended || this.#options.unreadBytes() > maxUnreadBytes) return false;
    const message =
      result === undefined
        ? { id, error: { code: -32602, message: "Whaleshark cannot show this request" } }
        : { id, result };
    try {
      this.#options.rawLog(
        `sent: ${JSON.stringify(result === undefined ? message : { id, result: {} })}`,
      );
      this.#options.write(`${JSON.stringify(message)}\n`);
      return true;
    } catch {
      return false;
    }
  }

  #send(line: string, beforeWrite?: () => void, logLine = line): void {
    const logged = this.#options.scrub?.(logLine) ?? logLine;
    this.#options.rawLog(`sent: ${logged.replaceAll("Bearer [secret]", "Bearer [token]")}`);
    this.#options.write(`${line}\n`, beforeWrite);
  }

  #line(line: string): void {
    if (line.trim() === "") return;
    let message: unknown;
    try {
      const scrub = this.#options.scrub;
      if (scrub) {
        if (line.includes("\\u")) {
          line = JSON.stringify(parseExactly(line), (_, value: unknown) =>
            typeof value === "string" ? scrub(value) : value,
          );
        }
        line = scrub(line);
      }
      message = JSON.parse(line);
    } catch {
      this.#options.rawLog(this.#options.scrub ? "(unreadable Codex output)" : line);
      return this.#options.drop("a line from Codex that is not JSON");
    }
    if (!isFields(message)) {
      this.#options.rawLog(line);
      return this.#options.drop("a message from Codex that is not an object");
    }
    const { id, method } = message;
    const incoming = typeof method === "string" && supportedRequests.has(method);
    const valid =
      (typeof id === "number" && Number.isSafeInteger(id)) ||
      (typeof id === "string" && id.length <= maxRequestIdLength);
    const reply = typeof id === "number" ? this.#pending.get(id)?.method : undefined;
    const params = isFields(message.params) ? message.params : {};
    if (isFields(params.item) && params.item.type === "subAgentActivity") {
      const { type, kind } = params.item;
      this.#options.rawLog(
        JSON.stringify({
          method,
          params: {
            item: { type, kind: kind === "started" || kind === "completed" ? kind : undefined },
          },
        }),
      );
    } else if (
      this.#options.mainThread &&
      typeof method === "string" &&
      !incoming &&
      (method === "thread/started" ||
        (typeof params.threadId === "string" && params.threadId !== this.#options.mainThread()) ||
        (isFields(params.item) && params.item.type === "collabAgentToolCall"))
    )
      this.#options.rawLog(JSON.stringify({ method }));
    else if (
      ((method === undefined && id !== undefined) || "result" in message || "error" in message) &&
      (!reply ||
        reply === "config/read" ||
        reply === "account/rateLimits/read" ||
        reply === "mcpServerStatus/list" ||
        ((reply === "thread/start" || reply === "thread/resume") &&
          "error" in message &&
          this.#options.scrub))
    ) {
      this.#options.rawLog(JSON.stringify({ id: valid ? id : null }));
    } else if (this.#options.scrub && (method === "item/started" || method === "item/completed")) {
      const item = isFields(params.item) ? params.item : {};
      const name = (value: unknown) => (typeof value === "string" ? value : undefined);
      this.#options.rawLog(
        JSON.stringify({
          method,
          params: {
            threadId: name(params.threadId),
            turnId: name(params.turnId),
            item: { type: name(item.type), id: name(item.id), clientId: name(item.clientId) },
          },
        }),
      );
    } else if (
      method === "account/updated" ||
      method === "account/rateLimits/updated" ||
      method === "mcpServer/startupStatus/updated" ||
      (this.#options.scrub && typeof method === "string" && /delta$/iu.test(method))
    ) {
      this.#options.rawLog(JSON.stringify({ method }));
    } else if (incoming) this.#options.rawLog(JSON.stringify({ id: valid ? id : null, method }));
    else if (method === "turn/completed" || line.includes('"items"')) {
      try {
        this.#options.rawLog(
          JSON.stringify(message, (key, value: unknown) =>
            key === "items" && Array.isArray(value) ? [] : value,
          ),
        );
      } catch {
        this.#options.rawLog("(unreadable Codex output)");
      }
    } else this.#options.rawLog(line);
    if (typeof method === "string") {
      if (id === undefined) this.#options.onNotification(method, message.params);
      else if (valid) {
        const request = method === elicitation ? elicitationFields(line).params : message.params;
        if (!this.#options.onRequest?.(structuredClone(id), method, request)) this.#refuse(id);
      } else if (incoming) {
        this.#options.drop("a request from Codex without a usable id");
        this.#options.onInvalidRequest?.();
      } else this.#refuse(id);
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
        pending.reject(new Error(errorText(error, this.#options.clean)));
      } else pending.reject(new CodexAnswerError(errorText(error, this.#options.clean), code));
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

function errorText(error: unknown, clean: TextCleaner): string {
  const message = isFields(error) ? error.message : undefined;
  return typeof message === "string" && /\S/u.test(message)
    ? structuredClone(clean.line(message, maxErrorLength))
    : unknownErrorText;
}

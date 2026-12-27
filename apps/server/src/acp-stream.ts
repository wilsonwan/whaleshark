import { bestEffort } from "./best-effort.ts";
import {
  client,
  ndJsonStream,
  RequestError,
  type AnyMessage,
  type ClientConnection,
  type CreateElicitationResponse,
  type RequestPermissionResponse,
  type Stream,
} from "@agentclientprotocol/sdk";
import { AcpOutput } from "./acp-output.ts";
import { markedSecret, sensitive } from "./acp-forms.ts";
import { readId } from "./acp-answers.ts";
import { LineSplitter, type AgentWriteCallback } from "./agent-process.ts";
import { StreamBatch } from "./stream-batch.ts";
import type { SessionClock } from "./timeline.ts";
import type { TextCleaner } from "./clean-text.ts";

export const maxLineBytes = 16 * 1024 * 1024;

function requestLine(id: number, method: string, params: unknown) {
  return JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
}

export function promptBytes(id: number, params: unknown) {
  return Buffer.byteLength(requestLine(id, "session/prompt", params));
}

const maxOwnRequests = 16;

const updateMethod = "session/update";

export class RequestTimedOut extends Error {
  readonly method: string;

  constructor(method: string) {
    super(`The agent did not answer ${method} in time`);
    this.method = method;
  }
}

export class PromptTooLarge extends Error {}

export class TooManyRequests extends Error {
  constructor() {
    super(`The agent holds ${maxOwnRequests} unanswered requests already`);
  }
}

export type RpcId = number | string;
type Reply<T> = T | Promise<T>;

export interface AcpLinkOptions {
  clean: TextCleaner;
  token?: string;
  omitInputFields?: readonly string[];
  onNotification?: (method: string, params: unknown, early: boolean) => boolean;
  onPromptWritten?: () => void;
  onInvalidLine?: () => void;
  write: (text: string, written: AgentWriteCallback) => void;
  pauseOutput: () => void;
  resumeOutput: () => void;
  rawLog: (text: string) => void;
  /** The reason holds none of the agent's text. */
  drop: (reason: string) => void;
  log: (line: string) => void;
  clock: SessionClock;
  onUpdate: (params: unknown) => void;
  onPermission: (params: unknown, id: RpcId) => Reply<RequestPermissionResponse>;
  onQuestion?: (params: unknown, id: RpcId) => Reply<CreateElicitationResponse>;
  /** The SDK treats a missing session on close or delete as a successful response. */
  onCleanupError?: () => void;
  onUnsupportedRequest?: () => void;
  onWithdraw?: (id: RpcId) => void;
}

type Classified =
  | { kind: "update"; params: unknown }
  | { kind: "request"; id: RpcId }
  | { kind: "cancel"; id: RpcId }
  | { kind: "response"; id: string | number }
  | { kind: "notification" };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function privatePermission(params: unknown) {
  if (!isRecord(params) || markedSecret(params) || !isRecord(params.toolCall)) return true;
  if (markedSecret(params.toolCall)) return true;
  try {
    return sensitive(JSON.stringify(params));
  } catch {
    return true;
  }
}

const isId = (value: unknown): value is string | number =>
  readId(value) !== undefined || Number.isSafeInteger(value);

function classify(value: unknown): Classified | undefined {
  if (!isRecord(value) || value.jsonrpc !== "2.0") return undefined;
  const hasId = Object.hasOwn(value, "id");
  if (Object.hasOwn(value, "method")) {
    if (typeof value.method !== "string") return undefined;
    if (!hasId) {
      if (
        value.method === "$/cancel_request" &&
        isRecord(value.params) &&
        isId(value.params.requestId)
      )
        return { kind: "cancel", id: value.params.requestId };
      return value.method === updateMethod
        ? { kind: "update", params: value.params }
        : { kind: "notification" };
    }
    return isId(value.id) ? { kind: "request", id: value.id } : undefined;
  }
  if (!hasId || !isId(value.id)) return undefined;
  const hasResult = Object.hasOwn(value, "result");
  const hasError = Object.hasOwn(value, "error");
  if (hasResult === hasError) return undefined;
  if (hasError) {
    const { error } = value;
    if (!isRecord(error) || !Number.isInteger(error.code) || typeof error.message !== "string") {
      return undefined;
    }
  }
  return { kind: "response", id: value.id };
}

/** Drops the lines that the library would fail on or print to the console. */
export class AcpLink {
  #options: AcpLinkOptions;
  #output?: AcpOutput;
  #lines: LineSplitter;
  #batch: StreamBatch;
  #input: ReadableStreamDefaultController<Uint8Array> | undefined;
  #connection: ClientConnection;
  #sent = new Map<RpcId, string>();
  #received = new Map<RpcId, { params?: unknown; queued?: () => void }>();
  #writing = new Set<RpcId>();
  #queued = 0;
  #nextId = 0;
  readonly #onResult = new Map<RpcId, (result: unknown) => void>();

  get nextId() {
    return this.#nextId;
  }

  get full() {
    return this.#queued + this.#sent.size >= maxOwnRequests;
  }
  #replaying?: (params: unknown) => void;
  #replayed = 0;
  #closed = false;
  #ended = false;
  #waiting: (string | { early: string })[] = [];
  #openingWritten = false;
  #holding = false;
  #delivered = false;
  #paused = false;
  #endFinished = false;
  #onFinished: () => void = () => {};
  #settled: (() => void)[] = [];
  #encoder = new TextEncoder();
  #decoder = new TextDecoder();

  constructor(options: AcpLinkOptions) {
    this.#options = options;
    if (options.token?.length === 43) this.#output = new AcpOutput(options.token);
    this.#batch = new StreamBatch((text) => options.rawLog(text));
    this.#lines = new LineSplitter(
      maxLineBytes,
      (line) => this.#line(line),
      () => this.#tooLong(),
    );
    const input = new ReadableStream<Uint8Array>({
      start: (controller) => {
        this.#input = controller;
      },
    });
    const output = new WritableStream<Uint8Array>({
      write: (chunk) => {
        const text = this.#decoder.decode(chunk);
        const sent: unknown = JSON.parse(text);
        const replyId =
          isRecord(sent) && isId(sent.id) && !("method" in sent) ? sent.id : undefined;
        if (replyId === undefined) {
          const opening =
            isRecord(sent) &&
            (sent.method === "session/new" ||
              sent.method === "session/load" ||
              sent.method === "session/resume");
          options.write(text, (result) => {
            if (result !== "written") return;
            if (opening) this.#openingWritten = true;
            if (isRecord(sent) && sent.method === "session/prompt") options.onPromptWritten?.();
          });
        } else {
          this.#writing.add(replyId);
          options.write(text, () => this.#writing.delete(replyId));
          this.#received.get(replyId)?.queued?.();
          this.#received.delete(replyId);
        }
        if (isRecord(sent) && isRecord(sent.params) && Array.isArray(sent.params.mcpServers)) {
          for (const server of sent.params.mcpServers) {
            if (isRecord(server) && Array.isArray(server.headers))
              for (const header of server.headers)
                if (isRecord(header)) Object.assign(header, { value: "[token]" });
          }
          this.writeRaw("to the agent: " + JSON.stringify(sent));
        } else if (isRecord(sent) && isRecord(sent.result) && sent.result.action === "accept") {
          this.writeRaw(
            `to the agent: ${JSON.stringify({ id: sent.id, result: { action: "accept" } })}`,
          );
        } else if (
          isRecord(sent) &&
          sent.method === "session/prompt" &&
          isRecord(sent.params) &&
          Array.isArray(sent.params.prompt) &&
          sent.params.prompt.some((block: unknown) => isRecord(block) && block.type !== "text")
        ) {
          const params = {
            sessionId: sent.params.sessionId,
            prompt: sent.params.prompt.map((block: unknown) =>
              isRecord(block) ? { type: block.type } : null,
            ),
          };
          this.writeRaw(`to the agent: ${JSON.stringify({ ...sent, params })}`);
        } else this.writeRaw(`to the agent: ${text.trimEnd()}`);
      },
    });
    const app = client()
      .onRequest(
        "session/request_permission",
        (params: unknown) => params,
        ({ requestId }) =>
          isId(requestId)
            ? options.onPermission(this.#take(requestId), requestId)
            : { outcome: { outcome: "cancelled" } },
      )
      .onRequest(
        "elicitation/create",
        (params: unknown) => params,
        ({ requestId }) =>
          isId(requestId) && options.onQuestion
            ? options.onQuestion(this.#take(requestId), requestId)
            : { action: "cancel" },
      )
      .onRequest("*", ({ method }) => {
        options.onUnsupportedRequest?.();
        options.log(`Refused a request of the agent: ${options.clean.quote(method, 64)}`);
        throw RequestError.methodNotFound(method);
      });
    this.#connection = app.connect(
      this.#recording(ndJsonStream(output, input, { maxMessageBytes: maxLineBytes })),
    );
  }

  #take(id: RpcId) {
    const request = this.#received.get(id);
    const params = request?.params;
    if (request) delete request.params;
    return params;
  }

  async repliesQueued() {
    await Promise.all(
      [...this.#received.values()].map(
        (request) => new Promise<void>((resolve) => (request.queued = resolve)),
      ),
    );
  }

  get unanswered(): number {
    return this.#sent.size;
  }

  outstanding(id: unknown): string | undefined {
    return isId(id) ? this.#sent.get(id) : undefined;
  }

  push(text: string): void {
    if (this.#closed || this.#ended) return;
    this.#lines.push(text);
    this.#pace();
  }

  /**
   * What was pushed before is still read. `onFinished` is called once all of it has been
   * handled: before `end` returns when nothing waits, and never when the link is closed first.
   */
  end(onFinished: () => void = () => {}): void {
    if (this.#closed || this.#ended) return;
    this.#ended = true;
    this.#releaseRequests();
    this.#onFinished = onFinished;
    this.#lines.end();
    this.#drain();
  }

  /** Resolves once everything pushed before has been handled, or the link is closed. */
  async settled(): Promise<void> {
    while (this.#holding && !this.#closed) {
      await new Promise<void>((resolve) => this.#settled.push(resolve));
    }
  }

  /** Rejects the pending requests. Nothing more is read. */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#releaseRequests();
    this.#waiting = [];
    this.#release();
    this.#batch.flush();
    this.#connection.close();
    try {
      this.#input?.close();
    } catch {
      return;
    }
  }

  stderr(text: string) {
    this.writeRaw(this.#output?.stderr(text) ?? text);
  }

  finishText() {
    this.#output?.finish(this.#options.onUpdate);
  }

  writeRaw(text: string): void {
    this.#batch.flush();
    this.#options.rawLog(text);
  }

  /** Until `finishReplay`, `session/update` notifications are counted, not mapped or raw-logged. */
  startReplay(onConfig: (params: unknown) => void = () => {}): void {
    this.#replaying = onConfig;
    this.#replayed = 0;
  }

  finishReplay(): number {
    this.#replaying = undefined;
    this.#output?.finish(() => {});
    this.writeRaw(`(${this.#replayed} updates of a replayed conversation were left out)`);
    return this.#replayed;
  }

  /**
   * Rejects with the library's `RequestError` for an error answer, with `RequestTimedOut` after
   * `limitMs` (no limit when undefined), with `TooManyRequests` when the agent holds
   * `maxOwnRequests` unanswered requests, and with an `Error` when the connection closes.
   */
  async request(
    method: string,
    params: unknown,
    limitMs?: number,
    onResult?: (result: unknown) => void,
  ): Promise<unknown> {
    if (this.full) {
      throw new TooManyRequests();
    }
    // Stable ACP v1 assigns sequential numeric ids from zero, including cancelled requests.
    const line = requestLine(this.#nextId, method, params);
    if (Buffer.byteLength(line) > maxLineBytes) throw new PromptTooLarge();
    if (method === "session/prompt" && this.#options.token && line.includes(this.#options.token))
      throw new RequestError(-32602, "The message contains private session data.");
    if (method === "session/prompt" && isRecord(params) && typeof params.sessionId === "string")
      this.#output?.begin(params.sessionId, this.#options.onUpdate);
    const id = this.#nextId++;
    if (onResult) this.#onResult.set(id, onResult);
    this.#queued++;
    const controller = new AbortController();
    let timer: unknown;
    try {
      const answer = this.#connection.agent.request<unknown, unknown>(method, params, {
        cancellationSignal: controller.signal,
        stopWaitingOnCancel: true,
      });
      if (limitMs === undefined) return await answer;
      const timedOut = new Promise<never>((_, reject) => {
        timer = this.#options.clock.setTimeout(() => {
          reject(new RequestTimedOut(method));
          controller.abort();
        }, limitMs);
      });
      return await Promise.race([answer, timedOut]);
    } finally {
      this.#onResult.delete(id);
      if (timer !== undefined) this.#options.clock.clearTimeout(timer);
    }
  }

  notify(method: string, params: unknown): Promise<void> {
    return this.#connection.agent.notify(method, params).catch(() => {});
  }

  #recording(stream: Stream): Stream {
    const reader = stream.readable.getReader();
    const readable = new ReadableStream<AnyMessage>(
      {
        pull: async (controller) => {
          if (this.#delivered) {
            this.#delivered = false;
            this.#holding = false;
            this.#drain();
          }
          const { value, done } = await reader.read();
          if (done) {
            controller.close();
            return;
          }
          this.#delivered = true;
          controller.enqueue(value);
        },
        cancel: (reason) => reader.cancel(reason),
      },
      { highWaterMark: 0 },
    );
    const writable = new WritableStream<AnyMessage>({
      write: async (message) => {
        if ("method" in message && "id" in message && isId(message.id)) {
          this.#queued--;
          this.#sent.set(message.id, message.method);
        }
        const writer = stream.writable.getWriter();
        try {
          await writer.write(message);
        } finally {
          writer.releaseLock();
        }
      },
    });
    return { readable, writable };
  }

  #tooLong(): void {
    this.#options.onInvalidLine?.();
    this.writeRaw(`(a line over ${maxLineBytes / 1024 / 1024} MiB was left out)`);
    this.#options.drop(`a line from the agent over ${maxLineBytes / 1024 / 1024} MiB`);
  }

  #line(line: string): void {
    this.#waiting.push(
      this.#options.onNotification && !this.#openingWritten ? { early: line } : line,
    );
    this.#drain();
  }

  /**
   * The library reads its next message only once it has handled the one before and the code that
   * awaited an answer has run. The lines behind a message wait for that read: an update after an
   * answer would otherwise be mapped before it, and the library queues without a bound.
   */
  #drain(): void {
    while (!this.#holding && !this.#closed) {
      const next = this.#waiting.shift();
      if (next === undefined) break;
      if (this.#passToLibrary(next)) this.#holding = true;
    }
    if (!this.#holding) this.#release();
    if (this.#ended && !this.#holding && this.#waiting.length === 0) this.#finishEnd();
    this.#pace();
  }

  #releaseRequests() {
    for (const request of this.#received.values()) request.queued?.();
    this.#received.clear();
    this.#writing.clear();
  }

  #release(): void {
    for (const resolve of this.#settled.splice(0)) resolve();
  }

  #pace(): void {
    if (this.#holding === this.#paused || this.#closed) return;
    this.#paused = this.#holding;
    if (this.#paused) this.#options.pauseOutput();
    else this.#options.resumeOutput();
  }

  #finishEnd(): void {
    if (this.#endFinished || this.#closed) return;
    this.#endFinished = true;
    this.#batch.flush();
    bestEffort(() => {
      this.#input?.close();
    });
    this.#onFinished();
  }

  #passToLibrary(entry: string | { early: string }): boolean {
    let line = typeof entry === "string" ? entry : entry.early;
    if (line.trim() === "") return false;
    if (Buffer.byteLength(line) > maxLineBytes) {
      this.#tooLong();
      return false;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
      const omit = this.#options.omitInputFields;
      if (omit && isRecord(parsed) && isRecord(parsed.params)) {
        const call =
          parsed.method === "session/request_permission"
            ? parsed.params.toolCall
            : parsed.params.update;
        const input = isRecord(call) ? call.rawInput : undefined;
        if (isRecord(input) && omit.some((key) => key in input)) {
          for (const key of omit) delete input[key];
          line = JSON.stringify(parsed);
        }
      }
      if (this.#output) {
        parsed = this.#output.incoming(parsed);
        if (parsed === undefined) {
          this.#options.drop("an unusable or private message from the agent");
          return false;
        }
        line = JSON.stringify(parsed);
      }
    } catch {
      this.#options.onInvalidLine?.();
      this.writeRaw(
        this.#output || this.#options.onInvalidLine ? "(an unreadable line was left out)" : line,
      );
      this.#options.drop("a line from the agent that is not JSON");
      return false;
    }
    const message = classify(parsed);
    if (
      isRecord(parsed) &&
      typeof parsed.method === "string" &&
      this.#options.onNotification?.(
        parsed.method,
        message?.kind === "notification" || message?.kind === "update" ? parsed.params : undefined,
        typeof entry !== "string",
      )
    )
      return false;
    let logged = line;
    if (
      isRecord(parsed) &&
      "error" in parsed &&
      ((isRecord(parsed.error) && "data" in parsed.error) ||
        (isId(parsed.id) && this.#sent.get(parsed.id) === "session/prompt"))
    ) {
      logged = JSON.stringify({
        id: isId(parsed.id) ? parsed.id : undefined,
        error:
          message?.kind === "response" && isRecord(parsed.error)
            ? { code: parsed.error.code, message: parsed.error.message }
            : true,
      });
    }
    let params: unknown;
    if (
      isRecord(parsed) &&
      (parsed.method === "session/request_permission" || parsed.method === "elicitation/create")
    ) {
      if (
        parsed.method === "elicitation/create" ||
        privatePermission(parsed.params) ||
        message?.kind !== "request"
      ) {
        logged = JSON.stringify({
          id: message?.kind === "request" ? message.id : undefined,
          method: parsed.method,
        });
      }
      if (message?.kind !== "request") {
        this.#options.drop("an agent request without a usable id");
        return false;
      }
      // The SDK retains the wire message until its handler answers.
      params = parsed.params;
      line = JSON.stringify({ jsonrpc: "2.0", id: parsed.id, method: parsed.method, params: {} });
    }
    if (message?.kind === "response" && isRecord(parsed) && parsed.error) {
      const method = this.#sent.get(message.id);
      if (method === "session/close" || method === "session/delete")
        this.#options.onCleanupError?.();
    }
    if (message === undefined) {
      this.writeRaw(logged);
      this.#options.drop(
        "a line from the agent that is not a request, a response or a notification",
      );
    } else if (message.kind === "update") {
      this.#update(logged, message.params);
    } else if (message.kind === "notification") {
      this.writeRaw(logged);
      this.#options.drop("a notification from the agent that Whaleshark does not use");
    } else if (message.kind === "response" && !this.#sent.delete(message.id)) {
      this.writeRaw(logged);
      this.#options.drop("a response to a request that was not sent or is answered already");
    } else {
      this.writeRaw(logged);
      if (message.kind === "response" && isRecord(parsed) && "result" in parsed && !parsed.error)
        this.#onResult.get(message.id)?.(parsed.result);
      if (message.kind === "request") {
        if (this.#received.has(message.id) || this.#writing.has(message.id)) {
          this.#options.drop("a duplicate request from the agent");
          return false;
        }
        this.#received.set(message.id, { params });
      }
      if (message.kind === "cancel") this.#options.onWithdraw?.(message.id);
      this.#input?.enqueue(this.#encoder.encode(`${line}\n`));
      return true;
    }
    return false;
  }

  #update(line: string, params: unknown): void {
    if (this.#replaying) {
      this.#replayed++;
      if (
        isRecord(params) &&
        isRecord(params.update) &&
        params.update.sessionUpdate === "config_option_update"
      )
        this.#replaying(params);
      return;
    }
    if (
      isRecord(params) &&
      isRecord(params.update) &&
      params.update.sessionUpdate === "usage_update" &&
      "cost" in params.update
    ) {
      const { cost, used, size } = params.update;
      const usd =
        isRecord(cost) && cost.currency === "USD" && typeof cost.amount === "number"
          ? cost.amount
          : undefined;
      line = JSON.stringify({
        jsonrpc: "2.0",
        method: updateMethod,
        params: {
          sessionId: typeof params.sessionId === "string" ? params.sessionId : undefined,
          update: {
            sessionUpdate: "usage_update",
            used: typeof used === "number" ? used : undefined,
            size: typeof size === "number" ? size : undefined,
            cost: usd === undefined ? undefined : { usd },
          },
        },
      });
    }
    if (!this.#output?.omitText && !this.#batch.add(line)) this.writeRaw(line);
    try {
      this.#options.onUpdate(params);
    } catch {
      this.#options.drop("an update from the agent that could not be handled");
    }
  }
}

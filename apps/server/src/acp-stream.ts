import {
  client,
  ndJsonStream,
  RequestError,
  type AnyMessage,
  type ClientConnection,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type Stream,
} from "@agentclientprotocol/sdk";
import { LineSplitter } from "./agent-process.ts";
import { StreamBatch } from "./stream-batch.ts";
import { quote } from "./log.ts";
import type { SessionClock } from "./timeline.ts";

export const maxLineBytes = 16 * 1024 * 1024;

export const maxOwnRequests = 16;

const updateMethod = "session/update";

export class RequestTimedOut extends Error {
  readonly method: string;

  constructor(method: string) {
    super(`The agent did not answer ${method} in time`);
    this.method = method;
  }
}

export class TooManyRequests extends Error {
  constructor() {
    super(`The agent holds ${maxOwnRequests} unanswered requests already`);
  }
}

export interface AcpLinkOptions {
  write: (text: string) => void;
  pauseOutput: () => void;
  resumeOutput: () => void;
  rawLog: (text: string) => void;
  /** The reason holds none of the agent's text. */
  drop: (reason: string) => void;
  log: (line: string) => void;
  clock: SessionClock;
  onUpdate: (params: unknown) => void;
  onPermission: (params: RequestPermissionRequest) => RequestPermissionResponse;
}

type Classified =
  | { kind: "update"; params: unknown }
  | { kind: "request" }
  | { kind: "response"; id: string | number }
  | { kind: "notification" };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isId = (value: unknown): value is string | number =>
  typeof value === "string" || (typeof value === "number" && Number.isFinite(value));

/** No looser than the library's own rules, so that it takes every line it is given. */
function classify(value: unknown): Classified | undefined {
  if (!isRecord(value) || value.jsonrpc !== "2.0") return undefined;
  const hasId = Object.hasOwn(value, "id");
  if (Object.hasOwn(value, "method")) {
    if (typeof value.method !== "string") return undefined;
    if (!hasId) {
      return value.method === updateMethod
        ? { kind: "update", params: value.params }
        : { kind: "notification" };
    }
    return isId(value.id) ? { kind: "request" } : undefined;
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
  #lines: LineSplitter;
  #batch: StreamBatch;
  #input: ReadableStreamDefaultController<Uint8Array> | undefined;
  #connection: ClientConnection;
  #sent = new Set<string | number>();
  #inFlight = 0;
  #replaying = false;
  #replayed = 0;
  #closed = false;
  #ended = false;
  #waiting: string[] = [];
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
        options.write(text);
        this.writeRaw(`to the agent: ${text.trimEnd()}`);
      },
    });
    const app = client()
      .onRequest("session/request_permission", ({ params }) => options.onPermission(params))
      .onRequest("*", ({ method }) => {
        options.log(`Refused a request of the agent: ${quote(method, 64)}`);
        throw RequestError.methodNotFound(method);
      });
    this.#connection = app.connect(
      this.#recording(ndJsonStream(output, input, { maxMessageBytes: maxLineBytes })),
    );
  }

  get unanswered(): number {
    return this.#sent.size;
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

  writeRaw(text: string): void {
    this.#batch.flush();
    this.#options.rawLog(text);
  }

  /** Until `finishReplay`, `session/update` notifications are counted, not mapped or raw-logged. */
  startReplay(): void {
    this.#replaying = true;
    this.#replayed = 0;
  }

  finishReplay(): number {
    this.#replaying = false;
    this.writeRaw(`(${this.#replayed} updates of a replayed conversation were left out)`);
    return this.#replayed;
  }

  /**
   * Rejects with the library's `RequestError` for an error answer, with `RequestTimedOut` after
   * `limitMs` (no limit when undefined), with `TooManyRequests` when the agent holds
   * `maxOwnRequests` unanswered requests, and with an `Error` when the connection closes.
   */
  async request(method: string, params: unknown, limitMs?: number): Promise<unknown> {
    if (this.#inFlight >= maxOwnRequests || this.#sent.size >= maxOwnRequests) {
      throw new TooManyRequests();
    }
    this.#inFlight++;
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
      if (timer !== undefined) this.#options.clock.clearTimeout(timer);
      this.#inFlight--;
    }
  }

  notify(method: string, params: unknown): void {
    this.#connection.agent.notify(method, params).catch(() => {});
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
        if ("method" in message && "id" in message && isId(message.id)) this.#sent.add(message.id);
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
    this.writeRaw(`(a line over ${maxLineBytes / 1024 / 1024} MiB was left out)`);
    this.#options.drop(`a line from the agent over ${maxLineBytes / 1024 / 1024} MiB`);
  }

  #line(line: string): void {
    this.#waiting.push(line);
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
    try {
      this.#input?.close();
    } catch {}
    this.#onFinished();
  }

  #passToLibrary(line: string): boolean {
    if (line.trim() === "") return false;
    if (Buffer.byteLength(line) > maxLineBytes) {
      this.#tooLong();
      return false;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      this.writeRaw(line);
      this.#options.drop("a line from the agent that is not JSON");
      return false;
    }
    const message = classify(parsed);
    if (message === undefined) {
      this.writeRaw(line);
      this.#options.drop(
        "a line from the agent that is not a request, a response or a notification",
      );
    } else if (message.kind === "update") {
      this.#update(line, message.params);
    } else if (message.kind === "notification") {
      this.writeRaw(line);
      this.#options.drop("a notification from the agent that Whaleshark does not use");
    } else if (message.kind === "response" && !this.#sent.delete(message.id)) {
      this.writeRaw(line);
      this.#options.drop("a response to a request that was not sent or is answered already");
    } else {
      this.writeRaw(line);
      this.#input?.enqueue(this.#encoder.encode(`${line}\n`));
      return true;
    }
    return false;
  }

  #update(line: string, params: unknown): void {
    if (this.#replaying) {
      this.#replayed++;
      return;
    }
    if (!this.#batch.add(line)) this.writeRaw(line);
    try {
      this.#options.onUpdate(params);
    } catch {
      this.#options.drop("an update from the agent that could not be handled");
    }
  }
}

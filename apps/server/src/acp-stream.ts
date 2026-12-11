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
import { StreamBatch } from "./claude-code.ts";
import { quote } from "./log.ts";
import type { SessionClock } from "./timeline.ts";

/** The longest line the adapter reads: twice the largest item the server stores. */
export const maxLineBytes = 16 * 1024 * 1024;

/** The most requests of the adapter's own that the agent has not answered. */
export const maxOwnRequests = 16;

const updateMethod = "session/update";

/** A request got no answer within its limit. */
export class RequestTimedOut extends Error {
  readonly method: string;

  constructor(method: string) {
    super(`The agent did not answer ${method} in time`);
    this.method = method;
  }
}

/** A request was refused because the agent already holds the most unanswered requests. */
export class TooManyRequests extends Error {
  constructor() {
    super(`The agent holds ${maxOwnRequests} unanswered requests already`);
  }
}

export interface AcpLinkOptions {
  /** Writes text to the agent's input. */
  write: (text: string) => void;
  rawLog: (text: string) => void;
  /** Reports something unreadable that the agent wrote, with a reason that holds none of it. */
  drop: (reason: string) => void;
  log: (line: string) => void;
  clock: SessionClock;
  /** Gets the params of each `session/update` notification, as the agent wrote them. */
  onUpdate: (params: unknown) => void;
  /** Answers a permission request at once. */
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

function classify(value: unknown): Classified | undefined {
  if (!isRecord(value) || value.jsonrpc !== "2.0") return undefined;
  const hasId = Object.hasOwn(value, "id");
  if (typeof value.method === "string") {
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
    if (!isRecord(error) || typeof error.code !== "number" || typeof error.message !== "string") {
      return undefined;
    }
  }
  return { kind: "response", id: value.id };
}

/**
 * The adapter's side of one connection to an agent, with no process in it. It reads the agent's
 * output as text, drops what the library would fail on or log, and passes the rest to the
 * library's client: requests from the agent, and the responses to requests the library sent and
 * has not seen answered. `session/update` notifications never reach the library: they go to
 * `onUpdate`, apart from those that arrive while a replay is counted.
 */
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
  #answerPulled = false;
  #gone = false;
  #endFinished = false;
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

  /** The requests of the adapter's own that the agent has not answered. */
  get unanswered(): number {
    return this.#sent.size;
  }

  /** Reads text the agent wrote to its output. */
  push(text: string): void {
    if (!this.#closed && !this.#ended) this.#lines.push(text);
  }

  /** The agent's output ended. What it wrote before is still read. */
  end(): void {
    if (this.#closed || this.#ended) return;
    this.#ended = true;
    this.#lines.end();
    this.#drain();
  }

  /** Closes the connection: its pending requests are rejected, and nothing more is read. */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#waiting = [];
    this.#batch.flush();
    this.#connection.close();
    try {
      this.#input?.close();
    } catch {
      return;
    }
  }

  /** Writes to the raw log, after what the batch holds. */
  writeRaw(text: string): void {
    this.#batch.flush();
    this.#options.rawLog(text);
  }

  /** From now on `session/update` notifications are counted, not mapped and not raw-logged. */
  startReplay(): void {
    this.#replaying = true;
    this.#replayed = 0;
  }

  /** Mapping starts again. Writes the count to the raw log, and gives it. */
  finishReplay(): number {
    this.#replaying = false;
    this.writeRaw(`(${this.#replayed} updates of a replayed conversation were left out)`);
    return this.#replayed;
  }

  /**
   * Sends a request and gives its result. It rejects with the library's `RequestError` for an
   * error answer, with `RequestTimedOut` after `limitMs` (no limit when undefined), with
   * `TooManyRequests` when the agent holds the most unanswered requests, and with an `Error` when
   * the connection closes.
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
          if (this.#answerPulled) {
            this.#answerPulled = false;
            this.#holding = false;
            this.#drain();
          }
          const { value, done } = await reader.read();
          if (done) {
            controller.close();
            return;
          }
          if (!("method" in value)) this.#answerPulled = true;
          controller.enqueue(value);
        },
        cancel: (reason) => {
          this.#gone = true;
          this.#holding = false;
          this.#drain();
          return reader.cancel(reason);
        },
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
   * Handles the waiting lines in order. The answer to a request of the adapter's own reaches the
   * adapter after the library has handled it, so the lines behind it wait until the library asks
   * for the message after the answer: the library asks only once the answer has been handled and
   * the code that awaited it has run. An update that comes after the answer is not taken for one
   * before it, however many messages the library has ahead of the answer.
   */
  #drain(): void {
    while (!this.#holding && !this.#closed) {
      const next = this.#waiting.shift();
      if (next === undefined) break;
      if (this.#handle(next)) this.#holding = !this.#gone;
    }
    if (this.#ended && !this.#holding && this.#waiting.length === 0) this.#finishEnd();
  }

  #finishEnd(): void {
    if (this.#endFinished || this.#closed) return;
    this.#endFinished = true;
    this.#batch.flush();
    try {
      this.#input?.close();
    } catch {
      return;
    }
  }

  /** Handles one line, and tells whether it was an answer to a request of the adapter's own. */
  #handle(line: string): boolean {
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
      if (!this.#gone) this.#input?.enqueue(this.#encoder.encode(`${line}\n`));
      return message.kind === "response";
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

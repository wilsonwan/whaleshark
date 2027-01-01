import { uploadLimit } from "./attachment-limits.ts";
import { browserPreviewFeature } from "./browser-preview.ts";
import { browserEndFilm, browserFilmFeature } from "./browser-film.ts";
import {
  browserAnnounce,
  browserCancel,
  browserDeadlineMs,
  browserFailure,
  browserRelease,
  BrowserReadError,
  checkedBrowserOpenResult,
  checkedBrowserResult,
  clientMethods,
  maxBrowserCalls,
  maxBrowserMessageBytes,
  type BrowserActParams,
  type BrowserScreenshotParams,
  type BrowserScreenshotResult,
  type BrowserActResult,
  type BrowserFilmParams,
  type BrowserOpenParams,
  type BrowserOpenResult,
  type BrowserReadParams,
  type BrowserReadResult,
} from "./client-methods.ts";
import { unreadableEntities, type Entity } from "./directory.ts";
import { ForwardStreams, type ForwardEndpoint, type ForwardHandle } from "./forward-streams.ts";
import { encodeDataFrame, maxDataBytes, preamble } from "./frame.ts";
import {
  byeReason,
  describeIssue,
  encodeMessage,
  errorCode,
  type Bye,
  type Hello,
  type Message,
  type Request,
  type Reply,
} from "./messages.ts";
import {
  eventDataSchema,
  methods,
  type EventData,
  type EventName,
  type MethodName,
  type Params,
  type Result,
} from "./methods.ts";
import { MessageReader } from "./reader.ts";
import { missionRestartFeature } from "./missions.ts";
import { hubReachFeature } from "./hub.ts";
import { grownItemsFeature } from "./grown-items.ts";
import {
  browserOpenFeature,
  browserOpenInUse,
  browserScreenshotFeature,
  cancelUploadFeature,
  compatible,
  featuresInUse,
  portForwardFamilyFeature,
  phoneDoorFeature,
  protocolMajor,
  supportedFeatures,
} from "./version.ts";
import {
  maxVisualChecks,
  maxVisualReplyBytes,
  visualCheckDeadlineMs,
  visualCheckFailure,
  type VisualCheckParams,
  type VisualCheckResult,
} from "./visual-check.ts";

export type ConnectionEnd =
  /** The server's major version differs from this side's. */
  | { kind: "incompatible"; serverHello: Hello }
  /** The server sent `bye`, with a reason this side may not know. */
  | { kind: "bye"; bye: Bye }
  /** The server broke the rules of the stream or the envelope. This side sent `bye` and closed. */
  | { kind: "protocol_error"; problem: string }
  /** The stream ended without a `bye`, or this side closed it. */
  | { kind: "closed" };

export type CallFailure =
  /** The server replied with an error. Its code may be one this side does not know. */
  | { kind: "error"; code: string; message: string }
  /** The server's result does not match the method's result schema. */
  | { kind: "invalid_result"; problem: string }
  /** The connection ended before the reply. */
  | { kind: "ended"; end: ConnectionEnd };

export class CallError extends Error {
  readonly failure: CallFailure;

  constructor(failure: CallFailure) {
    super(describeFailure(failure));
    this.name = "CallError";
    this.failure = failure;
  }
}

/** A sentence for people about why a call failed. */
export function describeFailure(failure: CallFailure): string {
  switch (failure.kind) {
    case "error":
      return failure.message;
    case "invalid_result":
      return `The server's result is invalid: ${failure.problem}`;
    case "ended":
      return describeEnd(failure.end);
  }
}

/** A sentence for people about how a connection ended. */
export function describeEnd(end: ConnectionEnd): string {
  switch (end.kind) {
    case "incompatible":
      return `The server speaks protocol ${end.serverHello.protocol}, and this program speaks protocol ${protocolMajor}`;
    case "bye":
      return end.bye.message;
    case "protocol_error":
      return `The server broke the protocol: ${end.problem}`;
    case "closed":
      return "The connection closed";
  }
}

export type KnownEvent = {
  [N in EventName]: { name: N; data: EventData<N> };
}[EventName];

export interface ClientOptions {
  browserPreview?: boolean;
  browserOpen?: {
    open(params: BrowserOpenParams, signal: AbortSignal): Promise<BrowserOpenResult>;
    release(params: Pick<BrowserOpenParams, "session" | "generation">): void;
  };
  browserScreenshot?(
    params: BrowserScreenshotParams,
    signal: AbortSignal,
  ): Promise<BrowserScreenshotResult>;
  browserAct?(params: BrowserActParams, signal: AbortSignal): Promise<BrowserActResult>;
  browserRead?(params: BrowserReadParams, signal: AbortSignal): Promise<BrowserReadResult>;
  /** Counts only together with `browserAct`. */
  browserFilm?: {
    /** Resolves once the film began. */
    begin(params: BrowserFilmParams, signal: AbortSignal): Promise<void>;
    end(transfer: number): void;
  };
  /** Whether `onEvent` handles the `grown` items of a `timeline.changed` event. */
  grownItems?: boolean;
  /** Draws a visual out of sight. Rejects when the app cannot draw it now. */
  visualCheck?(params: VisualCheckParams, signal: AbortSignal): Promise<VisualCheckResult>;
  /** Writes bytes to the carrier, in order. */
  write(bytes: Uint8Array): void;
  /** Closes the carrier. Called once, after the last write. */
  close(cause?: unknown): void;
  /** The program and its version, for the hello. */
  app: { name: string; version: string };
  /**
   * Reports an event this side knows, with its data checked against the event table. Events of
   * other names are ignored, and so is a known event whose data fails its schema: that goes to
   * `onUnreadableEvent` and the connection stays.
   */
  onEvent?(event: KnownEvent): void;
  /**
   * Reports a known event whose data this side cannot read, such as a value from a newer server.
   * The event is dropped. A client that follows what the event changes reads it again.
   */
  onUnreadableEvent?(name: KnownEvent["name"], problem: string): void;
  /**
   * Reports how many directory entities of a known kind a `directory.changed` event or a
   * `directory.subscribe` result left out because their `data` could not be read, such as a value
   * from a newer server. Called only with a count above zero, before the event or result is
   * reported.
   */
  onUnreadableEntities?(count: number): void;
  /**
   * Called with each data frame, in order with events. Without it, data frames are skipped. An
   * invalid data frame ends the connection with a protocol error.
   */
  onData?(transfer: number, data: Uint8Array): void;
  /** Reports how the connection ended. Called once. */
  onEnd?(end: ConnectionEnd): void;
  /**
   * The bytes written to the carrier and not yet sent. Without it, `upload` fails at once. The
   * carrier's owner calls `drained` when it has sent what it held.
   */
  unsentBytes?(): number;
  /** Opt in before hello, with unsentBytes and a scheduler for the next event-loop turn.
   * Call drained on write progress, even when the carrier did not block. */
  portForwardStreams?: { schedule(work: () => void): void };
}

/** The most unsent bytes at which an upload still writes its next frame. */
export const maxUploadUnsentBytes = 4 * 1024 * 1024;

/** The largest transfer number an upload takes. The numbers above it are left to the caller. */
export const maxUploadTransfer = 2_147_483_647;

export interface CallOptions {
  /** Aborting it drops the call: it rejects at once with the signal's reason, and its reply is ignored. */
  signal?: AbortSignal;
  /** The work this call is a part of, as `formatTrace` writes it. */
  trace?: string;
}

interface PendingCall {
  method: MethodName;
  resolve(result: Record<string, unknown>): void;
  reject(error: CallError): void;
}

const announcedFeatures = supportedFeatures.filter((name) => name !== missionRestartFeature);

function clientFeatures(client: Hello, server: Hello) {
  const features = featuresInUse(client, server);
  if (server.features.includes(missionRestartFeature)) features.push(missionRestartFeature);
  return features;
}

/**
 * It holds no socket: a caller that wants a time limit sets one, and closes the connection when
 * it runs out. `open` sends the preamble and the hello at once. `ready` resolves with the
 * server's hello once it is accepted, and rejects with how the connection ended if it is not.
 * Calls can be made before that: they are sent at once, and fail when the connection ends.
 */
export class ClientConnection {
  /** This side's hello. */
  readonly hello: Hello;
  /** Resolves with the server's hello once it is accepted. Rejects with a CallError otherwise. */
  readonly ready: Promise<Hello>;
  /** Resolves with how the connection ended. */
  readonly ended: Promise<ConnectionEnd>;

  #options: ClientOptions;
  #reader: MessageReader;
  #streams?: ForwardStreams;
  #pending = new Map<number, PendingCall>();
  #nextId = 1;
  #uploads = new Set<number>();
  #drainWaiters = new Set<() => void>();
  #opened = false;
  #serverHello: Hello | undefined;
  #features: string[] = [];
  #end: ConnectionEnd | undefined;
  #resolveReady!: (hello: Hello) => void;
  #rejectReady!: (error: CallError) => void;
  #resolveEnded!: (end: ConnectionEnd) => void;

  constructor(options: ClientOptions) {
    this.#options = options;
    const forwarding = options.portForwardStreams;
    const unsentBytes = options.unsentBytes?.bind(options);
    if (forwarding && unsentBytes) {
      this.#streams = new ForwardStreams({
        schedule: (work) => forwarding.schedule(work),
        unsentBytes,
        write: (bytes) => this.#write(bytes),
        cut: (cause) => this.#finish({ kind: "closed" }, true, cause),
      });
    }
    this.#reader = new MessageReader({
      onData: options.onData?.bind(options),
      onStream: (frame) => this.#agreed() && !!this.#streams?.receive(frame),
    });
    const features = announcedFeatures.filter(
      (name) =>
        (name !== browserScreenshotFeature || !!options.browserScreenshot) &&
        ((name !== browserOpenFeature && name !== browserScreenshotFeature) ||
          !!(options.browserOpen && options.browserAct && options.browserRead && unsentBytes)),
    );
    this.hello = {
      type: "hello",
      protocol: protocolMajor,
      features: this.#streams
        ? [
            ...features,
            "portForwardStreams",
            portForwardFamilyFeature,
            phoneDoorFeature,
            hubReachFeature,
          ]
        : features,
      app: { name: options.app.name, version: options.app.version },
    };
    if (options.browserRead && unsentBytes) {
      this.hello.features.push("clientRequests");
      if (options.browserAct) this.hello.features.push("browserActions");
      if (options.browserAct && options.browserFilm) this.hello.features.push(browserFilmFeature);
      if (options.browserPreview) this.hello.features.push(browserPreviewFeature);
    }
    if (options.visualCheck && unsentBytes) this.hello.features.push("visualChecks");
    if (options.grownItems) this.hello.features.push(grownItemsFeature);
    this.ready = new Promise<Hello>((resolve, reject) => {
      this.#resolveReady = resolve;
      this.#rejectReady = reject;
    });
    this.ready.catch((error: unknown) => {
      if (!(error instanceof CallError)) throw error;
    });
    this.ended = new Promise((resolve) => (this.#resolveEnded = resolve));
  }

  /** The server's hello, once received. */
  get serverHello(): Hello | undefined {
    return this.#serverHello;
  }

  /** The feature flags in use, once the server's hello is accepted. */
  get features(): readonly string[] {
    return this.#features;
  }

  /** How the connection ended, once it has. */
  get end(): ConnectionEnd | undefined {
    return this.#end;
  }

  /** Sends the preamble and the hello. */
  open(): void {
    if (this.#opened) throw new Error("The connection is already open");
    this.#opened = true;
    this.#write(preamble);
    this.#send(this.hello);
    if (this.#serverHello) this.#features = clientFeatures(this.hello, this.#serverHello);
  }

  /** Only while `features` holds `phoneDoor`. */
  openPhones(endpoint: ForwardEndpoint): ForwardHandle {
    if (!this.#agreed() || !this.#streams || !this.#features.includes(phoneDoorFeature))
      throw new Error("The way to the SSH server for phones was not negotiated");
    return this.#streams.open({ type: "open-phones" }, endpoint);
  }

  /**
   * Opens a stream to the SSH server of a computer that joined the hub, while this is a connection
   * to the hub. Only while `features` holds `hub-reach`.
   */
  openComputer(computer: string, endpoint: ForwardEndpoint): ForwardHandle {
    if (!this.#agreed() || !this.#streams || !this.#features.includes(hubReachFeature))
      throw new Error("The way to other computers was not negotiated");
    return this.#streams.open({ type: "open-computer", computer }, endpoint);
  }

  #agreed(): boolean {
    return this.#opened && !this.#end && this.#features.includes("portForwardStreams");
  }

  openPortForward(
    session: string,
    port: number,
    endpoint: ForwardEndpoint,
    family?: 4 | 6,
  ): ForwardHandle {
    if (!this.#agreed() || !this.#streams)
      throw new Error("Port forward streams were not negotiated");
    if (family && !this.#features.includes(portForwardFamilyFeature))
      throw new Error("Port forwarding by address family was not negotiated");
    return this.#streams.open({ type: "open", session, port, ...(family && { family }) }, endpoint);
  }

  /** Calls a method and resolves with its result, or rejects with a CallError. */
  call<M extends MethodName>(
    method: M,
    params: Params<M> = {} as Params<M>,
    options: CallOptions = {},
  ): Promise<Result<M>> {
    if (!this.#opened) return Promise.reject(new Error("Open the connection before calling"));
    if (this.#end) return Promise.reject(new CallError({ kind: "ended", end: this.#end }));
    const { signal, trace } = options;
    if (signal?.aborted) return Promise.reject(signal.reason);
    const id = this.#nextId++;
    return new Promise<Result<M>>((resolve, reject) => {
      let release = () => {};
      this.#pending.set(id, {
        method,
        resolve: (result) => {
          release();
          resolve(result as Result<M>);
        },
        reject: (error) => {
          release();
          reject(error);
        },
      });
      if (signal) {
        const onAbort = () => {
          this.#pending.delete(id);
          reject(signal.reason);
        };
        signal.addEventListener("abort", onAbort, { once: true });
        release = () => signal.removeEventListener("abort", onAbort);
      }
      try {
        if (method === "browser.announce") {
          const parsed = browserAnnounce.params.safeParse(params);
          if (!parsed.success) throw new BrowserReadError();
          const bytes = encodeMessage({ type: "request", id, method, params: parsed.data });
          if (bytes.length > maxBrowserMessageBytes) throw new BrowserReadError();
          this.#write(bytes);
        } else
          this.#send({
            type: "request",
            id,
            method,
            params,
            ...(trace !== undefined && { trace }),
          });
      } catch (error) {
        this.#pending.delete(id);
        release();
        reject(error);
      }
    });
  }

  /**
   * Uploads a file: sends `attachments.upload` on a free transfer number from 1 to
   * `maxUploadTransfer`, then the bytes in data frames of at most 1 MiB, and resolves with the
   * reply. It writes a frame only while `unsentBytes()` is under `maxUploadUnsentBytes`, and
   * otherwise waits for `drained`. It stops writing once the call settled, was dropped by its
   * signal, or the connection ended. It rejects at once, sending nothing, without the
   * `unsentBytes` option.
   */
  upload(
    file:
      | { name: string; audio?: boolean; asFile?: boolean; bytes: Uint8Array }
      | {
          name: string;
          audio?: boolean;
          asFile?: boolean;
          size: number;
          read: (offset: number, length: number) => Promise<Uint8Array>;
        },
    options: CallOptions = {},
  ): Promise<Result<"attachments.upload">> {
    const unsentBytes = this.#options.unsentBytes?.bind(this.#options);
    if (!unsentBytes) {
      return Promise.reject(
        new Error("This connection cannot upload: it does not report unsent bytes"),
      );
    }
    let transfer = 0;
    do transfer = 1 + Math.floor(Math.random() * maxUploadTransfer);
    while (this.#uploads.has(transfer));
    const size = "bytes" in file ? file.bytes.length : file.size;
    const params = {
      name: file.name,
      size,
      transfer,
      ...(file.audio && this.#features.includes("audio-attachments") && { audio: true }),
      ...(file.asFile && { asFile: true }),
    };
    if (!this.#opened || this.#end || options.signal?.aborted) {
      return this.call("attachments.upload", params, options);
    }
    if (size > uploadLimit(file, this.#features)) {
      return Promise.reject(
        new CallError({
          kind: "error",
          code: "invalid_params",
          message: "This upload exceeds the connection's file size limit.",
        }),
      );
    }
    this.#uploads.add(transfer);
    let settled = false;
    let wake: (() => void) | undefined;
    const failure = new AbortController();
    const signal = options.signal
      ? AbortSignal.any([options.signal, failure.signal])
      : failure.signal;
    let offset = 0;
    const cancel = () => {
      if (offset === size || this.#end || !this.#features.includes(cancelUploadFeature)) return;
      void this.call("attachments.cancelUpload", { transfer }).catch((error: unknown) => {
        if (!(error instanceof CallError)) this.#finish({ kind: "closed" }, true, error);
      });
    };
    const reply = this.call("attachments.upload", params, { ...options, signal });
    if (signal.aborted) cancel();
    else signal.addEventListener("abort", cancel, { once: true });
    const result = reply.finally(() => {
      signal.removeEventListener("abort", cancel);
      settled = true;
      this.#uploads.delete(transfer);
      wake?.();
    });
    const write = async () => {
      while (offset < size) {
        if (settled || signal.aborted || this.#end) return;
        if (unsentBytes() >= maxUploadUnsentBytes) {
          const drained = this.#untilDrained();
          wake = drained.stop;
          await drained.done;
          wake = undefined;
          continue;
        }
        const end = Math.min(offset + maxDataBytes, size);
        let data: Uint8Array;
        if ("bytes" in file) data = file.bytes.subarray(offset, end);
        else {
          try {
            data = await file.read(offset, end - offset);
            if (data.length !== end - offset)
              throw new Error("The file changed while it was being read.");
          } catch (cause) {
            if (settled || signal.aborted || this.#end) return;
            const problem = new CallError({
              kind: "error",
              code: errorCode.invalidParams,
              message: "The file could not be read. Attach it again.",
            });
            problem.cause = cause;
            failure.abort(problem);
            return;
          }
          if (settled || signal.aborted || this.#end) return;
        }
        this.#write(encodeDataFrame(transfer, data));
        offset = end;
      }
    };
    write().catch((error: unknown) => this.#finish({ kind: "closed" }, true, error));
    return result;
  }

  /**
   * Writes one data frame of at most 1 MiB on a transfer that a method opened, after what was sent
   * before. Does nothing once the connection ended.
   */
  sendData(transfer: number, data: Uint8Array): void {
    if (this.#opened && !this.#end) this.#write(encodeDataFrame(transfer, data));
  }

  /**
   * The same once at most `unsent` bytes wait before it, so that it holds up little else. Resolves
   * without sending when the signal is aborted or the connection ended.
   */
  async sendDataAfter(
    unsent: number,
    transfer: number,
    data: Uint8Array,
    signal: AbortSignal,
  ): Promise<void> {
    while (!this.#end && !signal.aborted && (this.#options.unsentBytes?.() ?? 0) > unsent) {
      const drained = this.#untilDrained();
      signal.addEventListener("abort", drained.stop, { once: true });
      await drained.done;
      signal.removeEventListener("abort", drained.stop);
    }
    if (!signal.aborted) this.sendData(transfer, data);
  }

  #untilDrained(): { done: Promise<void>; stop: () => void } {
    let stop = () => {};
    const done = new Promise<void>((resolve) => {
      stop = () => {
        this.#drainWaiters.delete(stop);
        resolve();
      };
      this.#drainWaiters.add(stop);
    });
    return { done, stop };
  }

  /** The carrier's owner calls it when the carrier sent what it held, so waiting uploads write on. */
  drained(): void {
    for (const wake of this.#drainWaiters) wake();
    this.#streams?.drained();
  }

  receive(bytes: Uint8Array): void {
    if (this.#end) return;
    this.#reader.push(bytes);
    for (;;) {
      if (this.#end) return;
      const result = this.#reader.next();
      if (result === undefined || this.#end) return;
      if (result.kind === "no_preamble")
        return this.#finish({
          kind: "protocol_error",
          problem: "the stream does not start with the preamble",
        });
      if (result.kind === "protocol_error") return this.#protocolError(result.problem);
      this.#handle(result.message);
    }
  }

  /** Tells the connection that the carrier closed. Every call still waiting fails. */
  streamClosed(): void {
    this.#finish({ kind: "closed" }, false);
  }

  /** Closes the connection from this side. Every call still waiting fails. */
  close(): void {
    this.#finish({ kind: "closed" });
  }

  #handle(message: Message): void {
    if (message.type === "bye") {
      const end: ConnectionEnd =
        message.reason === byeReason.incompatible && this.#serverHello
          ? { kind: "incompatible", serverHello: this.#serverHello }
          : { kind: "bye", bye: message };
      return this.#finish(end);
    }
    if (!this.#serverHello) {
      if (message.type !== "hello") {
        return this.#protocolError(`a ${message.type} message came before the server's hello`);
      }
      this.#serverHello = message;
      if (!compatible(this.hello, message)) {
        this.#sendBye(
          byeReason.incompatible,
          `This client speaks protocol ${protocolMajor}, and the server speaks protocol ${message.protocol}`,
        );
        return this.#finish({ kind: "incompatible", serverHello: message });
      }
      this.#reader.helloAccepted();
      if (this.#opened) this.#features = clientFeatures(this.hello, message);
      this.#resolveReady(message);
      return;
    }
    switch (message.type) {
      case "hello":
        return this.#protocolError("the server sent a second hello");
      case "request":
        return this.#reverse(message);
      case "reply": {
        const call = this.#pending.get(message.id);
        if (!call) return;
        this.#pending.delete(message.id);
        if (
          call.method === "browser.announce" &&
          (this.#reader.lastMessageBytes > maxBrowserMessageBytes || message.error)
        ) {
          call.reject(
            new CallError({
              kind: "error",
              ...browserFailure(
                this.#reader.lastMessageBytes > maxBrowserMessageBytes
                  ? undefined
                  : message.error?.code,
              ),
            }),
          );
          return;
        }
        if (call.method === "mcp.signInStart" && this.#reader.lastMessageBytes > 32 * 1024) {
          const problem = "The MCP sign-in reply exceeds 32 KiB";
          call.reject(
            new CallError(
              message.error
                ? { kind: "error", code: errorCode.tooLarge, message: problem }
                : { kind: "invalid_result", problem },
            ),
          );
          return;
        }
        if (message.error) {
          call.reject(new CallError({ kind: "error", ...message.error }));
          return;
        }
        const parsed = methods[call.method].result.safeParse(message.result);
        if (parsed.success) {
          if (call.method === "directory.subscribe") this.#leftOut(message.result, parsed.data);
          call.resolve(parsed.data);
        } else {
          call.reject(
            new CallError({
              kind: "invalid_result",
              problem: describeIssue(parsed.error, "result"),
            }),
          );
        }
        return;
      }
      case "event": {
        if (message.name === "browser.cancel") {
          if (this.#reader.lastMessageBytes > maxBrowserMessageBytes) return;
          const parsed = browserCancel.data.safeParse(message.data);
          if (parsed.success) this.#reads.get(parsed.data.id)?.cancel();
          return;
        }
        if (message.name === "browser.endFilm") {
          const parsed = browserEndFilm.data.safeParse(message.data);
          if (parsed.success) this.#options.browserFilm?.end(parsed.data.transfer);
          return;
        }
        if (message.name === "browser.release") {
          if (
            this.#reader.lastMessageBytes > maxBrowserMessageBytes ||
            !browserOpenInUse(this.#features)
          )
            return;
          const parsed = browserRelease.data.safeParse(message.data);
          if (parsed.success) this.#options.browserOpen?.release(parsed.data);
          return;
        }
        const schema = eventDataSchema(message.name);
        if (!schema) return;
        const parsed = schema.safeParse(message.data);
        if (!parsed.success) {
          this.#options.onUnreadableEvent?.(
            message.name as KnownEvent["name"],
            `a ${message.name} event is invalid: ${describeIssue(parsed.error, "data")}`,
          );
          return;
        }
        if (message.name === "directory.changed") this.#leftOut(message.data, parsed.data);
        this.#options.onEvent?.({ name: message.name, data: parsed.data } as KnownEvent);
        return;
      }
    }
  }

  #leftOut(received: unknown, read: unknown): void {
    const count = unreadableEntities(
      (received as { entities?: unknown }).entities,
      (read as { entities: readonly Entity[] }).entities,
    );
    if (count > 0) this.#options.onUnreadableEntities?.(count);
  }

  #lastRequest = -1;
  #reads = new Map<
    number,
    { session: string; visual: boolean; cancel(reason?: BrowserReadError): void }
  >();

  #reverse(request: Request): void {
    const { id, method, params } = request;
    const visual = method === "visual.check" && this.#features.includes("visualChecks");
    if ((!visual && !this.#features.includes("clientRequests")) || id <= this.#lastRequest) return;
    this.#lastRequest = id;
    const fail = (code?: string) =>
      this.#respond({
        type: "reply",
        id,
        error: visual ? visualCheckFailure(code) : browserFailure(code),
      });
    if (this.#reader.lastMessageBytes > maxBrowserMessageBytes)
      return fail(errorCode.invalidParams);
    const actions = this.#features.includes("browserActions");
    let session: string;
    let run: (
      signal: AbortSignal,
    ) => Promise<
      | BrowserReadResult
      | BrowserOpenResult
      | BrowserActResult
      | BrowserScreenshotResult
      | VisualCheckResult
      | Record<string, never>
      | undefined
    >;
    if (visual) {
      const parsed = clientMethods[method].params.safeParse(params);
      if (!parsed.success) return fail(errorCode.invalidParams);
      session = parsed.data.session;
      run = async (signal) =>
        clientMethods[method].result.safeParse(
          await this.#options.visualCheck?.(parsed.data, signal),
        ).data;
    } else if (method === "browser.open") {
      const browser = this.#options.browserOpen;
      if (!browser || !browserOpenInUse(this.#features)) return fail("unsupported");
      const parsed = clientMethods[method].params.safeParse(params);
      if (!parsed.success) return fail(errorCode.invalidParams);
      session = parsed.data.session;
      run = async (signal) =>
        checkedBrowserOpenResult(await browser.open(parsed.data, signal), parsed.data.url);
    } else if (method === "browser.screenshot") {
      if (!browserOpenInUse(this.#features) || !this.#features.includes(browserScreenshotFeature))
        return fail("unsupported");
      const parsed = clientMethods[method].params.safeParse(params);
      if (!parsed.success) return fail(errorCode.invalidParams);
      session = parsed.data.session;
      run = async (signal) =>
        clientMethods[method].result.safeParse(
          await this.#options.browserScreenshot?.(parsed.data, signal),
        ).data;
    } else if (method === "browser.act") {
      if (!actions) return fail("unsupported");
      const parsed = clientMethods[method].params.safeParse(params);
      if (!parsed.success) return fail(errorCode.invalidParams);
      session = parsed.data.session;
      run = async (signal) =>
        clientMethods[method].result.safeParse(
          await this.#options.browserAct?.(parsed.data, signal),
        ).data;
    } else if (method === "browser.film") {
      const film = this.#options.browserFilm;
      if (!film || !this.#features.includes(browserFilmFeature)) return fail("unsupported");
      const parsed = clientMethods[method].params.safeParse(params);
      if (!parsed.success) return fail(errorCode.invalidParams);
      session = parsed.data.session;
      run = async (signal) => {
        await film.begin(parsed.data, signal);
        return {};
      };
    } else if (method === "browser.read") {
      const parsed = clientMethods[method].params.safeParse(params);
      if (!parsed.success) return fail(errorCode.invalidParams);
      const { part, from } = parsed.data;
      if (part === "outline" && !actions) return fail("unsupported");
      session = parsed.data.session;
      run = async (signal) => {
        const page = checkedBrowserResult(
          await this.#options.browserRead?.(parsed.data, signal),
          from,
        );
        if (page?.part === part && (actions || !page.document)) return page;
      };
    } else return fail(errorCode.unknownMethod);
    const running = [...this.#reads.values()].filter((call) => call.visual === visual);
    if (
      visual
        ? running.length >= maxVisualChecks
        : running.length >= maxBrowserCalls || running.some((call) => call.session === session)
    )
      return fail(errorCode.limitReached);
    const controller = new AbortController();
    const release = () => {
      clearTimeout(timer);
      return this.#reads.delete(id);
    };
    const cancel = (reason?: BrowserReadError) => {
      if (release()) controller.abort(reason);
    };
    const timer = setTimeout(
      () => {
        cancel(new BrowserReadError("timed_out"));
        fail(errorCode.timedOut);
      },
      visual ? visualCheckDeadlineMs : browserDeadlineMs,
    );
    this.#reads.set(id, { session, visual, cancel });
    void Promise.resolve()
      .then(() => {
        controller.signal.throwIfAborted();
        return run(controller.signal);
      })
      .then(
        (result) => {
          if (!release()) return;
          const reply: Reply = { type: "reply", id, result };
          const includesPicture = visual || method === "browser.screenshot";
          if (!result || (includesPicture && !this.#hasRoomFor(reply))) return fail();
          this.#respond(reply, includesPicture ? maxVisualReplyBytes : maxBrowserMessageBytes);
        },
        (error: unknown) => {
          if (release()) fail(error instanceof BrowserReadError ? error.code : undefined);
        },
      );
  }

  #hasRoomFor(reply: Reply): boolean {
    const { length } = encodeMessage(reply);
    const held = this.#options.unsentBytes?.() ?? maxUploadUnsentBytes;
    return length <= maxVisualReplyBytes && held + length <= maxUploadUnsentBytes;
  }

  #respond(reply: Reply, limit = maxBrowserMessageBytes): void {
    if (this.#end) return;
    try {
      const bytes = encodeMessage(reply);
      const held = this.#options.unsentBytes?.bind(this.#options);
      if (!held || bytes.length > limit || held() + bytes.length > maxUploadUnsentBytes)
        return this.close();
      this.#write(bytes);
      if (held() > maxUploadUnsentBytes) this.close();
    } catch (error) {
      this.#finish({ kind: "closed" }, true, error);
    }
  }

  #protocolError(problem: string): void {
    const end: ConnectionEnd = { kind: "protocol_error", problem };
    try {
      this.#sendBye(byeReason.protocolError, `The client could not read the server: ${problem}`);
    } catch (error) {
      return this.#finish(end, true, error);
    }
    this.#finish(end);
  }

  #send(message: Message): void {
    this.#write(encodeMessage(message));
  }

  #write(bytes: Uint8Array): void {
    this.#streams?.written(bytes.length);
    this.#options.write(bytes);
  }

  #sendBye(reason: string, message: string): void {
    this.#send({ type: "bye", reason, message });
  }

  #finish(end: ConnectionEnd, closeCarrier = true, cause?: unknown): void {
    if (this.#end) return;
    this.#end = end;
    for (const read of this.#reads.values()) read.cancel();
    for (const wake of this.#drainWaiters) wake();
    this.#streams?.close();
    if (closeCarrier) this.#options.close(cause);
    const error = new CallError({ kind: "ended", end });
    this.#rejectReady(error);
    const pending = [...this.#pending.values()];
    this.#pending.clear();
    for (const call of pending) call.reject(error);
    this.#resolveEnded(end);
    this.#options.onEnd?.(end);
  }
}

import { ClientRequests } from "./client-requester.ts";
export type { ClientRequester } from "./client-requester.ts";
import {
  byeReason,
  browserFailure,
  maxBrowserMessageBytes,
  compatible,
  describeIssue,
  encodeDataFrame,
  encodeMessage,
  errorCode,
  featuresInUse,
  ForwardStreams,
  isMethodName,
  maxFrameLength,
  MessageReader,
  methods,
  preamble,
  protocolMajor,
  serverFeatures,
  type EventData,
  type EventName,
  type Hello,
  type ForwardCarrier,
  type Message,
  type ReplyError,
  type Request,
} from "@whaleshark/protocol";
import { restartForgeList } from "./forge-cache.ts";
import { quote } from "./log.ts";
import { MethodError } from "./method-error.ts";
import type { Call, Handlers } from "./methods.ts";

/** How long a client has, from the moment it connects, to send its preamble and a valid hello. */
export const helloTimeoutMs = 30_000;

/**
 * The most unsent output the server holds for one connection. Events are sent whether or not the
 * client reads, so a connection whose unsent output passes this is closed at once. It is above
 * the largest frame, so that a single reply of the largest size never trips it.
 */
export const maxHeldOutputBytes = 32 * 1024 * 1024;

/** Each event's encoded message, by its name, while the event's data is in use. */
const encodedEvents = new WeakMap<object, Map<string, Uint8Array>>();

/**
 * Encodes an event's message once, however many connections it goes to, so that the same bytes
 * are written to each of them and held once.
 */
function encodeEvent<N extends EventName>(name: N, data: EventData<N>): Uint8Array {
  let byName = encodedEvents.get(data);
  let bytes = byName?.get(name);
  if (bytes !== undefined) return bytes;
  bytes = encodeMessage({ type: "event", name, data });
  if (byName === undefined) {
    byName = new Map();
    encodedEvents.set(data, byName);
  }
  byName.set(name, bytes);
  return bytes;
}

/** The data transfers of one connection, by the numbers its client chose. */
export interface Transfers {
  /**
   * Opens a transfer. Returns false when the connection has one open by this number, or is
   * closed. `ended` runs if the connection closes while the transfer is open. With `received`,
   * the client's data frames of the transfer go to it, in order, as views of the frames that are
   * valid only during the call; without, they are skipped and logged as stray.
   */
  open(transfer: number, ended: () => void, received?: (data: Uint8Array) => void): boolean;
  /** Closes a transfer without running its `ended`. */
  close(transfer: number): void;
  /** Writes one data frame of an open transfer, while the connection is open. */
  write(transfer: number, data: Uint8Array): void;
  /** The bytes written to the connection and not yet sent. */
  unsentBytes(): number;
}

/** The most data frames from a client on an open transfer that are logged one by one. */
export const loggedStrayFrames = 10;

/** Where a connection writes, and how it closes, so that its logic runs without a socket. */
export interface ConnectionIo {
  write(bytes: Uint8Array, stream?: number): void;
  discardStream?: ForwardCarrier["discardStream"];
  blocked?: () => boolean;
  /** The bytes written and not yet sent. */
  unsentBytes(): number;
  pendingBytes?(): number;
  /** Ends the connection after what was written so far. Called once. */
  close(): void;
  /** Ends the connection at once, dropping what was not sent. */
  destroy(): void;
}

/** The timers a connection uses, so that tests can give a fake clock. */
export interface Clock {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const systemClock: Clock = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface ConnectionOptions {
  io: ConnectionIo;
  /** The program and its version, for the hello. */
  app: { name: string; version: string };
  log: (line: string) => void;
  clock?: Clock;
  /** The method handlers, built on the running server's parts. */
  handlers: Handlers;
  /**
   * Called with every error that a method or the handling of a message throws, before the
   * connection deals with it. The server ends the process here for an error that only it can
   * handle, such as a damaged database.
   */
  escalate?: (error: unknown) => void;
}

/**
 * The server's side of one connection, apart from the socket: the hello, the method table and
 * the rules for what a client sends. It is fed the bytes that arrive and writes through `io`.
 */
export class ServerConnection {
  #io: ConnectionIo;
  #log: (line: string) => void;
  #clock: Clock;
  #hello: Hello;
  #streams?: ForwardStreams;
  #reader = new MessageReader({
    onData: (transfer, data) => this.#data(transfer, data),
    onStream: (frame) => this.#streams?.receive(frame) ?? false,
  });
  #state: "new" | "hello" | "open" | "closed" = "new";
  #requester?: ClientRequests;
  #peer: Hello | undefined;
  #features: string[] = [];
  #helloTimer: unknown;
  #failed = false;
  #handlers: Handlers;
  #disconnect?: () => void;
  #escalate: (error: unknown) => void;
  /** The connection's subscription to each stream. */
  #subscriptions = new Map<string, { unsubscribe: () => void }>();
  #transfers = new Map<number, { ended: () => void; received?: (data: Uint8Array) => void }>();
  #strayFrames = 0;
  readonly #transferPort: Transfers = {
    open: (transfer, ended, received) => {
      if (this.#state === "closed" || this.#transfers.has(transfer)) return false;
      this.#transfers.set(transfer, received ? { ended, received } : { ended });
      return true;
    },
    close: (transfer) => {
      this.#transfers.delete(transfer);
    },
    write: (transfer, data) => {
      if (this.#state !== "open" || !this.#transfers.has(transfer)) return;
      this.#write(encodeDataFrame(transfer, data));
    },
    unsentBytes: () => (this.#state === "closed" ? 0 : this.#io.unsentBytes()),
  };

  constructor(options: ConnectionOptions) {
    this.#io = options.io;
    this.#log = options.log;
    this.#clock = options.clock ?? systemClock;
    this.#handlers = options.handlers;
    this.#escalate = options.escalate ?? (() => {});
    this.#hello = {
      type: "hello",
      protocol: protocolMajor,
      features: [...serverFeatures],
      app: { name: options.app.name, version: options.app.version },
    };
  }

  /** Waiting for the client's hello, open after it, or closed. */
  get state(): "new" | "hello" | "open" | "closed" {
    return this.#state;
  }

  /** The feature flags in use, once the client's hello is accepted. */
  get features(): readonly string[] {
    return this.#features;
  }

  /** The streams this connection is subscribed to. */
  get subscriptions(): readonly string[] {
    return [...this.#subscriptions.keys()];
  }

  /** Bytes received and not yet read: at most one incomplete frame between reads. */
  get bufferedBytes(): number {
    return this.#reader.bufferedBytes;
  }

  /** Sends the preamble and the hello, and starts the time limit for the client's hello. */
  open(): void {
    if (this.#state !== "new") return;
    this.#state = "hello";
    this.#sendHello();
    this.#helloTimer = this.#clock.setTimeout(() => {
      if (this.#state !== "hello") return;
      this.#closeWithBye(
        byeReason.helloTimeout,
        `No valid hello arrived within ${helloTimeoutMs / 1000} seconds`,
      );
    }, helloTimeoutMs);
  }

  /** Sends the preamble, the hello and `bye` with `busy`, then closes. */
  refuseBusy(maxConnections: number): void {
    if (this.#state !== "new") return;
    this.#state = "hello";
    this.#sendHello();
    this.#closeWithBye(byeReason.busy, `The server already has ${maxConnections} connections`);
  }

  /**
   * Feeds bytes that arrived from the client. Whatever goes wrong while they are handled ends this
   * connection only: no exception leaves it.
   */
  receive(bytes: Uint8Array): void {
    if (this.#state === "closed" || this.#state === "new") return;
    try {
      this.#reader.push(bytes);
      for (;;) {
        if (this.#isClosed()) return;
        const result = this.#reader.next();
        if (result === undefined || this.#isClosed()) return;
        if (result.kind === "no_preamble") return this.#close();
        if (result.kind === "protocol_error") return this.#protocolError(result.problem);
        this.#handle(result.message);
      }
    } catch (error) {
      this.#escalate(error);
      this.#fail("handling what the client sent failed");
    }
  }

  /**
   * Stops the connection because the server stops: a client that has had its hello gets `bye`
   * with `stopping` when `canWrite` says it can take it. The caller closes the socket.
   */
  stop(canWrite: boolean): void {
    if (this.#state === "open" && canWrite) {
      this.#send({ type: "bye", reason: byeReason.stopping, message: "The server is stopping" });
    }
    this.#closed();
  }

  /**
   * Cuts the connection at once, without a bye, and logs one line with the problem: the server
   * does this to the connection that holds the most unsent output when all of them hold too much.
   */
  cut(problem: string): void {
    if (this.#state === "closed") return;
    this.#fail(problem, true);
  }

  drained(): void {
    this.#streams?.drained();
  }

  /** Tells the connection that its socket closed, normally or not. */
  closed(): void {
    this.#closed();
  }

  // A method, so that the state is read again after a message was handled.
  #isClosed(): boolean {
    return this.#state === "closed";
  }

  #sendHello(): void {
    if (this.#write(preamble)) this.#send(this.#hello);
  }

  #handle(message: Message): void {
    if (this.#state === "hello") {
      if (message.type !== "hello") {
        return this.#protocolError(`a ${message.type} message came before the client's hello`);
      }
      this.#peer = message;
      if (!compatible(this.#hello, message)) {
        this.#log(
          `Closed a connection (${byeReason.incompatible}): this server speaks protocol ${protocolMajor}${this.#peerText()}`,
        );
        return this.#closeWithBye(
          byeReason.incompatible,
          `The server speaks protocol ${protocolMajor}, and this client speaks protocol ${message.protocol}`,
        );
      }
      this.#clock.clearTimeout(this.#helloTimer);
      this.#state = "open";
      this.#reader.helloAccepted();
      this.#features = featuresInUse(this.#hello, message);
      this.#requester = new ClientRequests(
        this.#features,
        this.#clock,
        (bytes) => this.#state === "open" && this.#write(bytes),
      );
      this.#disconnect = this.#handlers.connected?.({
        requester: this.#requester,
        forwards: this.#features.includes("portForwardStreams")
          ? (onOpen) => {
              this.#streams = new ForwardStreams({
                onOpen,
                write: (bytes, stream) => this.#write(bytes, stream),
                discardStream: this.#io.discardStream,
                blocked: this.#io.blocked,
                unsentBytes: () => this.#io.pendingBytes?.() ?? this.#io.unsentBytes(),
                schedule: (work) => setImmediate(work),
                cut: () => this.#fail("stream control output exceeded its limit", true),
              });
            }
          : undefined,
        transfers: this.#transferPort,
        sendEvent: (name, data) => this.#sendEvent(name, data),
      });
      return;
    }
    switch (message.type) {
      case "hello":
        return this.#protocolError("the client sent a second hello");
      case "request":
        return this.#request(message);
      case "bye":
        return this.#close();
      case "reply":
        return this.#requester?.receive(message, this.#reader.lastMessageBytes);
      case "event":
        return;
    }
  }

  #request(request: Request): void {
    const { id, method } = request;
    if (!isMethodName(method)) {
      return this.#replyError(id, {
        code: errorCode.unknownMethod,
        message: `The server has no method called ${quote(method, 64)}`,
      });
    }
    if (method === "browser.announce" && this.#reader.lastMessageBytes > maxBrowserMessageBytes)
      return this.#replyError(id, browserFailure(errorCode.invalidParams));
    const params = methods[method].params.safeParse(request.params ?? {});
    if (!params.success) {
      if (method === "browser.announce")
        return this.#replyError(id, browserFailure(errorCode.invalidParams));
      if (
        (method === "forge.changedFiles" || method === "forge.runs") &&
        params.error.issues.some((issue) => issue.path[0] === "cursor")
      )
        return this.#replyError(id, { code: errorCode.invalidParams, message: restartForgeList });
      return this.#replyError(id, {
        code: errorCode.invalidParams,
        message: `Invalid params for ${method} at ${describeIssue(params.error, "params")}`,
      });
    }
    // The subscriptions this call starts. They are ended if its reply cannot be sent.
    const started: { stream: string; entry: { unsubscribe: () => void } }[] = [];
    const afterReply: (() => void)[] = [];
    const abandon = () => {
      for (const { stream, entry } of started) this.#unsubscribe(stream, entry);
    };
    const call: Call = {
      requester: this.#requester,
      features: this.#features,
      sendEvent: (name, data) => this.#sendEvent(name, data),
      subscribe: (stream, unsubscribe) => {
        const entry = { unsubscribe };
        started.push({ stream, entry });
        this.#subscribe(stream, entry);
      },
      unsubscribe: (stream) => {
        const entry = this.#subscriptions.get(stream);
        if (entry) this.#unsubscribe(stream, entry);
      },
      subscriptions: () => this.subscriptions,
      transfers: this.#transferPort,
      afterReply: (callback) => afterReply.push(callback),
    };
    const failed = (error?: unknown) => {
      abandon();
      if (method === "browser.announce") {
        if (!(error instanceof MethodError)) this.#escalate(error);
        return this.#replyError(
          id,
          browserFailure(error instanceof MethodError ? error.code : undefined),
        );
      }
      // A refusal is the method's answer, not a failure of the server.
      if (error instanceof MethodError) {
        return this.#replyError(id, { code: error.code, message: error.message });
      }
      if (error !== undefined) this.#escalate(error);
      this.#log(`The method ${method} failed`);
      this.#replyError(id, {
        code: errorCode.internal,
        message: `The method ${method} failed in the server`,
      });
    };
    const tooLarge = () => {
      abandon();
      this.#log(
        `The reply to ${method} does not fit in one frame of ${maxFrameLength} bytes, so the server sent ${errorCode.tooLarge}`,
      );
      this.#replyError(id, {
        code: errorCode.tooLarge,
        message: `The reply to ${method} does not fit in one frame`,
      });
    };
    const handler = this.#handlers[method] as (params: unknown, call: Call) => unknown;
    let result: unknown;
    try {
      result = handler(params.data, call);
    } catch (error) {
      return failed(error);
    }
    const reply = (value: unknown) => {
      if (method === "browser.announce") {
        const parsed = methods[method].result.safeParse(value);
        if (!parsed.success) return failed();
        value = parsed.data;
      }
      this.#replyResult(id, value, failed, tooLarge, afterReply);
    };
    if (result instanceof Promise) {
      result.then(reply, failed);
    } else {
      reply(result);
    }
  }

  #replyResult(
    id: number,
    result: unknown,
    failed: () => void,
    tooLarge: () => void,
    afterReply: readonly (() => void)[],
  ): void {
    if (this.#state !== "open") return;
    let bytes: Uint8Array;
    try {
      bytes = encodeMessage({ type: "reply", id, result: result as Record<string, unknown> });
    } catch (error) {
      // A result over the frame limit gets too_large. Any other that cannot be encoded is a
      // failed method.
      return error instanceof RangeError ? tooLarge() : failed();
    }
    if (!this.#write(bytes)) return;
    for (const callback of afterReply) callback();
  }

  #data(transfer: number, data: Uint8Array): void {
    const open = this.#transfers.get(transfer);
    if (open === undefined) return;
    if (open.received) return open.received(data);
    if (++this.#strayFrames <= loggedStrayFrames) {
      this.#log(
        `Skipped a data frame from the client on its transfer ${transfer}${this.#peerText()}`,
      );
    }
  }

  #subscribe(stream: string, entry: { unsubscribe: () => void }): void {
    if (this.#state === "closed") {
      entry.unsubscribe();
      return;
    }
    const earlier = this.#subscriptions.get(stream);
    this.#subscriptions.set(stream, entry);
    earlier?.unsubscribe();
  }

  /** Ends a subscription, if it is still the connection's subscription to its stream. */
  #unsubscribe(stream: string, entry: { unsubscribe: () => void }): void {
    if (this.#subscriptions.get(stream) !== entry) return;
    this.#subscriptions.delete(stream);
    entry.unsubscribe();
  }

  #sendEvent<N extends EventName>(name: N, data: EventData<N>): void {
    if (this.#state !== "open") return;
    let bytes: Uint8Array;
    try {
      bytes = encodeEvent(name, data);
    } catch {
      this.#fail("a message to the client could not be encoded");
      return;
    }
    this.#write(bytes);
  }

  #replyError(id: number, error: ReplyError): void {
    if (this.#state !== "open") return;
    this.#send({ type: "reply", id, error });
  }

  #protocolError(problem: string): void {
    const peer = problem.startsWith("invalid stream frame") ? "" : this.#peerText();
    this.#log(`Closed a connection (${byeReason.protocolError}): ${problem}${peer}`);
    this.#closeWithBye(byeReason.protocolError, `The server could not read the client: ${problem}`);
  }

  /** The peer's app and protocol for a log line, quoted so that they cannot forge a line. */
  #peerText(): string {
    const peer = this.#peer;
    if (!peer) return "";
    return `; the client is ${quote(peer.app.name)} version ${quote(peer.app.version)} on protocol ${peer.protocol}`;
  }

  /** Encodes and writes a message. A message that cannot be sent ends this connection only. */
  #send(message: Message): boolean {
    let bytes: Uint8Array;
    try {
      bytes = encodeMessage(message);
    } catch {
      this.#fail("a message to the client could not be encoded");
      return false;
    }
    return this.#write(bytes);
  }

  #write(bytes: Uint8Array, stream?: number): boolean {
    if (this.#failed) return false;
    try {
      this.#streams?.written(bytes.length);
      this.#io.write(bytes, stream);
    } catch {
      this.#fail("writing to the client failed");
      return false;
    }
    // Writing may have cut this connection, when the output of every connection passed its limit.
    if (this.#failed) return false;
    const unsent = this.#io.unsentBytes();
    if (unsent > maxHeldOutputBytes) {
      this.#fail(
        `its unsent output of ${unsent} bytes passed ${maxHeldOutputBytes / (1024 * 1024)} MiB`,
        // Cut at once, without a bye: the client does not read what it is sent.
        true,
      );
      return false;
    }
    return true;
  }

  /** Ends the connection after a failure of its own, and logs one line. */
  #fail(problem: string, cut = false): void {
    if (this.#failed) return;
    this.#failed = true;
    this.#log(`Closed a connection: ${problem}${this.#streams ? "" : this.#peerText()}`);
    this.#closed();
    try {
      if (cut) this.#io.destroy();
      else this.#io.close();
    } catch {
      // The connection is gone either way.
    }
  }

  #closeWithBye(reason: string, message: string): void {
    this.#send({ type: "bye", reason, message });
    this.#close();
  }

  #close(): void {
    if (this.#state === "closed") return;
    this.#closed();
    try {
      this.#io.close();
    } catch {
      // The connection is gone either way.
    }
  }

  #closed(): void {
    if (this.#state !== "closed" && this.#strayFrames > loggedStrayFrames) {
      this.#log(
        `Skipped ${this.#strayFrames - loggedStrayFrames} more data frames from the client on its transfers${this.#peerText()}`,
      );
    }
    this.#state = "closed";
    this.#streams?.close();
    this.#streams = undefined;
    this.#requester?.close();
    this.#disconnect?.();
    this.#disconnect = undefined;
    this.#clock.clearTimeout(this.#helloTimer);
    const transfers = [...this.#transfers.values()];
    this.#transfers.clear();
    for (const { ended } of transfers) ended();
    const subscriptions = [...this.#subscriptions.values()];
    this.#subscriptions.clear();
    for (const subscription of subscriptions) subscription.unsubscribe();
  }
}

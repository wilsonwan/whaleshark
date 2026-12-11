import {
  CallError,
  ClientConnection,
  byeReason,
  describeIssue,
  isMethodName,
  methods,
  type ConnectionEnd,
  type Hello,
  type KnownEvent,
  type MethodName,
  type MethodSpec,
  type Params,
} from "@whaleshark/protocol";
import {
  connectFailureState,
  describeState,
  endBeforeHelloState,
  localMachine,
  type ConnectFailure,
  type ConnectionState,
  type StateBody,
} from "./server-state";

/*
  The main process's one connection to the server on this computer. It owns the socket, the
  hello, the version check, the time limits and the reconnects. The page reaches it only through
  the bridge in server-bridge.ts.
*/

/** The server's preamble and hello must arrive within this long of the socket connecting. */
export const helloTimeoutMs = 10_000;
/** A request with no reply within this long fails with `timeout`, unless the page asks for longer. */
export const requestTimeoutMs = 30_000;
export const maxRequestTimeoutMs = 600_000;

/**
  The time limit the page asked for in a request's options as `timeoutMs`: a whole number of
  milliseconds from `requestTimeoutMs` to `maxRequestTimeoutMs`. Anything else gives the default.
*/
export function requestTimeout(options: unknown): number {
  const asked =
    typeof options === "object" && options !== null
      ? (options as { timeoutMs?: unknown }).timeoutMs
      : undefined;
  return typeof asked === "number" &&
    Number.isSafeInteger(asked) &&
    asked >= requestTimeoutMs &&
    asked <= maxRequestTimeoutMs
    ? asked
    : requestTimeoutMs;
}
/** The first wait after a failure. It doubles after each failure, up to the longest. */
export const firstWaitMs = 250;
export const longestWaitMs = 5_000;
/** The most a wait is shortened by, at random, as a fraction of it. */
export const waitSpread = 0.2;
/** A connection open this long resets the wait to the first. */
export const stableMs = 10_000;
/**
  The most requests that timed out and still wait for a reply. The protocol package's client
  connection keeps a waiting request until its reply or the end of the connection, and has no way
  to drop one, so past this the connection is closed, which drops them all, and the app
  reconnects.
*/
export const maxTimedOutRequests = 100;
/** A machine with no server installed is looked at again this often. */
export const notInstalledRecheckMs = 300_000;
/** The state of a machine the person disconnected, or has not connected yet. */
export const notConnectedMessage = "Not connected.";
/** The page may hold at most this many events, or this many bytes of them, unacknowledged. */
export const maxUnackedEvents = 1000;
export const maxUnackedBytes = 8 * 1024 * 1024;

/** The bytes a page writes and reads on a carrier: the socket in the app, a fake in tests. */
export interface Carrier {
  write(bytes: Uint8Array): void;
  /** Closes the carrier at once. */
  close(): void;
}

/** What a carrier reports. `failed` comes only before `connected`, `closed` only after it. */
export interface CarrierEvents {
  connected(): void;
  failed(failure: ConnectFailure): void;
  data(bytes: Uint8Array): void;
  closed(): void;
}

export type OpenCarrier = (events: CarrierEvents) => Carrier;

/** The waits between attempts, and how long a connection must last to reset them. */
export interface Backoff {
  firstWaitMs: number;
  longestWaitMs: number;
  stableMs: number;
}

/** What this computer's connection uses. */
export const localBackoff: Backoff = { firstWaitMs, longestWaitMs, stableMs };
/** What an SSH machine's connection uses: each attempt starts a sign-in. */
export const sshBackoff: Backoff = { firstWaitMs: 1_000, longestWaitMs: 30_000, stableMs: 60_000 };

/** An event from the server, as the page receives it. */
export interface ServerEvent {
  /** The machine it came from. */
  machine: string;
  /** The connection it arrived on. */
  connection: number;
  name: string;
  data: Record<string, unknown>;
}

/** The outcome of a request from the page. */
export type RequestOutcome =
  | { outcome: "result"; connection: number; machine: string; result: Record<string, unknown> }
  | { outcome: "error"; machine: string; code: string; message: string }
  | {
      outcome: "failure";
      machine: string;
      reason: "not_connected" | "connection_lost" | "timeout";
    };

/** Where states and events go: the window's page, once there is one. */
export interface PageSink {
  state(state: ConnectionState): void;
  event(event: ServerEvent): void;
}

export interface ServerConnectionOptions {
  /** Opens a carrier to the socket. */
  openCarrier: OpenCarrier;
  /** The socket's path for people, with the home folder as `~`. */
  socket: string;
  /** The app and its version, for the hello. */
  app: { name: string; version: string };
  /** Writes one line to the log. */
  log?: (line: string) => void;
  /** A number in [0, 1), for the spread of waits. */
  random?: () => number;
  /** `local` (the default) or the saved connection's id. */
  machine?: string;
  /** The waits. This computer's by default. */
  backoff?: Backoff;
  /**
    Gives each connection its number. The app's machines share one, so that a connection's number
    names it whatever machine it is to. Counts from 1 by default.
  */
  nextConnection?: () => number;
}

type Timer = ReturnType<typeof setTimeout>;

interface Attempt {
  client: ClientConnection;
  carrier?: Carrier;
  /** Set once hellos are exchanged. */
  connection?: number;
  helloTimer?: Timer;
  stableTimer?: Timer;
  timedOut: boolean;
  /** Requests that timed out and are still waiting in the client connection. */
  timedOutRequests: number;
}

/** The wait before the next attempt after this many failures in a row, at least 1. */
export function backoffWait(
  failures: number,
  random: number,
  backoff: Backoff = localBackoff,
): number {
  const full = Math.min(
    backoff.firstWaitMs * 2 ** Math.max(0, failures - 1),
    backoff.longestWaitMs,
  );
  return full * (1 - waitSpread * random);
}

const encoder = new TextEncoder();

/** Numbers from 1, each given once. */
export function connectionNumbers(): () => number {
  let last = 0;
  return () => ++last;
}

function callOutcome(error: unknown, machine: string): RequestOutcome {
  if (!(error instanceof CallError)) {
    return {
      outcome: "error",
      machine,
      code: "internal",
      message: "The request could not be sent",
    };
  }
  const { failure } = error;
  switch (failure.kind) {
    case "error":
      return { outcome: "error", machine, code: failure.code, message: failure.message };
    case "invalid_result":
      return { outcome: "error", machine, code: "invalid_result", message: error.message };
    case "ended":
      return { outcome: "failure", machine, reason: "connection_lost" };
  }
}

export class ServerConnection {
  #options: ServerConnectionOptions;
  #machine: string;
  #socket: string;
  #backoff: Backoff;
  #state: ConnectionState;
  #listeners = new Set<(state: ConnectionState) => void>();
  #page: PageSink | undefined;
  #attempt: Attempt | undefined;
  #wait: Timer | undefined;
  #failures = 0;
  #nextConnection: () => number;
  #connectedBefore = false;
  #started = false;
  #closed = false;
  /** The size of each event the page has not acknowledged, oldest first. */
  #unacked: number[] = [];
  #unackedBytes = 0;

  constructor(options: ServerConnectionOptions) {
    this.#options = options;
    this.#machine = options.machine ?? localMachine;
    this.#socket = options.socket;
    this.#backoff = options.backoff ?? localBackoff;
    this.#nextConnection = options.nextConnection ?? connectionNumbers();
    this.#state = { state: "connecting", socket: this.#socket, machine: this.#machine };
  }

  get machine(): string {
    return this.#machine;
  }

  /** True while the connection waits for its next attempt. */
  get waiting(): boolean {
    return this.#wait !== undefined;
  }

  get state(): ConnectionState {
    return this.#state;
  }

  /** The bytes of events the page holds unacknowledged, and how many there are. */
  get unacknowledged(): { events: number; bytes: number } {
    return { events: this.#unacked.length, bytes: this.#unackedBytes };
  }

  /** Makes the first attempt. After `stop`, starts again as if new. */
  start(): void {
    if (this.#started || this.#closed) return;
    this.#started = true;
    if (this.#state.state === "connecting") this.#log(describeState(this.#state));
    else this.#setState({ state: "connecting" });
    this.#connect();
  }

  /**
    Ends the attempt or the connection and makes no further attempt, until `start`. The state
    becomes "Not connected." Waiting requests are dropped. The page and the listeners stay.
  */
  stop(): void {
    if (this.#closed) return;
    this.#end();
    this.#started = false;
    this.#failures = 0;
    this.#connectedBefore = false;
    this.#setState({ state: "unavailable", message: notConnectedMessage, connectedBefore: false });
  }

  /**
    Ends the attempt or the connection and starts a new one now, for the machine's new address.
    A connection that was never started, or was stopped, only takes the new address.
  */
  restart(socket: string): void {
    if (this.#closed) return;
    this.#socket = socket;
    if (!this.#started) {
      this.#setState(this.#state, true);
      return;
    }
    this.#end();
    this.#failures = 0;
    this.#connectedBefore = false;
    this.#setState({ state: "connecting" });
    this.#connect();
  }

  /** Calls the listener after each change of state. Returns an unsubscribe. */
  onStateChange(listener: (state: ConnectionState) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /** Sets where states and events go, or none. A new page starts with nothing unacknowledged. */
  attachPage(page: PageSink | undefined): void {
    this.#page = page;
    this.pageReset();
  }

  /** Forgets what the page had not acknowledged: the page that held it is gone. */
  pageReset(): void {
    this.#unacked = [];
    this.#unackedBytes = 0;
  }

  /**
    Resets the back-off, and starts an attempt now unless one is running: from a wait, or from the
    stop after a failure only a person can fix.
  */
  retry(): void {
    if (!this.#started || this.#closed) return;
    this.#failures = 0;
    clearTimeout(this.#wait);
    this.#wait = undefined;
    this.#connect();
  }

  /** The page has passed this many more events to its listeners. */
  acknowledge(count: unknown): void {
    if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 1) return;
    for (const size of this.#unacked.splice(0, count)) this.#unackedBytes -= size;
  }

  /**
    Sends a request on the current connection. A method not in the table and params that fail
    its schema are answered here, and nothing is sent. `options` may hold `timeoutMs`, read by
    `requestTimeout`.
  */
  async request(method: unknown, params: unknown, options?: unknown): Promise<RequestOutcome> {
    if (typeof method !== "string" || !isMethodName(method)) {
      return {
        outcome: "error",
        machine: this.#machine,
        code: "unknown_method",
        message: "This app has no such method",
      };
    }
    const spec: MethodSpec = methods[method];
    const parsed = spec.params.safeParse(params === undefined ? {} : params);
    if (!parsed.success) {
      return {
        outcome: "error",
        machine: this.#machine,
        code: "invalid_params",
        message: describeIssue(parsed.error, "params"),
      };
    }
    const attempt = this.#attempt;
    const connection = attempt?.connection;
    const machine = this.#machine;
    if (!attempt || connection === undefined || attempt.client.end) {
      return { outcome: "failure", machine, reason: "not_connected" };
    }
    return new Promise<RequestOutcome>((resolve) => {
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        resolve({ outcome: "failure", machine, reason: "timeout" });
        attempt.timedOutRequests++;
        if (attempt.timedOutRequests > maxTimedOutRequests && this.#attempt === attempt) {
          this.#log(
            `${attempt.timedOutRequests} requests got no reply in time, so the connection is closed`,
          );
          attempt.client.close();
        }
      }, requestTimeout(options));
      const settle = (outcome: RequestOutcome) => {
        clearTimeout(timer);
        // A late reply, or the end of the connection, after the request timed out is ignored.
        if (timedOut) attempt.timedOutRequests--;
        else resolve(outcome);
      };
      attempt.client.call(method as MethodName, parsed.data as Params<MethodName>).then(
        (result) => settle({ outcome: "result", connection, machine, result }),
        (error: unknown) => settle(callOutcome(error, machine)),
      );
    });
  }

  /** Closes the socket at once and makes no further attempt. Waiting requests are dropped. */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#end();
    this.#listeners.clear();
    this.#page = undefined;
  }

  /** Cancels the wait and closes the attempt, if any. */
  #end(): void {
    clearTimeout(this.#wait);
    this.#wait = undefined;
    const attempt = this.#attempt;
    this.#attempt = undefined;
    attempt?.client.close();
  }

  #connect(): void {
    if (this.#closed || this.#attempt) return;
    const attempt: Attempt = {
      timedOut: false,
      timedOutRequests: 0,
      client: new ClientConnection({
        app: this.#options.app,
        write: (bytes) => attempt.carrier?.write(bytes),
        close: () => attempt.carrier?.close(),
        onEvent: (event) => this.#onEvent(attempt, event),
        onEnd: (end) => this.#onEnd(attempt, end),
      }),
    };
    this.#attempt = attempt;
    attempt.client.ready.then(
      (hello) => this.#onReady(attempt, hello),
      () => {},
    );
    attempt.carrier = this.#options.openCarrier({
      connected: () => {
        if (this.#attempt !== attempt) return;
        attempt.helloTimer = setTimeout(() => {
          attempt.timedOut = true;
          attempt.client.close();
        }, helloTimeoutMs);
        attempt.client.open();
      },
      failed: (failure) => {
        if (this.#attempt !== attempt) return;
        this.#attempt = undefined;
        this.#failed(connectFailureState(failure, this.#socket, this.#connectedBefore));
      },
      data: (bytes) => attempt.client.receive(bytes),
      closed: () => attempt.client.streamClosed(),
    });
  }

  #onReady(attempt: Attempt, hello: Hello): void {
    // A `bye` read in the same chunk as the hello has already ended the attempt.
    if (this.#attempt !== attempt || attempt.client.end) return;
    clearTimeout(attempt.helloTimer);
    const connection = this.#nextConnection();
    attempt.connection = connection;
    this.#connectedBefore = true;
    attempt.stableTimer = setTimeout(() => {
      this.#failures = 0;
    }, this.#backoff.stableMs);
    this.#setState({
      state: "connected",
      connection,
      server: { name: hello.app.name, version: hello.app.version },
      protocol: hello.protocol,
      features: [...attempt.client.features],
    });
  }

  #onEnd(attempt: Attempt, end: ConnectionEnd): void {
    clearTimeout(attempt.helloTimer);
    clearTimeout(attempt.stableTimer);
    if (this.#attempt !== attempt) return;
    this.#attempt = undefined;
    if (attempt.connection === undefined) {
      this.#failed(endBeforeHelloState(end, attempt.timedOut, this.#connectedBefore));
      return;
    }
    if (end.kind === "bye" && end.bye.reason === byeReason.stopping) {
      // The server said it stops: no server runs, and the first retry is the shortest.
      this.#failures = 0;
      this.#setState({ state: "not-running", connectedBefore: true });
    }
    // Otherwise the state stays until the next attempt's outcome.
    this.#scheduleBackoff();
  }

  #failed(next: StateBody): void {
    this.#setState(next);
    switch (next.state) {
      case "incompatible":
        // Only the longest wait: the user updates one side, and the app then connects.
        this.#schedule(this.#backoff.longestWaitMs);
        break;
      case "needs-person":
        // Retrying cannot fix it: the person acts, and `retry` starts the next attempt.
        break;
      case "not-installed":
        this.#schedule(notInstalledRecheckMs);
        break;
      default:
        this.#scheduleBackoff();
    }
  }

  #scheduleBackoff(): void {
    this.#failures++;
    this.#schedule(
      backoffWait(this.#failures, (this.#options.random ?? Math.random)(), this.#backoff),
    );
  }

  #schedule(ms: number): void {
    if (this.#closed) return;
    clearTimeout(this.#wait);
    this.#wait = setTimeout(() => {
      this.#wait = undefined;
      this.#connect();
    }, ms);
  }

  #onEvent(attempt: Attempt, event: KnownEvent): void {
    const connection = attempt.connection;
    const page = this.#page;
    if (this.#attempt !== attempt || connection === undefined || !page) return;
    const forwarded: ServerEvent = {
      machine: this.#machine,
      connection,
      name: event.name,
      data: event.data,
    };
    const size = encoder.encode(JSON.stringify(forwarded)).length;
    // One event always fits when the page holds none, so a large one cannot block forever.
    if (
      this.#unacked.length > 0 &&
      (this.#unacked.length >= maxUnackedEvents || this.#unackedBytes + size > maxUnackedBytes)
    ) {
      this.#log(
        `The page has not acknowledged ${this.#unacked.length} events, so the connection is closed and will catch up`,
      );
      attempt.client.close();
      return;
    }
    this.#unacked.push(size);
    this.#unackedBytes += size;
    page.event(forwarded);
  }

  #setState(body: StateBody | ConnectionState, force = false): void {
    const next: ConnectionState = { ...body, socket: this.#socket, machine: this.#machine };
    if (!force && JSON.stringify(next) === JSON.stringify(this.#state)) return;
    this.#state = next;
    this.#log(describeState(next));
    this.#page?.state(next);
    for (const listener of this.#listeners) listener(next);
  }

  #log(line: string): void {
    const who = this.#machine === localMachine ? "" : ` ${this.#machine}`;
    this.#options.log?.(`Server connection${who}: ${line}`);
  }
}

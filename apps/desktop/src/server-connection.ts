import { BrowserShares } from "./browser/shares";
import { Directory } from "./setup/directory";
import { isArrayBuffer } from "node:util/types";
import {
  AppRecord,
  CallError,
  ClientConnection,
  attachmentsUploadParamsSchema,
  uploadLimit,
  byeReason,
  browserPreviewFeature,
  BrowserReadError,
  maxConnectionUploads,
  uploadTimeLimitMs,
  describeIssue,
  isMethodName,
  methods,
  hubReachFeature,
  phoneDoorFeature,
  readTrace,
  recordFeature,
  runningJob,
  type AppError,
  type AppWork,
  type BrowserOpenParams,
  type BrowserOpenResult,
  type ListedComputer,
  type ConnectionEnd,
  type Hello,
  type KnownEvent,
  type MethodName,
  type MethodSpec,
  type Params,
  type Result,
  type VisualCheckParams,
  type VisualCheckResult,
} from "@whaleshark/protocol";
import type { DrawVisual } from "./page-drawing";
import type { LearnedWay } from "../../../packages/ways/src/ways";
import {
  connectFailureState,
  describeState,
  endBeforeHelloState,
  localMachine,
  type ConnectFailure,
  type ConnectionState,
  type StateBody,
} from "./server-state";

/** The server's preamble and hello must arrive within this long of the socket connecting. */
export const helloTimeoutMs = 10_000;
/** A request with no reply within this long fails with `timeout`, unless the page asks for longer. */
export const requestTimeoutMs = 30_000;
export const maxRequestTimeoutMs = 600_000;

/**
  The time limit the page asked for in a request's options as `timeoutMs`: a whole number of
  milliseconds from `requestTimeoutMs` to `maxRequestTimeoutMs`. Anything else gives the default.
*/
function requestTimeout(options: unknown): number {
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
const waitSpread = 0.2;
/** A connection open this long resets the wait to the first. */
export const stableMs = 10_000;
/**
  The most requests that timed out and still wait for a reply. The protocol package's client
  connection keeps a waiting request until its reply or the end of the connection, and has no way
  to drop one, so past this the connection is closed, which drops them all, and the app
  reconnects.
*/
export const maxTimedOutRequests = 100;
export const notInstalledRecheckMs = 300_000;
/** A server that was just installed or replaced may take this long to answer. */
export const startLimitMs = 60_000;
/** So many attempts in a row without any answer tell that the computer is off. */
const silentAttempts = 2;
/** After a connection was lost, the computer may only restart, so the app tries for this long. */
export const restartLimitMs = 120_000;
/** The wait between two attempts while such a server starts. */
export const startRetryMs = 1_000;
/** A connection that owes a check its answer and sends nothing for this long is dead. */
export const checkTimeoutMs = 5_000;
/** The least time between two attempts, or two checks, that checks ask for. */
export const checkGapMs = 5_000;
/** The same for a way that ends with the network this device was in, once that is another one. */
export const leftNetworkMs = 1_500;
const notConnectedMessage = "Not connected.";
/** The page may hold at most this many events, or this many bytes of them, unacknowledged. */
export const maxUnackedEvents = 1000;
export const maxUnackedBytes = 8 * 1024 * 1024;

export interface Carrier {
  readonly live?: boolean;
  /** Whether the hub leads to the server, once connected. */
  readonly isThroughHub?: boolean;
  /** The address that the server told and that led there, once connected. */
  readonly way?: LearnedWay;
  /** The id of the server that has to answer there. Any other one is not connected to. */
  readonly server?: string;
  /** Whether it tried several ways, so that another one may lead there later. */
  readonly hasOthers?: boolean;
  /** Another server answered at `way`. */
  refuse?(): void;
  write(bytes: Uint8Array): void;
  unsentBytes(): number;
  /** Closes the carrier at once. */
  close(): void;
}

/** `failed` comes only before `connected`, `closed` only after it. */
export interface CarrierEvents {
  connected(): void;
  failed(failure: ConnectFailure): void;
  data(bytes: Uint8Array): void;
  closed(): void;
  drained?(): void;
  exited?(): void;
}

/** Said of a connection whose computer can be reached in more than one way. */
export interface SeveralWays {
  /** The way in use ends with the network that this device was in. */
  isLeft: boolean;
}

export type AttemptKind = "person" | "background";
export type OpenCarrier = (events: CarrierEvents, kind?: AttemptKind) => Carrier;

export interface Backoff {
  firstWaitMs: number;
  longestWaitMs: number;
  /** How long a connection must last to reset the waits. */
  stableMs: number;
}

export const localBackoff: Backoff = { firstWaitMs, longestWaitMs, stableMs };
export const sshBackoff: Backoff = { firstWaitMs: 1_000, longestWaitMs: 30_000, stableMs: 60_000 };

export type ServerEvent =
  | {
      kind: "data";
      machine: string;
      connection: number;
      transfer: number;
      bytes: Uint8Array;
    }
  | {
      kind?: "event";
      machine: string;
      connection: number;
      name: string;
      data: Record<string, unknown>;
    };

export type RequestOutcome =
  | { outcome: "result"; connection: number; machine: string; result: Record<string, unknown> }
  | { outcome: "error"; machine: string; code: string; message: string }
  | {
      outcome: "failure";
      machine: string;
      reason: "not_connected" | "connection_lost" | "timeout";
    };

export interface PageSink {
  state(state: ConnectionState): void;
  event(event: ServerEvent): void;
}

export type OpenBrowser = (
  machine: string,
  connection: number,
  agent: string,
  params: BrowserOpenParams,
  signal: AbortSignal,
) => Promise<BrowserOpenResult>;

export interface ServerConnectionOptions {
  openCarrier: OpenCarrier;
  /** Ends what a sign-in left open for the next attempt. */
  forgetSignIn?: () => void;
  /** The socket's path for people, with the home folder as `~`. */
  socket: string;
  app: { name: string; version: string };
  log?: (line: string) => void;
  /** A number in [0, 1), for the spread of waits. */
  random?: () => number;
  machine?: string;
  backoff?: Backoff;
  /** The app's machines share one, so a connection's number is unique across them. */
  nextConnection?: () => number;
  /** Forwarded ports go over this connection. */
  portForwardStreams?: boolean;
  drawVisual?: DrawVisual;
  openBrowser?: OpenBrowser;
  /** What an `unavailable` state says when the server sent no hello in time. */
  noHelloMessage?: () => string;
  /** Whether an attempt itself starts the server there, so one that does not run yet is starting. */
  startsServer?: () => boolean;
  jobsChanged?: () => void;
}

type Timer = ReturnType<typeof setTimeout>;

interface Attempt {
  kind: AttemptKind;
  browser: BrowserShares;
  jobs?: Set<string>;
  beforeList?: Set<string>;
  connecting: AppWork;
  step: AppWork;
  client: ClientConnection;
  carrier?: Carrier;
  connection?: number;
  helloTimer?: Timer;
  stableTimer?: Timer;
  timedOut: boolean;
  timedOutRequests: number;
  /** The page follows the list of devices, which costs the computer something. */
  followsDevices?: boolean;
  transfers: Map<number, { shows: Shown; detaching: boolean }>;
  dictation?: string;
  lastEnded?: string;
  /** How many times the server sent something. */
  received: number;
  checking: boolean;
  checkedAt: number;
  /** It owed a check its answer. */
  isDead?: boolean;
}

function pendingBackground(attempt: Attempt): boolean {
  return attempt.kind === "background" && attempt.connection === undefined;
}

function connectError(state: StateBody, timedOut: boolean): AppError {
  switch (state.state) {
    case "not-running":
      return "not_running";
    case "not-installed":
      return "not_installed";
    case "incompatible":
      return "incompatible";
    case "needs-person":
      return state.reason === "auth" ? "sign_in_failed" : "host_key";
    default:
      return timedOut ? "timeout" : "connection_failed";
  }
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

const waitsForChange: ReadonlySet<ConnectionState["state"]> = new Set([
  "incompatible",
  "needs-person",
  "not-installed",
]);

/** The states that a server which starts to answer puts an end to. */
const startEnds: ReadonlySet<ConnectionState["state"]> = new Set(["not-installed", "not-running"]);

const encoder = new TextEncoder();
/** What a page can show from the data frames of a transfer. */
type Shown = "terminals" | "devices";
const maxAnswerBytes = 64 * 1024;

function shownBy(method: string): [Shown, "attach" | "detach" | undefined] {
  const [area, action] = method.split(".");
  const shows = area === "devices" ? "devices" : "terminals";
  if (area !== shows || (action !== "attach" && action !== "detach")) return [shows, undefined];
  return [shows, action];
}

const uploadParams = attachmentsUploadParamsSchema.omit({ transfer: true });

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
  #phoneListeners = new Set<(count: number) => void>();
  #computerListeners = new Set<(computer: ListedComputer | null) => void>();
  #page: PageSink | undefined;
  #pageGeneration = 0;
  #attempt: Attempt | undefined;
  #retryGeneration = 0;
  #wait: Timer | undefined;
  #waitEndsAt = 0;
  #failedAttempts = 0;
  #triedAt = 0;
  #failures = 0;
  #nextConnection: () => number;
  #connectedBefore = false;
  #startLimit = 0;
  /** How many attempts in a row found nothing that answers. */
  #silent = 0;
  /** Until then, a computer whose connection was lost may be restarting. */
  #restartLimit = 0;
  #started = false;
  #closed = false;
  #unacked: number[] = [];
  #unackedBytes = 0;
  #uploads = new Map<number, AbortController>();
  readonly #record = new AppRecord();

  constructor(options: ServerConnectionOptions) {
    this.#options = options;
    this.#machine = options.machine ?? localMachine;
    this.#socket = options.socket;
    this.#backoff = options.backoff ?? localBackoff;
    this.#nextConnection = options.nextConnection ?? connectionNumbers();
    this.#state = { state: "connecting", socket: this.#socket, machine: this.#machine };
  }

  readonly directory = new Directory(() => this.#request("directory.subscribe", {}), {
    events: maxUnackedEvents,
    bytes: maxUnackedBytes,
  });

  get machine(): string {
    return this.#machine;
  }

  get pageState(): ConnectionState {
    if (this.#state.state === "connected" && !this.#attempt?.connection)
      return { ...this.#connecting(), machine: this.#machine, socket: this.#socket };
    return this.#state;
  }

  get liveConnection() {
    const attempt = this.#attempt;
    if (attempt?.client.end || attempt?.carrier?.live === false) return;
    return attempt?.connection;
  }

  get jobsRunning() {
    return !!this.#attempt?.jobs?.size;
  }

  async #watchJobs(attempt: Attempt) {
    const jobs = (attempt.jobs = new Set<string>());
    const changed = (attempt.beforeList = new Set<string>());
    const reply = await this.#request("terminals.list", { watch: true });
    attempt.beforeList = undefined;
    if (this.#attempt !== attempt || reply.outcome !== "result") return;
    for (const terminal of (reply.result as Result<"terminals.list">).terminals) {
      if (!changed.has(terminal.id) && runningJob(terminal)) jobs.add(terminal.id);
    }
    this.#options.jobsChanged?.();
  }

  get browserPreview() {
    return this.#attempt?.client.features.includes(browserPreviewFeature);
  }

  get browser() {
    const attempt = this.#attempt;
    if (
      !attempt ||
      this.liveConnection === undefined ||
      !attempt.client.features.includes("clientRequests")
    )
      return;
    return (
      session: string,
      ...args: [
        agent: string,
        read: BrowserShares["read"],
        update: (state: "shared" | "failed" | "stopped") => void,
        act?: BrowserShares["act"],
        film?: Parameters<BrowserShares["offer"]>[7],
        opened?: string,
        capture?: BrowserShares["screenshot"],
      ]
    ) => attempt.browser.offer(attempt.client, this.directory, session, ...args);
  }

  get forwardClient() {
    if (this.liveConnection === undefined) return;
    const client = this.#attempt?.client;
    return client?.features.includes("portForwardStreams") ? client : undefined;
  }

  /** Whether this connection carries the streams of forwarded ports. */
  get portForwardStreams(): boolean {
    return this.#options.portForwardStreams === true;
  }

  /** Leads to the SSH server of a computer that joined this one as its hub. */
  get openComputer(): ClientConnection["openComputer"] | undefined {
    const client = this.forwardClient;
    return client?.features.includes(hubReachFeature)
      ? (computer, endpoint) => client.openComputer(computer, endpoint)
      : undefined;
  }

  /** Leads to the SSH server for phones on the server's computer. */
  get openPhones(): ClientConnection["openPhones"] | undefined {
    const client = this.forwardClient;
    return client?.features.includes(phoneDoorFeature)
      ? (endpoint) => client.openPhones(endpoint)
      : undefined;
  }

  /** The address that the server told and that leads there now. */
  get way(): LearnedWay | undefined {
    return this.liveConnection === undefined ? undefined : this.#attempt?.carrier?.way;
  }

  /** How many attempts ended without a connection. The listeners hear of each. */
  get failedAttempts(): number {
    return this.#failedAttempts;
  }

  get attempting(): boolean {
    return this.#attempt !== undefined;
  }

  get waiting(): boolean {
    return this.#wait !== undefined;
  }

  get state(): ConnectionState {
    return this.#state;
  }

  get unacknowledged(): { events: number; bytes: number } {
    return { events: this.#unacked.length, bytes: this.#unackedBytes };
  }

  start(kind: AttemptKind = "background"): void {
    if (this.#started || this.#closed) return;
    this.#started = true;
    this.#wake();
    if (this.#state.state === "connecting" && !this.#starting)
      this.#log(describeState(this.#state));
    else this.#setState(this.#connecting());
    this.#connect(kind);
  }

  #wake(): void {
    if (this.#options.startsServer?.()) this.expectStart();
  }

  /**
    Says that the server was, or is about to be, started by a change. For `startLimitMs` from the
    last call, or until it answers, one that does not run counts as starting.
  */
  expectStart(): void {
    this.#startLimit = Date.now() + startLimitMs;
  }

  /** Says that the change failed, so a server that does not run is shown as that. */
  forgetStart(): void {
    this.#startLimit = 0;
  }

  get #starting(): boolean {
    return Date.now() < this.#startLimit;
  }

  #connecting(): StateBody {
    return this.#starting ? { state: "connecting", starting: true } : { state: "connecting" };
  }

  /** Unlike `close`, keeps the page and the listeners, and `start` begins again as if new. */
  stop(): void {
    if (this.#closed) return;
    this.#end();
    this.forgetStart();
    this.#started = false;
    this.#failures = 0;
    this.#connectedBefore = false;
    this.#setState({ state: "unavailable", message: notConnectedMessage, connectedBefore: false });
  }

  /** Reconnects at the new address. A connection that is not started only takes the address. */
  restart(socket: string, kind: AttemptKind = "background"): void {
    if (this.#closed) return;
    this.#socket = socket;
    if (!this.#started) {
      this.#setState(this.#state, true);
      return;
    }
    this.#end();
    this.forgetStart();
    this.#failures = 0;
    this.#connectedBefore = false;
    this.#wake();
    this.#setState(this.#connecting());
    this.#connect(kind);
  }

  /** Calls the listener after each change of state. Returns an unsubscribe. */
  onStateChange(listener: (state: ConnectionState) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /** Calls the listener with how many phones are let in, once this side subscribed to them. */
  onPhones(listener: (count: number) => void): () => void {
    this.#phoneListeners.add(listener);
    return () => {
      this.#phoneListeners.delete(listener);
    };
  }

  /** Calls the listener with each change that the server tells of its computer. */
  onComputer(listener: (computer: ListedComputer | null) => void): () => void {
    this.#computerListeners.add(listener);
    return () => {
      this.#computerListeners.delete(listener);
    };
  }

  /** A new page starts with nothing unacknowledged. */
  attachPage(page: PageSink | undefined): void {
    this.#page = page;
    this.pageReset();
  }

  /** Forgets what the page had not acknowledged: the page that held it is gone. */
  pageReset(): void {
    this.cancelTransfers();
    this.#unacked = [];
    this.#unackedBytes = 0;
  }

  cancelTransfers(): void {
    this.#pageGeneration++;
    const attempt = this.#attempt;
    if (attempt) {
      for (const [transfer, state] of attempt.transfers) {
        if (state.detaching) continue;
        void this.#request(`${state.shows}.detach`, { transfer });
      }
      if (attempt.followsDevices) void this.#request("devices.unwatch", {});
    }
    if (attempt?.dictation) {
      this.#cancelDictation(attempt, attempt.dictation);
      attempt.dictation = undefined;
    }
    for (const upload of this.#uploads.values()) upload.abort();
    this.#uploads.clear();
  }

  #cancelDictation(attempt: Attempt, dictation: string) {
    void attempt.client.call("dictation.cancel", { dictation }).catch(() => {});
  }

  get retryGeneration(): number {
    return this.#retryGeneration;
  }

  canRetry(kind: AttemptKind): boolean {
    return !this.#attempt || (kind === "person" && pendingBackground(this.#attempt));
  }

  /** Resets the back-off. A person can replace an unfinished background attempt. */
  retry(kind: AttemptKind = "background"): void {
    if (!this.#started || this.#closed || !this.canRetry(kind)) return;
    this.#failures = 0;
    clearTimeout(this.#wait);
    this.#wait = undefined;
    if (kind === "person") {
      this.#silent = 0;
      this.#wake();
    }
    if (this.#attempt) return this.#beginAgain(this.#attempt, kind);
    this.#connect(kind);
  }

  /**
    Asks an open connection for a sign of life and replaces it when none comes. A connection that
    waits for its next attempt makes it now, or as soon as `checkGapMs` allows. One that waits for
    something else than the network keeps waiting. `fresh` says that the network may be another one
    since the last failures, so the waits begin again at the shortest. With `ways`, a fresh check
    also begins again where another way may lead there now.
  */
  check(fresh: boolean, ways?: SeveralWays): void {
    if (!this.#started || this.#closed) return;
    if (fresh) this.#failures = 0;
    const attempt = this.#attempt;
    if (fresh && ways) {
      if (attempt && pendingBackground(attempt)) return this.#beginAgain(attempt);
      if (!attempt && this.#state.state === "needs-person" && !this.#state.pairingEnded)
        return this.retry();
    }
    if (attempt)
      return this.#checkOpen(attempt, fresh, ways?.isLeft ? leftNetworkMs : checkTimeoutMs);
    const isOff = this.#state.state === "unavailable" && this.#state.isOffline;
    if ((this.#wait === undefined && !isOff) || waitsForChange.has(this.#state.state)) return;
    const pause = this.#triedAt + checkGapMs - Date.now();
    if (pause > 0)
      return this.#wait === undefined ? this.#schedule(pause) : this.#shortenWait(pause);
    clearTimeout(this.#wait);
    this.#wait = undefined;
    this.#connect();
  }

  /** Drops an attempt that did not connect yet for a new one. */
  #beginAgain(attempt: Attempt, kind = attempt.kind): void {
    this.#attempt = undefined;
    const error = "connection_failed";
    attempt.step.end({ error });
    attempt.connecting.end({ error });
    attempt.client.close();
    this.#connect(kind);
  }

  #shortenWait(ms: number): void {
    if (Date.now() + ms < this.#waitEndsAt) this.#schedule(ms);
  }

  #checkOpen(attempt: Attempt, fresh: boolean, answerMs: number): void {
    if (attempt.connection === undefined || attempt.checking) return;
    const now = Date.now();
    if (!fresh && now - attempt.checkedAt < checkGapMs) return;
    attempt.checking = true;
    attempt.checkedAt = now;
    let { received } = attempt;
    const timer = setInterval(() => {
      if (attempt.received !== received) {
        received = attempt.received;
        return;
      }
      answered();
      if (this.#attempt !== attempt) return;
      this.#log("the connection does not answer, so the app connects again");
      this.#failures = 0;
      attempt.isDead = true;
      attempt.client.close();
    }, answerMs);
    const answered = () => {
      clearInterval(timer);
      attempt.checking = false;
    };
    attempt.client.call("ping", {}).then(answered, answered);
  }

  /** The page has passed this many more events to its listeners. */
  acknowledge(count: unknown): void {
    if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 1) return;
    for (const size of this.#unacked.splice(0, count)) this.#unackedBytes -= size;
  }

  /**
    A method not in the table and params that fail its schema are answered here, and nothing is
    sent. `options` may hold `timeoutMs`, read by `requestTimeout`.
  */
  async request(method: unknown, params: unknown, options?: unknown): Promise<RequestOutcome> {
    if (method === "directory.subscribe") {
      const parsed = methods[method].params.safeParse(params === undefined ? {} : params);
      if (parsed.success && (this.directory.watching || !parsed.data.cursor))
        return this.directory.page();
      const reply = await this.#request(method, params, options);
      this.directory.heard(reply);
      return reply;
    }
    if (method === "agents.list" && this.#attempt) {
      const listed = this.#attempt.browser.listing();
      const outcome = await this.#request(method, params, options);
      if (outcome.outcome === "result") listed((outcome.result as Result<"agents.list">).agents);
      return outcome;
    }
    return this.#request(method, params, options);
  }

  async #request(method: unknown, params: unknown, options?: unknown): Promise<RequestOutcome> {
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
    if (
      method === "settings.update" &&
      Object.hasOwn(parsed.data as object, "allowPortForwardStreams") &&
      (this.liveConnection !== connection || this.directory.allowPortForwardStreams === undefined)
    ) {
      return {
        outcome: "error",
        machine,
        code: "invalid_params",
        message: "The port forwarding setting is unavailable.",
      };
    }
    if (
      (method.startsWith("terminals.") ||
        method.startsWith("devices.") ||
        method.startsWith("phones.")) &&
      options &&
      typeof options === "object" &&
      "connection" in options &&
      options.connection !== connection
    ) {
      return { outcome: "failure", machine, reason: "connection_lost" };
    }
    const transfer = (parsed.data as { transfer?: number }).transfer;
    let reservation = transfer === undefined ? undefined : attempt.transfers.get(transfer);
    if (method === "devices.unwatch") attempt.followsDevices = false;
    if (method === "devices.list" && (parsed.data as Params<"devices.list">).watch)
      attempt.followsDevices = true;
    const [shows, action] = shownBy(method);
    if (action === "attach" && transfer !== undefined) {
      if (reservation)
        return {
          outcome: "error",
          machine,
          code: "invalid_params",
          message: "That transfer is still in use.",
        };
      reservation = { shows, detaching: false };
      attempt.transfers.set(transfer, reservation);
    } else if (action === "detach" && reservation) {
      reservation.detaching = true;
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
        if (
          transfer !== undefined &&
          reservation &&
          reservation === attempt.transfers.get(transfer) &&
          ((action === "detach" && outcome.outcome === "result") ||
            (action === "attach" &&
              !reservation.detaching &&
              outcome.outcome === "error" &&
              outcome.code !== "invalid_result"))
        ) {
          attempt.transfers.delete(transfer);
        } else if (action === "detach" && reservation && outcome.outcome === "error") {
          reservation.detaching = false;
        }
        clearTimeout(timer);
        if (timedOut) attempt.timedOutRequests--;
        else resolve(outcome);
      };
      if (method === "dictation.begin") {
        const generation = this.#pageGeneration;
        const params = parsed.data as Params<"dictation.begin">;
        attempt.client.call("dictation.begin", params).then(
          (result) => {
            const { dictation } = result;
            if (timedOut || generation !== this.#pageGeneration || attempt !== this.#attempt) {
              if (attempt === this.#attempt && attempt.lastEnded !== dictation)
                this.#cancelDictation(attempt, dictation);
              settle({ outcome: "failure", machine, reason: "connection_lost" });
              return;
            }
            if (attempt.lastEnded !== dictation) attempt.dictation = dictation;
            settle({ outcome: "result", connection, machine, result });
          },
          (error: unknown) => settle(callOutcome(error, machine)),
        );
        return;
      }
      const signal =
        method.startsWith("mcp.signIn") &&
        options &&
        typeof options === "object" &&
        "signal" in options &&
        options.signal instanceof AbortSignal
          ? options.signal
          : undefined;
      const trace = (options as { trace?: unknown } | undefined)?.trace;
      const call = attempt.client.call(method as MethodName, parsed.data as Params<MethodName>, {
        signal,
        ...(readTrace(trace) && { trace: trace as string }),
      });
      call.then(
        (result) => settle({ outcome: "result", connection, machine, result }),
        (error: unknown) => settle(callOutcome(error, machine)),
      );
    });
  }

  async upload(
    params: unknown,
    bytes: unknown,
    id: unknown,
    requestedMachine: unknown,
  ): Promise<RequestOutcome> {
    const machine = this.#machine;
    const attempt = this.#attempt;
    const connection = attempt?.connection;
    if (
      requestedMachine !== machine ||
      !attempt ||
      connection === undefined ||
      attempt.client.end
    ) {
      return { outcome: "failure", machine, reason: "not_connected" };
    }
    const read =
      typeof bytes === "function"
        ? (bytes as (offset: number, length: number) => Promise<Uint8Array>)
        : undefined;
    const parsed = uploadParams.safeParse(params);
    if (
      !parsed.success ||
      parsed.data.size > uploadLimit(parsed.data, attempt.client.features) ||
      (!read && (!isArrayBuffer(bytes) || bytes.byteLength !== parsed.data.size)) ||
      typeof id !== "number" ||
      !Number.isSafeInteger(id) ||
      this.#uploads.has(id)
    ) {
      return { outcome: "error", machine, code: "invalid_params", message: "Invalid upload." };
    }
    if (this.#uploads.size >= maxConnectionUploads) {
      return {
        outcome: "error",
        machine,
        code: "too_many_uploads",
        message: "Too many uploads at once. Try again when one finishes.",
      };
    }
    const upload = new AbortController();
    this.#uploads.set(id, upload);
    const timer = setTimeout(() => upload.abort("timeout"), uploadTimeLimitMs);
    try {
      const result = await attempt.client.upload(
        read
          ? { ...parsed.data, read }
          : { ...parsed.data, bytes: new Uint8Array(bytes as ArrayBuffer) },
        { signal: upload.signal },
      );
      return { outcome: "result", machine, connection, result };
    } catch (error) {
      if (!upload.signal.aborted) return callOutcome(error, machine);
      return {
        outcome: "failure",
        machine,
        reason: error === "timeout" ? "timeout" : "connection_lost",
      };
    } finally {
      clearTimeout(timer);
      if (this.#uploads.get(id) === upload) this.#uploads.delete(id);
    }
  }

  /** Sends what the page answers on the transfer of a device that it shows. */
  sendData(transfer: unknown, bytes: unknown, machine: unknown): void {
    const attempt = this.#attempt;
    if (machine !== this.#machine || typeof transfer !== "number") return;
    if (!(bytes instanceof Uint8Array) || bytes.length < 1 || bytes.length > maxAnswerBytes) return;
    const shown = attempt?.transfers.get(transfer);
    if (shown?.shows === "devices" && !shown.detaching) attempt?.client.sendData(transfer, bytes);
  }

  dropUpload(id: unknown, machine: unknown): void {
    if (machine === this.#machine && typeof id === "number") this.#uploads.get(id)?.abort();
  }

  /** Closes the socket at once and makes no further attempt. Waiting requests are dropped. */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#end();
    this.#listeners.clear();
    this.#computerListeners.clear();
    this.#page = undefined;
  }

  #end(): void {
    this.#retryGeneration++;
    this.directory.reset();
    clearTimeout(this.#wait);
    this.#wait = undefined;
    const attempt = this.#attempt;
    this.#attempt = undefined;
    attempt?.client.close();
    this.#options.forgetSignIn?.();
  }

  async #checkVisual(
    { client }: Attempt,
    draw: DrawVisual,
    { session, page, ...wanted }: VisualCheckParams,
    signal: AbortSignal,
  ): Promise<VisualCheckResult> {
    const { html } = await client.call("pages.read", { session, page }, { signal });
    return draw(html, wanted, signal);
  }

  #connect(kind: AttemptKind = "background"): void {
    if (this.#closed || this.#attempt) return;
    this.#retryGeneration++;
    this.#triedAt = Date.now();
    if (this.#starting && startEnds.has(this.#state.state)) this.#setState(this.#connecting());
    const browser = new BrowserShares();
    const connecting = this.#record.start("app_connect");
    const draw = this.#options.drawVisual;
    const openBrowser = this.#options.openBrowser;
    const attempt: Attempt = {
      kind,
      browser,
      connecting,
      step: this.#record.start("app_step", { of: connecting, step: "attach" }),
      transfers: new Map(),
      timedOut: false,
      timedOutRequests: 0,
      received: 0,
      checking: false,
      checkedAt: 0,
      client: new ClientConnection({
        app: this.#options.app,
        browserRead: browser.read,
        browserAct: browser.act,
        browserScreenshot: openBrowser && browser.screenshot,
        browserOpen: openBrowser && {
          open: async (params, signal) => {
            if (this.directory.session(params.session) === "unknown") {
              this.directory.watch();
              await this.directory.subscribe();
            }
            signal.throwIfAborted();
            const agent = this.directory.agent(params.session);
            const connection = this.liveConnection;
            if (!agent || this.#attempt !== attempt || connection === undefined)
              throw new BrowserReadError();
            return openBrowser(this.#machine, connection, agent, params, signal);
          },
          release: browser.release,
        },
        browserFilm: browser.film,
        browserPreview: true,
        grownItems: true,
        visualCheck: draw && ((params, signal) => this.#checkVisual(attempt, draw, params, signal)),
        portForwardStreams: { schedule: (work) => setImmediate(work) },
        write: (bytes) => attempt.carrier?.write(bytes),
        unsentBytes: () => attempt.carrier!.unsentBytes(),
        close: () => attempt.carrier?.close(),
        onData: (transfer, bytes) => {
          const { connection } = attempt;
          if (this.#attempt !== attempt || connection === undefined || !this.#page) return;
          if (attempt.transfers.get(transfer)?.detaching) return;
          this.#forward(
            attempt,
            this.#page,
            {
              kind: "data",
              machine: this.#machine,
              connection,
              transfer,
              bytes: Uint8Array.from(bytes),
            },
            bytes.byteLength,
          );
        },
        onEvent: (event) => this.#onEvent(attempt, event),
        onUnreadableEvent: (name, problem) => this.#onUnreadableEvent(attempt, name, problem),
        onUnreadableEntities: (count) => this.#onUnreadableEntities(attempt, count),
        onEnd: (end) => this.#onEnd(attempt, end),
      }),
    };
    this.#attempt = attempt;
    attempt.client.ready.then(
      (hello) => {
        const server = attempt.carrier?.server;
        if (server === undefined) this.#onReady(attempt, hello);
        else void this.#meet(attempt, hello, server);
      },
      () => {},
    );
    attempt.carrier = this.#options.openCarrier(
      {
        connected: () => {
          if (this.#attempt !== attempt) return;
          attempt.step.end();
          attempt.step = this.#record.start("app_step", { of: connecting, step: "hello" });
          attempt.helloTimer = setTimeout(() => {
            attempt.timedOut = true;
            attempt.client.close();
          }, helloTimeoutMs);
          attempt.client.open();
        },
        failed: (failure) => {
          if (this.#attempt !== attempt) return;
          this.#attempt = undefined;
          const state = connectFailureState(failure, this.#socket, this.#connectedBefore);
          this.#failed(attempt, this.#judge(state, failure.isSilent === true));
        },
        data: (bytes) => {
          attempt.received++;
          attempt.client.receive(bytes);
        },
        closed: () => attempt.client.streamClosed(),
        drained: () => attempt.client.drained(),
        exited: () => {
          if (this.#attempt === attempt && attempt.connection !== undefined)
            this.#publish(this.pageState);
        },
      },
      kind,
    );
  }

  /** Connects only when the server is the one that has to be at a learned address. */
  async #meet(attempt: Attempt, hello: Hello, server: string): Promise<void> {
    if (this.#attempt !== attempt) return;
    const entities = await attempt.client.call("directory.subscribe", {}).then(
      (told) => told.entities,
      () => [],
    );
    if (this.#attempt !== attempt || attempt.client.end) return;
    if (entities.some((one) => one.kind === "machine" && one.data.serverId === server))
      return this.#onReady(attempt, hello);
    this.#log("another server answered there, so the app tries the other ways");
    clearTimeout(attempt.helloTimer);
    attempt.carrier?.refuse?.();
    this.#beginAgain(attempt);
  }

  #onReady(attempt: Attempt, hello: Hello): void {
    if (this.#attempt !== attempt || attempt.client.end || attempt.carrier?.live === false) return;
    clearTimeout(attempt.helloTimer);
    const connection = this.#nextConnection();
    this.pageReset();
    attempt.connection = connection;
    this.#retryGeneration++;
    this.directory.reset(connection);
    if (this.#options.jobsChanged) void this.#watchJobs(attempt);
    this.#connectedBefore = true;
    this.forgetStart();
    attempt.stableTimer = setTimeout(() => {
      this.#failures = 0;
    }, this.#backoff.stableMs);
    this.#setState({
      state: "connected",
      connection,
      server: { name: hello.app.name, version: hello.app.version },
      protocol: hello.protocol,
      features: [...attempt.client.features],
      ...(this.portForwardStreams && { forwardByServer: true }),
      ...(hello.now !== undefined && { clockAhead: hello.now - Date.now() }),
      ...(attempt.carrier?.isThroughHub && { throughHub: true }),
    });
    attempt.step.end();
    attempt.connecting.end({ throughHub: attempt.carrier?.isThroughHub === true });
    void this.#record.handOver(async (params) => {
      if (!attempt.client.features.includes(recordFeature)) return false;
      const outcome = await this.#request("record.add", params);
      return outcome.outcome !== "failure" || outcome.reason === "timeout";
    });
  }

  #onEnd(attempt: Attempt, end: ConnectionEnd): void {
    clearTimeout(attempt.helloTimer);
    clearTimeout(attempt.stableTimer);
    if (this.#attempt !== attempt) return;
    this.#attempt = undefined;
    this.directory.reset();
    if (attempt.connection === undefined) {
      this.#failed(
        attempt,
        endBeforeHelloState(
          end,
          attempt.timedOut,
          this.#connectedBefore,
          this.#options.noHelloMessage?.(),
        ),
      );
      return;
    }
    this.#silent = 0;
    this.#restartLimit = Date.now() + restartLimitMs;
    this.#wake();
    if (end.kind === "bye" && end.bye.reason === byeReason.pairingEnded) {
      this.#setState({
        state: "needs-person",
        reason: "auth",
        pairingEnded: true,
        message:
          "Pair again to restore access. Your saved connection and local data are still here.",
      });
      return;
    }
    if (end.kind === "bye" && end.bye.reason === byeReason.stopping) {
      this.#failures = 0;
      if (this.#starting) return this.#awaitStart();
      this.#setState({ state: "not-running", connectedBefore: true });
    } else this.#publish(this.pageState);
    if (attempt.isDead) return this.#schedule(0);
    this.#scheduleBackoff();
  }

  #judge(state: StateBody, isSilent: boolean): StateBody {
    this.#silent = isSilent ? this.#silent + 1 : 0;
    if (state.state !== "unavailable" || this.#silent < silentAttempts) return state;
    if (this.#starting || Date.now() < this.#restartLimit) return state;
    return { ...state, connectedBefore: false, isOffline: true };
  }

  #awaitStart(): void {
    this.#setState(this.#connecting());
    this.#schedule(startRetryMs);
  }

  #failed(attempt: Attempt, next: StateBody): void {
    const error = connectError(next, attempt.timedOut);
    attempt.step.end({ error });
    attempt.connecting.end({ error, throughHub: attempt.carrier?.isThroughHub === true });
    if (next.state === "not-running" && this.#starting) return this.#awaitStart();
    if (next.state === "not-installed" && this.#options.startsServer) this.forgetStart();
    this.#failedAttempts++;
    const before = this.#state;
    this.#setState(next);
    if (this.#state === before) this.#tell();
    switch (next.state) {
      case "incompatible":
        this.#schedule(this.#backoff.longestWaitMs);
        break;
      case "needs-person":
        if (next.reason === "host-key-changed" && attempt.carrier?.hasOthers)
          this.#schedule(this.#backoff.longestWaitMs);
        break;
      case "not-installed":
        this.#schedule(notInstalledRecheckMs);
        break;
      case "unavailable":
        if (!next.isOffline) this.#scheduleBackoff();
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
    this.#waitEndsAt = Date.now() + ms;
    this.#wait = setTimeout(() => {
      this.#wait = undefined;
      this.#connect();
    }, ms);
  }

  #onUnreadableEvent(attempt: Attempt, name: KnownEvent["name"], problem: string): void {
    if (this.#attempt !== attempt) return;
    this.#log(`Dropped an event this app cannot read: ${problem}`);
    if (name === "directory.changed") this.directory.recheck();
    this.#dropped(attempt);
  }

  #onUnreadableEntities(attempt: Attempt, count: number): void {
    if (this.#attempt !== attempt) return;
    this.#log(
      `Left out ${count} directory ${count === 1 ? "entity" : "entities"} this app cannot read`,
    );
    this.#dropped(attempt);
  }

  #dropped(attempt: Attempt): void {
    const state = this.#state;
    if (state.state !== "connected" || state.connection !== attempt.connection || state.dropped)
      return;
    this.#setState({ ...state, dropped: true });
  }

  #onEvent(attempt: Attempt, event: KnownEvent): void {
    const connection = attempt.connection;
    const page = this.#page;
    if (this.#attempt !== attempt || connection === undefined) return;
    if (event.name === "directory.changed") this.directory.change(event.data);
    if (event.name === "computers.changed")
      for (const listener of this.#computerListeners) listener(event.data.computer);
    if (event.name === "phones.changed")
      for (const listener of this.#phoneListeners) listener(event.data.phones.length);
    if (
      attempt.jobs &&
      (event.name === "terminals.changed" || event.name === "terminals.removed")
    ) {
      const terminal = event.data.terminal;
      const id = typeof terminal === "string" ? terminal : terminal.id;
      attempt.beforeList?.add(id);
      if (typeof terminal !== "string" && runningJob(terminal)) attempt.jobs.add(id);
      else attempt.jobs.delete(id);
      this.#options.jobsChanged?.();
    }
    if (!page) return;
    if (event.name === "devices.ended") attempt.transfers.delete(event.data.transfer);
    if (event.name === "terminals.resync" && attempt.transfers.get(event.data.transfer)?.detaching)
      return;
    if (event.name === "dictation.ended") {
      attempt.lastEnded = event.data.dictation;
      if (attempt.dictation === event.data.dictation) attempt.dictation = undefined;
    }
    const forwarded: ServerEvent = {
      machine: this.#machine,
      connection,
      name: event.name,
      data: event.data,
    };
    this.#forward(attempt, page, forwarded, encoder.encode(JSON.stringify(forwarded)).length);
  }

  #forward(attempt: Attempt, page: PageSink, forwarded: ServerEvent, size: number) {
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
    this.#publish(next);
  }

  #publish(next: ConnectionState) {
    this.#page?.state(next);
    this.#tell(next);
  }

  #tell(state = this.#state) {
    for (const listener of this.#listeners) listener(state);
  }

  #log(line: string): void {
    const who = this.#machine === localMachine ? "" : ` ${this.#machine}`;
    this.#options.log?.(`Server connection${who}: ${line}`);
  }
}

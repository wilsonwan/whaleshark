import { validReport, type SetupReport } from "../machines/setup-report";
import {
  eventDataSchema,
  isMethodName,
  methods,
  maxFileBytes,
  maxDataBytes,
  transferSchema,
  type KnownEvent,
  type MethodName,
  type MethodSpec,
  type Params,
  type Result,
} from "@whaleshark/protocol";

/*
  The `server` part of the desktop interface: the only way the page reaches the server. The
  main process owns the socket. Everything that comes back through the bridge is checked here,
  against the protocol package's schemas and the page's own, and anything malformed is a
  failure, never data.
*/

export interface ServerApp {
  name: string;
  version: string;
}

export type NeedsPersonReason = "auth" | "host-key-unknown" | "host-key-changed";

/**
  The main process's connection state. `socket` is the address for people, and `machine` is
  "local" or the id of a saved connection.
*/
export type ServerState = (
  | { state: "connecting" }
  | {
      state: "connected";
      connection: number;
      server: ServerApp;
      protocol: number;
      features: string[];
    }
  | { state: "not-running"; connectedBefore: boolean }
  | { state: "incompatible"; server: ServerApp; serverProtocol: number; appProtocol: number }
  | { state: "unavailable"; message: string; connectedBefore: boolean }
  | { state: "needs-person"; reason: NeedsPersonReason; message: string }
  | { state: "not-installed"; reason: "missing" | "old" }
) & { socket: string; machine: string };

/** The outcome of a request. `invalid` is a reply through the bridge that the page cannot read. */
export type RequestOutcome<M extends MethodName = MethodName> =
  | { outcome: "result"; connection: number; result: Result<M> }
  | { outcome: "error"; code: string; message: string }
  | {
      outcome: "failure";
      reason: "not_connected" | "connection_lost" | "timeout" | "invalid";
    };

/** An event from the server, or one the page could not read. */
export type ServerEventMessage =
  | ({ kind: "event"; connection: number } & KnownEvent)
  | { kind: "invalid" };

export type ServerData = {
  kind: "data";
  machine: string;
  connection: number;
  transfer: number;
  bytes: Uint8Array;
};
export interface RequestOptions {
  connection?: number;
  /**
    How long the main process waits for the reply before it answers `timeout`, in milliseconds,
    from 30 seconds to 10 minutes. 30 seconds when missing or out of that range.
  */
  timeoutMs?: number;
}

export type InstallResult = ({ ok: true; message?: string } | { ok: false; message: string }) & {
  report?: SetupReport;
};

export interface DesktopServer {
  install?: () => Promise<InstallResult>;
  /** The current state. A state the page cannot read comes back as `unavailable`. */
  getState(): Promise<ServerState>;
  request<M extends MethodName>(
    method: M,
    params: Params<M>,
    options?: RequestOptions,
  ): Promise<RequestOutcome<M>>;
  upload(
    params: Omit<Params<"attachments.upload">, "transfer">,
    bytes: Uint8Array,
    signal: AbortSignal,
  ): Promise<RequestOutcome<"attachments.upload">>;
  /** Asks for an attempt now. */
  retry(): void;
  /** Calls the listener with each change of state. Returns an unsubscribe. */
  onStateChange(listener: (state: ServerState) => void): () => void;
  onData?(listener: (data: ServerData | { kind: "invalid" }) => void): () => void;
  /** Calls the listener with each event. Returns an unsubscribe. */
  onEvent(listener: (event: ServerEventMessage) => void): () => void;
}

export const localMachine = "local";

/** The state that stands for one the page could not read. */
export const unreadableState: ServerState = {
  state: "unavailable",
  message: "The desktop app reported a connection state that this page cannot read",
  connectedBefore: false,
  socket: "",
  machine: localMachine,
};

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

const isText = (value: unknown): value is string => typeof value === "string";
const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";
const isInteger = (value: unknown): value is number => Number.isSafeInteger(value);
const isCount = (value: unknown): value is number => isInteger(value) && value >= 1;

function readApp(value: unknown): ServerApp | undefined {
  const app = record(value);
  return app && isText(app.name) && isText(app.version)
    ? { name: app.name, version: app.version }
    : undefined;
}

function machineOf(value: unknown): string | undefined {
  const message = record(value);
  if (!message) return undefined;
  if (message.machine === undefined) return localMachine;
  return isText(message.machine) ? message.machine : undefined;
}

const needsPersonReasons: readonly unknown[] = ["auth", "host-key-unknown", "host-key-changed"];
const notInstalledReasons: readonly unknown[] = ["missing", "old"];

/** Reads a state from the bridge. Undefined when it is malformed. */
export function readState(value: unknown): ServerState | undefined {
  const state = record(value);
  const machine = machineOf(value);
  if (!state || !isText(state.socket) || machine === undefined) return undefined;
  const { socket } = state;
  switch (state.state) {
    case "connecting":
      return { state: "connecting", socket, machine };
    case "connected": {
      const server = readApp(state.server);
      const { features } = state;
      if (
        !server ||
        !isCount(state.connection) ||
        !isInteger(state.protocol) ||
        !Array.isArray(features) ||
        !features.every(isText)
      ) {
        return undefined;
      }
      return {
        state: "connected",
        connection: state.connection,
        server,
        protocol: state.protocol,
        features: [...features],
        socket,
        machine,
      };
    }
    case "not-running":
      return isBoolean(state.connectedBefore)
        ? { state: "not-running", connectedBefore: state.connectedBefore, socket, machine }
        : undefined;
    case "incompatible": {
      const server = readApp(state.server);
      if (!server || !isInteger(state.serverProtocol) || !isInteger(state.appProtocol)) {
        return undefined;
      }
      return {
        state: "incompatible",
        server,
        serverProtocol: state.serverProtocol,
        appProtocol: state.appProtocol,
        socket,
        machine,
      };
    }
    case "unavailable":
      return isText(state.message) && isBoolean(state.connectedBefore)
        ? {
            state: "unavailable",
            message: state.message,
            connectedBefore: state.connectedBefore,
            socket,
            machine,
          }
        : undefined;
    case "needs-person":
      return isText(state.message) && needsPersonReasons.includes(state.reason)
        ? {
            state: "needs-person",
            reason: state.reason as NeedsPersonReason,
            message: state.message,
            socket,
            machine,
          }
        : undefined;
    case "not-installed":
      return notInstalledReasons.includes(state.reason)
        ? {
            state: "not-installed",
            reason: state.reason as "missing" | "old",
            socket,
            machine,
          }
        : undefined;
    default:
      return undefined;
  }
}

/** Default limit in code points for server error messages and codes. */
export const maxErrorTextLength = 2000;

const boundText = (text: string, limit = maxErrorTextLength) =>
  Array.from(text).slice(0, limit).join("");

const failureReasons = new Set(["not_connected", "connection_lost", "timeout"]);
const invalidOutcome = { outcome: "failure", reason: "invalid" } as const;

/** Reads the outcome of a request for a method, checking a result against the method's schema. */
export function readOutcome<M extends MethodName>(method: M, value: unknown): RequestOutcome<M> {
  const outcome = record(value);
  if (!outcome || machineOf(value) === undefined) return invalidOutcome;
  switch (outcome.outcome) {
    case "result": {
      const spec: MethodSpec = methods[method];
      const result = spec.result.safeParse(outcome.result);
      if (!isCount(outcome.connection) || !result.success) return invalidOutcome;
      return {
        outcome: "result",
        connection: outcome.connection,
        result: result.data as Result<M>,
      };
    }
    case "error":
      return isText(outcome.code) && isText(outcome.message)
        ? {
            outcome: "error",
            code: boundText(outcome.code),
            message: boundText(
              outcome.message,
              method.startsWith("pullRequests.") || method === "forge.account"
                ? 4000
                : maxErrorTextLength,
            ),
          }
        : invalidOutcome;
    case "failure":
      return isText(outcome.reason) && failureReasons.has(outcome.reason)
        ? {
            outcome: "failure",
            reason: outcome.reason as "not_connected" | "connection_lost" | "timeout",
          }
        : invalidOutcome;
    default:
      return invalidOutcome;
  }
}

/**
  Reads an event from the bridge, checking its data against the protocol's event table.
  Undefined for an event of a name the page does not know, which is ignored.
*/
export function readEvent(value: unknown): ServerEventMessage | undefined {
  const event = record(value);
  if (
    !event ||
    machineOf(value) === undefined ||
    !isCount(event.connection) ||
    !isText(event.name)
  ) {
    return { kind: "invalid" };
  }
  const schema = eventDataSchema(event.name);
  if (!schema) return undefined;
  const data = schema.safeParse(event.data);
  if (!data.success) return { kind: "invalid" };
  return {
    kind: "event",
    connection: event.connection,
    name: event.name,
    data: data.data,
  } as ServerEventMessage;
}

const serverMethods = [
  "getState",
  "request",
  "upload",
  "dropUpload",
  "retry",
  "onStateChange",
  "onEvent",
] as const;

/**
  Reads the `server` part the preload exposes. Undefined when it is missing or malformed.

  The chosen machine is that of the newest state. An event from another machine is dropped, and a
  reply from another machine is a lost connection.
*/
export function readServer(value: unknown, canInstall = false): DesktopServer | undefined {
  const source = record(value);
  if (!source) return undefined;
  const raw: Record<string, (...args: unknown[]) => unknown> = {};
  for (const name of serverMethods) {
    const method = source[name];
    if (typeof method !== "function") return undefined;
    raw[name] = method as (...args: unknown[]) => unknown;
  }
  const subscribe = (name: "onStateChange" | "onEvent", forward: (value: unknown) => void) => {
    let unsubscribe: unknown;
    try {
      unsubscribe = raw[name]!(forward);
    } catch {
      return () => {};
    }
    return () => {
      if (typeof unsubscribe === "function") unsubscribe();
    };
  };
  let chosen: string | undefined;
  let streamed = false;
  let nextUpload = 0;
  let selection = 0;
  const choose = (machine: string) => {
    if (machine !== chosen) selection++;
    chosen = machine;
  };
  const stateListeners = new Set<(state: ServerState) => void>();
  const stateOf = (value: unknown): ServerState =>
    readState(value) ?? {
      ...unreadableState,
      machine: machineOf(value) ?? chosen ?? localMachine,
    };
  subscribe("onStateChange", (value) => {
    streamed = true;
    const state = stateOf(value);
    choose(state.machine);
    for (const listener of stateListeners) listener(state);
  });
  const fromChosen = (message: unknown) => {
    const machine = machineOf(message);
    return machine === undefined || chosen === undefined || machine === chosen;
  };
  const install = canInstall && source.install;
  return {
    ...(typeof install === "function"
      ? {
          install: async (): Promise<InstallResult> => {
            try {
              const result = record(await install());
              if (
                result?.ok === true ||
                (result?.ok === false && typeof result.message === "string")
              ) {
                const checked = validReport(result.report) ? { report: result.report } : {};
                return typeof result.message === "string"
                  ? { ok: result.ok, message: result.message.slice(0, 4000), ...checked }
                  : { ok: true, ...checked };
              }
            } catch {
              return { ok: false, message: "Could not contact the installer." };
            }
            return { ok: false, message: "Could not read the installer’s reply." };
          },
        }
      : {}),
    getState: async () => {
      try {
        const state = stateOf(await raw.getState!());
        if (!streamed) choose(state.machine);
        return state;
      } catch {
        return { ...unreadableState, machine: chosen ?? localMachine };
      }
    },
    request: async (method, params, options) => {
      if (method === "pages.read" || !isMethodName(method)) return invalidOutcome;
      try {
        const reply = await raw.request!(method, params, options, chosen);
        if (!fromChosen(reply)) return { outcome: "failure", reason: "connection_lost" };
        return readOutcome(method, reply);
      } catch {
        return invalidOutcome;
      }
    },
    upload: async (params, bytes, signal) => {
      const machine = chosen;
      if (machine === undefined) return { outcome: "failure", reason: "not_connected" };
      if (bytes.byteLength > maxFileBytes || bytes.byteLength !== params.size)
        return invalidOutcome;
      const lost = { outcome: "failure", reason: "connection_lost" } as const;
      if (signal.aborted) return lost;
      const id = ++nextUpload;
      const started = selection;
      const drop = () => raw.dropUpload!(id, machine);
      signal.addEventListener("abort", drop, { once: true });
      try {
        const buffer =
          bytes.byteLength === bytes.buffer.byteLength
            ? bytes.buffer
            : Uint8Array.from(bytes).buffer;
        const reply = await raw.upload!(params, buffer, id, machine);
        if (signal.aborted || started !== selection || !fromChosen(reply)) return lost;
        return readOutcome("attachments.upload", reply);
      } catch {
        return invalidOutcome;
      } finally {
        signal.removeEventListener("abort", drop);
      }
    },
    retry: () => {
      raw.retry!();
    },
    onStateChange: (listener) => {
      stateListeners.add(listener);
      return () => {
        stateListeners.delete(listener);
      };
    },
    onData: (listener) =>
      subscribe("onEvent", (value) => {
        const data = record(value);
        if (data?.kind !== "data" || (isText(data.machine) && data.machine !== chosen)) return;
        const { machine, connection, transfer, bytes } = data;
        if (
          !isText(machine) ||
          !isCount(connection) ||
          !isInteger(transfer) ||
          !transferSchema.safeParse(transfer).success ||
          !(bytes instanceof Uint8Array) ||
          bytes.byteLength < 1 ||
          bytes.byteLength > maxDataBytes
        ) {
          listener({ kind: "invalid" });
          return;
        }
        listener({ kind: "data", machine, connection, transfer, bytes });
      }),
    onEvent: (listener) =>
      subscribe("onEvent", (value) => {
        if (!fromChosen(value) || record(value)?.kind === "data") return;
        const event = readEvent(value);
        if (event) listener(event);
      }),
  };
}

import { callable } from "./callable";
import { maxEntries } from "../machines/fields";
import type { DesktopMachines, MachineSummary } from "../machines/interface";
import { validReport, type SetupReport } from "../machines/setup-report";
import {
  agentSettingsAccessSchema,
  agentAnswerScopeSchema,
  eventDataSchema,
  isMethodName,
  methods,
  uploadLimit,
  maxDataBytes,
  transferSchema,
  type KnownEvent,
  type MethodName,
  type MethodSpec,
  type Params,
  type Result,
} from "@whaleshark/protocol";

export interface ServerApp {
  name: string;
  version: string;
}

export type NeedsPersonReason = "auth" | "host-key-unknown" | "host-key-changed" | "not-listed";

export const noMachine = { state: "no-machine", machine: null, socket: "" } as const;

const notInstalledReasons = ["missing", "old", "no-linux", "no-systemd"] as const;
export type NotInstalledReason = (typeof notInstalledReasons)[number];

export type ServerState = typeof noMachine | MachineState;
export type MachineState = (
  | { state: "connecting"; starting?: true }
  | {
      state: "connected";
      connection: number;
      server: ServerApp;
      protocol: number;
      features: string[];
      /** How far the server's clock is ahead of this computer's, in milliseconds. */
      clockAhead?: number;
      /** Set once this connection dropped something this app cannot read, as from a newer server. */
      dropped?: true;
      /** The computer did not answer at its address, so the hub leads to it. */
      throughHub?: true;
      forwardByServer?: true;
    }
  | { state: "not-running"; connectedBefore: boolean }
  | { state: "incompatible"; server: ServerApp; serverProtocol: number; appProtocol: number }
  /** `isOffline`: nothing answered several times, so the app stopped trying by itself. */
  | { state: "unavailable"; message: string; connectedBefore: boolean; isOffline?: true }
  | {
      state: "needs-person";
      reason: NeedsPersonReason;
      message: string;
      /** The computer takes no password, only keys, and knows none of this computer's. */
      keysOnly?: true;
      pairingEnded?: true;
    }
  | { state: "not-installed"; reason: NotInstalledReason }
) & { socket: string; machine: string };

/** The outcome of a request. `invalid` is a reply through the bridge that the page cannot read. */
export type RequestOutcome<M extends MethodName = MethodName> =
  | { outcome: "result"; connection: number; result: Result<M> }
  | { outcome: "error"; code: string; message: string }
  | {
      outcome: "failure";
      reason: "not_connected" | "connection_lost" | "timeout" | "invalid";
    };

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
  /** The work this request is a part of, as a `traceparent`. */
  trace?: string;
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
    bytes: Uint8Array | File,
    signal: AbortSignal,
  ): Promise<RequestOutcome<"attachments.upload">>;
  retry(): void;
  /** Calls the listener with each change of state. Returns an unsubscribe. */
  onStateChange(listener: (state: ServerState) => void): () => void;
  onData?(listener: (data: DataMessage) => void): () => void;
  /** Answers on a transfer that this page opened. Does nothing once the connection is another. */
  sendData?(transfer: number, bytes: Uint8Array, connection: number): void;
  /** Calls the listener with each event. Returns an unsubscribe. */
  onEvent(listener: (event: ServerEventMessage) => void): () => void;
}

export const localMachine = "local";

export const unreadableState: MachineState = {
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

export function validMachine(value: unknown): value is string {
  return isText(value) && /^(?:local|[0-9a-f]{12})$/.test(value);
}

function machineOf(value: unknown): string | undefined {
  const message = record(value);
  if (!message) return undefined;
  if (message.machine === undefined) return localMachine;
  return validMachine(message.machine) ? message.machine : undefined;
}

const needsPersonReasons: readonly unknown[] = [
  "auth",
  "host-key-unknown",
  "host-key-changed",
  "not-listed",
];

/** Reads a state from the bridge. Undefined when it is malformed. */
export function readState(value: unknown): MachineState | undefined {
  const state = record(value);
  const machine = machineOf(value);
  if (!state || !isText(state.socket) || machine === undefined) return undefined;
  const { socket } = state;
  switch (state.state) {
    case "connecting":
      return {
        state: "connecting",
        ...(state.starting === true ? { starting: true as const } : {}),
        socket,
        machine,
      };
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
        ...(isInteger(state.clockAhead) ? { clockAhead: state.clockAhead } : {}),
        ...(state.dropped === true ? { dropped: true as const } : {}),
        ...(state.forwardByServer === true && { forwardByServer: true as const }),
        ...(state.throughHub === true ? { throughHub: true as const } : {}),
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
            message: boundText(state.message),
            connectedBefore: state.connectedBefore,
            ...(state.isOffline === true && { isOffline: true as const }),
            socket,
            machine,
          }
        : undefined;
    case "needs-person":
      return isText(state.message) && needsPersonReasons.includes(state.reason)
        ? {
            state: "needs-person",
            reason: state.reason as NeedsPersonReason,
            message: boundText(state.message),
            ...(state.keysOnly === true && { keysOnly: true }),
            ...(state.reason === "auth" && state.pairingEnded === true && { pairingEnded: true }),
            socket,
            machine,
          }
        : undefined;
    case "not-installed": {
      const reason = notInstalledReasons.find((known) => known === state.reason);
      return reason
        ? {
            state: "not-installed",
            reason,
            socket,
            machine,
          }
        : undefined;
    }
    default:
      return undefined;
  }
}

/** Default limit in code points for server error messages and codes. */
export const maxErrorTextLength = 2000;

const boundText = (text: string, limit = maxErrorTextLength) =>
  Array.from(text.slice(0, limit * 2))
    .slice(0, limit)
    .join("");

const failureReasons = new Set(["not_connected", "connection_lost", "timeout"]);
const invalidOutcome = { outcome: "failure", reason: "invalid" } as const;

function omitUnknownAccessModes(value: unknown) {
  const directory = record(value);
  if (!Array.isArray(directory?.entities)) return value;
  const entities = directory.entities.map((row: unknown) => {
    const entity = record(row);
    if (entity?.kind !== "settings") return row;
    const data = record(entity.data);
    if (!data) return row;
    const settings = { ...data };
    if (
      typeof settings.agentSettingsAccess === "string" &&
      !agentSettingsAccessSchema.safeParse(settings.agentSettingsAccess).success
    )
      delete settings.agentSettingsAccess;
    if (
      typeof settings.agentAnswerScope === "string" &&
      !agentAnswerScopeSchema.safeParse(settings.agentAnswerScope).success
    )
      delete settings.agentAnswerScope;
    return { ...entity, data: settings };
  });
  return { ...directory, entities };
}

/** Reads the outcome of a request for a method, checking a result against the method's schema. */
export function readOutcome<M extends MethodName>(method: M, value: unknown): RequestOutcome<M> {
  const outcome = record(value);
  if (!outcome || machineOf(value) === undefined) return invalidOutcome;
  switch (outcome.outcome) {
    case "result": {
      const spec: MethodSpec = methods[method];
      const result = spec.result.safeParse(
        method === "directory.subscribe" ? omitUnknownAccessModes(outcome.result) : outcome.result,
      );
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
  const data = schema.safeParse(
    event.name === "directory.changed" ? omitUnknownAccessModes(event.data) : event.data,
  );
  if (!data.success) return { kind: "invalid" };
  return {
    kind: "event",
    connection: event.connection,
    name: event.name,
    data: data.data,
  } as ServerEventMessage;
}

type DataMessage = ServerData | { kind: "invalid" };

function readData(frame: Record<string, unknown>): DataMessage {
  const { machine, connection, bytes } = frame;
  const transfer = transferSchema.safeParse(frame.transfer);
  if (
    !isText(machine) ||
    !isCount(connection) ||
    !transfer.success ||
    !(bytes instanceof Uint8Array) ||
    bytes.byteLength < 1 ||
    bytes.byteLength > maxDataBytes
  )
    return { kind: "invalid" };
  return { kind: "data", machine, connection, transfer: transfer.data, bytes };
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

const lost = { outcome: "failure", reason: "connection_lost" } as const;
const offline = { outcome: "failure", reason: "not_connected" } as const;

export function unavailableServer(machine: string | null): DesktopServer {
  return {
    getState: async () =>
      machine === null
        ? noMachine
        : { ...unreadableState, machine: validMachine(machine) ? machine : "" },
    request: async () => offline,
    upload: async () => offline,
    onStateChange: () => () => {},
    onEvent: () => () => {},
    onData: () => () => {},
    retry: () => {},
  };
}

function listeners<T>() {
  const callbacks = new Set<(value: T) => void>();
  return {
    add: (listener: (value: T) => void) => {
      callbacks.add(listener);
      return () => {
        callbacks.delete(listener);
      };
    },
    send(value: T) {
      for (const listener of callbacks) {
        try {
          listener(value);
        } catch (error) {
          queueMicrotask(() => {
            throw error;
          });
        }
      }
    },
    clear: () => callbacks.clear(),
  };
}

function channels() {
  return {
    states: listeners<ServerState>(),
    events: listeners<ServerEventMessage>(),
    data: listeners<DataMessage>(),
  };
}

interface Link {
  id: string;
  active: boolean;
  route?: number;
  pushed?: boolean;
  state?: ServerState;
  changes: ReturnType<typeof channels>;
  nextUpload: number;
  server?: DesktopServer;
}

export function readServer(value: unknown): DesktopServer | undefined {
  return readServers(value, false)?.server(localMachine);
}

export function readServers(
  value: unknown,
  canInstall: boolean,
  machines?: Pick<DesktopMachines, "list" | "onChange">,
  localServer = true,
) {
  const source = record(value);
  if (!source) return undefined;
  const raw: Record<string, (...args: unknown[]) => unknown> = {};
  for (const name of serverMethods) {
    const method = source[name];
    if (typeof method !== "function") return undefined;
    raw[name] = method as (...args: unknown[]) => unknown;
  }
  const { sendData } = source;
  const install = canInstall && source.install;
  const installer = callable(install)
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
    : {};
  const links = new Map<string, Link>();
  let listed = false;
  const machineOfMessage = (message: unknown) =>
    machines ? record(message)?.machine : machineOf(message);

  function linkFor(id: string): Link {
    const existing = links.get(id);
    if (existing) return existing;
    const link: Link = {
      id,
      active: !machines,
      nextUpload: 0,
      changes: channels(),
    };
    links.set(id, link);
    return link;
  }

  const lists = listeners<MachineSummary[]>();
  let latest: MachineSummary[] | undefined;
  function update(list: MachineSummary[]) {
    latest = list;
    const first = !listed;
    listed = true;
    for (const [id, link] of links) {
      const next = list.find((row) => row.id === id);
      if (next && (first || (link.route === next.route && (!link.active || next.active)))) continue;
      links.delete(id);
      link.active = false;
      link.state = { ...unreadableState, machine: id };
      link.changes.states.send(link.state);
      link.changes.states.clear();
      link.changes.events.clear();
      link.changes.data.clear();
    }
    for (const summary of list) {
      const link = linkFor(summary.id);
      link.active = summary.active;
      link.route = summary.route;
      link.state ??= summary.state;
      if (first && link.pushed) link.changes.states.send(link.state);
    }
    lists.send(list);
  }

  function find(id: string) {
    if (!localServer && id === localMachine) return;
    if (!listed && links.size < maxEntries + Number(localServer)) return linkFor(id);
    return links.get(id);
  }

  if (localServer) {
    linkFor(localMachine);
  }
  machines?.onChange(update);
  const initial = machines?.list().then((list) => {
    if (!listed) update(list);
  });

  raw.onStateChange!((value: unknown) => {
    const id = machines ? record(value)?.machine : localMachine;
    if (!validMachine(id)) return;
    const link = find(id);
    if (!link) return;
    const checked = readState(value);
    const state = checked?.machine === id ? checked : { ...unreadableState, machine: id };
    link.state = state;
    link.pushed = true;
    if (machines && !listed) return;
    link.changes.states.send(state);
  });

  raw.onEvent!((value: unknown) => {
    const id = machines ? record(value)?.machine : localMachine;
    if (!validMachine(id)) return;
    const link = links.get(id);
    if (!link?.active || link.state?.state !== "connected") return;
    const message = record(value);
    const number = message?.connection;
    if (isCount(number) && number !== link.state.connection) return;
    if (message?.kind === "data") {
      if (isText(message.machine) && message.machine !== id) return;
      const data = readData(message);
      link.changes.data.send(data);
      return;
    }
    if (!machines && (machineOf(value) ?? localMachine) !== id) return;
    const event = readEvent(value);
    if (!event) return;
    link.changes.events.send(event);
  });

  function part(link: Link): DesktopServer {
    const changes = link.changes;
    async function send<M extends MethodName>(
      method: M,
      dispatch: (link: Link, connection: number) => unknown,
    ): Promise<RequestOutcome<M>> {
      if (!link.active || link.state?.state !== "connected") return offline;
      const { connection } = link.state;
      let reply: unknown;
      try {
        reply = await dispatch(link, connection);
      } catch {
        reply = undefined;
      }
      if (!link.active || link.state?.state !== "connected" || link.state.connection !== connection)
        return lost;
      const machine = machineOfMessage(reply);
      if (!record(reply) || (machine === undefined && !machines)) return invalidOutcome;
      if (machine !== undefined && !validMachine(machine)) return invalidOutcome;
      if (machine !== link.id) return lost;
      const number = record(reply)?.connection;
      if (isCount(number) && number !== connection) return lost;
      if (machines && !isCount(number)) return invalidOutcome;
      return readOutcome(method, reply);
    }
    return {
      ...(link.id === localMachine ? installer : {}),
      async getState() {
        if (initial && !listed) await initial;
        if (links.get(link.id) !== link) return { ...unreadableState, machine: link.id };
        if (link.pushed && link.state) return link.state;
        const before = link.state;
        let value: unknown;
        try {
          value = await raw.getState!(link.id);
        } catch {
          value = undefined;
        }
        if (before !== link.state) return link.state ?? unreadableState;
        const state = readState(value);
        link.state =
          state && machineOfMessage(value) === link.id
            ? state
            : { ...unreadableState, machine: link.id };
        return link.state;
      },
      request(method, params, options) {
        if (
          method === "browser.announce" ||
          method === "browser.filmEnded" ||
          method === "pages.read" ||
          !isMethodName(method)
        )
          return Promise.resolve(invalidOutcome);
        return send(method, (link, connection) =>
          raw.request!(method, params, options, link.id, connection, undefined),
        );
      },
      upload(params, bytes, signal) {
        const size = "size" in bytes ? bytes.size : bytes.byteLength;
        const features = link.state?.state === "connected" ? link.state.features : [];
        if (size > uploadLimit(params, features) || size !== params.size)
          return Promise.resolve(invalidOutcome);
        return send("attachments.upload", async (link, connection) => {
          const id = ++link.nextUpload;
          const drop = () => raw.dropUpload!(id, link.id, connection);
          if (signal.aborted) return { ...lost, machine: link.id, connection };
          signal.addEventListener("abort", drop, { once: true });
          try {
            const buffer =
              "size" in bytes
                ? (offset: number, length: number) =>
                    bytes.slice(offset, offset + length).arrayBuffer()
                : bytes.byteLength === bytes.buffer.byteLength
                  ? bytes.buffer
                  : Uint8Array.from(bytes).buffer;
            const reply = await raw.upload!(params, buffer, id, link.id, connection, undefined);
            return signal.aborted ? { ...lost, machine: link.id, connection } : reply;
          } finally {
            signal.removeEventListener("abort", drop);
          }
        });
      },
      retry() {
        if (!link.active) return;
        if (!machines) raw.retry!(link.id);
        else if (link.route !== undefined) raw.retry!(link.id, link.route, undefined);
      },
      onStateChange: changes.states.add,
      onEvent: changes.events.add,
      onData: changes.data.add,
      ...(callable(sendData) && {
        sendData(transfer, bytes, connection) {
          const { state } = link;
          if (link.active && state?.state === "connected" && state.connection === connection)
            sendData(transfer, bytes, link.id, connection);
        },
      }),
    };
  }
  return {
    onChange: lists.add,
    list: async () => {
      if (!listed) await initial;
      return latest ?? [];
    },
    server: (id: string) => {
      if (!validMachine(id)) return unavailableServer(id);
      const link = find(id);
      if (!link) return unavailableServer(id);
      return (link.server ??= part(link));
    },
  };
}

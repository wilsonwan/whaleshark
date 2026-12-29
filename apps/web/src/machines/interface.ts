import {
  accessOpeningSchema,
  isMachineIcon,
  listedComputerSchema,
  maxComputerAddresses,
  maxHostKeys,
  methods as protocol,
  serverIdSchema,
  type ListedComputer,
  type MachineIcon,
  type Params,
} from "@whaleshark/protocol";
import { callable } from "../desktop/callable";
import { maxEntries, maxNameCharacters } from "./fields";
import {
  readState,
  unreadableState,
  validMachine,
  type DesktopServer,
  type MachineState,
} from "../desktop/server";
import { withDistinctNames } from "./distinct";
import { textField } from "./setup-report";

export type UpdateStage =
  /** With `asks`, nobody can tell whether something runs there, so the person has to say. */
  | { state: "older"; asks: boolean }
  /** Goes on when the work there is done. With `keepOpen`, only while the app is open. */
  | {
      state: "waiting";
      busy: boolean;
      keepOpen: boolean;
      automatic?: boolean;
      updateId?: string;
      problem?: string;
    }
  | { state: "updating"; keepOpen: boolean; phase?: "preparing" | "restarting" }
  | { state: "failed"; problem: string; asks: boolean };

export interface MachineSummary {
  id: string;
  /** With the address after it when another connection has the same name. */
  name: string;
  /** The last icon its server gave. */
  icon?: MachineIcon;
  /** The id of the server there, and absent for one that has none or is a copy of another. */
  serverId?: string;
  kind: "local" | "ssh";
  /** False after Disconnect, when the app keeps no link. */
  active: boolean;
  route?: number;
  destinationVersion?: number;
  selection?: number;
  state: MachineState;
  activity?: "idle" | "busy" | "unknown";
  /** Where the update of its server stands. Absent when there is none to do. */
  update?: UpdateStage;
  host?: string;
  user?: string;
  port?: number;
  identityFile?: string;
  connectAtStart?: boolean;
  /** It came from the list of the person's computers, and accepts only the host keys it is pinned to. */
  listed?: true;
  /** The person is still adding it, so the server is to be installed there once. */
  adding?: true;
  /** How many attempts to connect ended without a connection, also when the state stayed the same. */
  failedAttempts?: number;
  /** Each way to it, the one of the connection itself first. Absent until more than one is known. */
  ways?: MachineWay[];
}

/** One way to a computer: an address on a local network or in Tailscale, a host by name, or the hub. */
export interface MachineWay {
  kind: "local" | "tailnet" | "named" | "hub";
  /** The host of a `named` way, as the person typed it. */
  name?: string;
  /** Absent for the hub, and while the app does not know where the host leads. */
  address?: string;
  port?: number;
  inUse?: true;
}

export interface MachineEntryInput {
  /** Set to edit a saved connection. */
  id?: string;
  host: string;
  user?: string;
  port?: number;
  identityFile?: string;
  connectAtStart: boolean;
  /** For a computer of the list. One that shows another host key is refused. Older apps ignore it. */
  expected?: Pick<ListedComputer, "name" | "hostKeys">;
}

export const entryFields = ["host", "user", "port", "identityFile"] as const;

export type EntryField = (typeof entryFields)[number];

export type MachineResult =
  | { ok: true; id: string }
  | { ok: false; field?: EntryField; message: string };

export type MachineView = { user: string; hostname: string; port: number } | { error: string };

/** An SSH address with the host keys that this computer is shown there. */
export type Reached = NonNullable<Params<"phones.pair">["reached"]>;

/** How this computer gets to another one, with the host keys that it accepts there already. */
export type TrustedWay = Pick<ListedComputer, "addresses" | "hostKeys">;

export interface DesktopMachines {
  server(id: string): DesktopServer;
  /** This computer first when available, then the saved connections in the order saved. */
  list(): Promise<MachineSummary[]>;
  onChange(listener: (machines: MachineSummary[]) => void): () => void;
  /** A new connection starts immediately. */
  save(entry: MachineEntryInput): Promise<MachineResult>;
  remove(id: string): Promise<MachineResult>;
  connect(id: string): void;
  disconnect(id: string): void;
  retry(id: string): void;
  /** Null shows all machines. */
  choose(id: string | null): void;
  chosen(): Promise<string | null>;
  describe(id: string): Promise<MachineView>;
  /** Where this computer reaches a saved connection, unless another computer is in between. */
  reached(id: string): Promise<Reached | undefined>;
  /**
   * The way to a saved connection, with no address when another computer is in between. It connects
   * to nothing. Absent from older apps.
   */
  trustedWay?(id: string): Promise<TrustedWay | undefined>;
  /** One step of the check of an SSH connection, run on this computer. Absent from older apps. */
  check?(id: string, step: CheckStep): Promise<StepResult>;
  /**
   * What lets this computer in when it is run on a computer that takes keys only, or null when this
   * computer has no key. Absent from older apps.
   */
  keyCommand?(id: string): Promise<string | null | undefined>;
  storeProblem(): Promise<string | null>;
  /** This app's name and the public key it asks for access with. Absent from older apps. */
  device?(): Promise<{ name: string; key: string } | undefined>;
  /** Connects to a computer of the list where this app gets in. Absent from older apps. */
  join?(
    listed: ListedComputer,
    way: JoinWay,
    attempt?: string,
    savedMachine?: string,
  ): Promise<JoinResult>;
  cancelJoin?(id: string, attempt: string): void;
  /**
   * Lets the hub lead to the computers that this app does not reach itself, or ends that with null.
   * Connections that are open stay. Absent from older apps.
   */
  setHubWay?(way: HubWay | null): void;
}

/** A connection to the hub, and the servers of the computers that it leads to while connected. */
export interface HubWay {
  hub: string;
  computers: readonly string[];
}

/**
 * `try`: only where this app knows a host key of the computer already. `let-in`: the person compared
 * the number of a request, and the other device let this app's own key in and confirmed the host keys.
 * `hub`: only the app’s own key, and the hub supplies host keys only on first contact.
 */
export type JoinWay = "try" | "let-in" | "hub";

export type JoinResult =
  | { state: "joined"; id: string }
  | { state: "removed" }
  /** Also when this app does not know the computer yet. Then it connected to nothing. */
  | { state: "no-access" }
  /** Another computer answered at its addresses. */
  | { state: "other-key" }
  | { state: "unreachable"; message?: string }
  | { state: "failed"; message: string };

export const checkSteps = ["ssh", "address", "port"] as const;
export type CheckStep = (typeof checkSteps)[number];

/** `detail` and `advice` are for a person, and hold no key, password or remote output. */
export type StepResult =
  | { outcome: "passed"; detail: string }
  | { outcome: "failed"; detail: string; advice: string }
  | { outcome: "skipped"; detail: string };

export const unreadableResultText = "The desktop app gave an answer this page cannot read.";

export const maxNoteLength = 300;
/** A step names every way to a computer. */
const maxDetailLength = 1000;

const methods = [
  "list",
  "onChange",
  "save",
  "remove",
  "connect",
  "disconnect",
  "retry",
  "choose",
  "chosen",
  "describe",
  "reached",
  "storeProblem",
] as const;

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

const isText = (value: unknown): value is string => typeof value === "string";
const isPort = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= 65535;
const cut = (text: string, max = maxNoteLength) => Array.from(text).slice(0, max).join("");

function readStage(value: unknown): UpdateStage | undefined {
  const { state, asks, busy, keepOpen, problem, phase, automatic, updateId } = record(value) ?? {};
  const isFlag = (flag: unknown): flag is boolean => typeof flag === "boolean";
  if (state === "older" && isFlag(asks)) return { state, asks };
  if (state === "waiting" && isFlag(busy) && isFlag(keepOpen))
    return {
      state,
      busy,
      keepOpen,
      ...(isText(updateId) && { updateId }),
      ...(textField(problem) && { problem }),
      ...(automatic === true && { automatic }),
    };
  if (state === "updating" && isFlag(keepOpen))
    return { state, keepOpen, ...((phase === "preparing" || phase === "restarting") && { phase }) };
  if (state === "failed" && isFlag(asks) && textField(problem)) return { state, problem, asks };
}

function readWays(value: unknown): MachineWay[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, maxComputerAddresses + 2).flatMap((one: unknown): MachineWay[] => {
    const { kind, name, address, port, inUse } = record(one) ?? {};
    if (kind !== "local" && kind !== "tailnet" && kind !== "named" && kind !== "hub") return [];
    const where = textField(address) ? { address, ...(isPort(port) && { port }) } : {};
    return [{ kind, ...(textField(name) && { name }), ...where, ...(inUse === true && { inUse }) }];
  });
}

function readSummary(value: unknown): MachineSummary | undefined {
  const summary = record(value);
  if (!summary) return undefined;
  const { id, name, kind, active } = summary;
  if (
    !validMachine(id) ||
    !isText(name) ||
    !name ||
    name.length > 2 * maxNameCharacters ||
    Array.from(name).length > maxNameCharacters ||
    /\p{Cc}/u.test(name) ||
    typeof active !== "boolean"
  )
    return undefined;
  if (kind !== "local" && kind !== "ssh") return undefined;
  if ((kind === "local") !== (id === "local")) return undefined;
  const checked = record(summary.state)?.machine === id ? readState(summary.state) : undefined;
  const state = checked ?? { ...unreadableState, machine: id };
  const read: MachineSummary = { id, name, kind, active, state };
  if (isMachineIcon(summary.icon)) read.icon = summary.icon;
  const serverId = serverIdSchema.safeParse(summary.serverId);
  if (serverId.success) read.serverId = serverId.data;
  for (const field of ["route", "destinationVersion", "selection"] as const) {
    const number = summary[field];
    if (typeof number === "number" && Number.isSafeInteger(number) && number > 0)
      read[field] = number;
  }
  if (summary.activity === "idle" || summary.activity === "busy" || summary.activity === "unknown")
    read.activity = summary.activity;
  if (Number.isSafeInteger(summary.failedAttempts))
    read.failedAttempts = summary.failedAttempts as number;
  const update = readStage(summary.update);
  if (update) read.update = update;
  if (kind === "local") return read;
  if (!isText(summary.host)) return undefined;
  read.host = summary.host;
  if (isText(summary.user)) read.user = summary.user;
  if (isPort(summary.port)) read.port = summary.port;
  if (isText(summary.identityFile)) read.identityFile = summary.identityFile;
  if (typeof summary.connectAtStart === "boolean") read.connectAtStart = summary.connectAtStart;
  if (summary.listed === true) read.listed = true;
  if (summary.adding === true) read.adding = true;
  const ways = readWays(summary.ways);
  if (ways.length) read.ways = ways;
  return read;
}

function readList(value: unknown, localServer: boolean): MachineSummary[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const machines: MachineSummary[] = [];
  let saved = 0;
  for (const item of value.slice(0, maxEntries + 1)) {
    const machine = readSummary(item);
    if (!machine || (!localServer && machine.kind === "local") || seen.has(machine.id)) continue;
    if (machine.kind === "ssh" && ++saved > maxEntries) continue;
    seen.add(machine.id);
    machines.push(machine);
  }
  return withDistinctNames(machines);
}

const unreadableResult: MachineResult = { ok: false, message: unreadableResultText };

function readResult(value: unknown): MachineResult {
  const result = record(value);
  if (!result) return unreadableResult;
  if (result.ok === true) {
    return validMachine(result.id) ? { ok: true, id: result.id } : unreadableResult;
  }
  if (result.ok !== false || !isText(result.message)) return unreadableResult;
  const field = entryFields.find((name) => name === result.field);
  return { ok: false, ...(field ? { field } : {}), message: result.message };
}

function readStep(value: unknown): StepResult {
  const step = record(value);
  const detail = step && isText(step.detail) ? cut(step.detail, maxDetailLength) : undefined;
  if (step && detail !== undefined) {
    if (step.outcome === "passed" || step.outcome === "skipped")
      return { outcome: step.outcome, detail };
    if (step.outcome === "failed" && isText(step.advice))
      return { outcome: "failed", detail, advice: cut(step.advice) };
  }
  return { outcome: "skipped", detail: unreadableResultText };
}

function readJoin(value: unknown): JoinResult {
  const result = record(value);
  const message = result && isText(result.message) ? cut(result.message) : undefined;
  switch (result?.state) {
    case "joined":
      if (validMachine(result.id)) return { state: "joined", id: result.id };
      break;
    case "removed":
    case "no-access":
    case "other-key":
      return { state: result.state };
    case "unreachable":
      return { state: "unreachable", ...(message !== undefined && { message }) };
    case "failed":
      if (message !== undefined) return { state: "failed", message };
  }
  return { state: "failed", message: unreadableResultText };
}

const deviceSchema = accessOpeningSchema.pick({ name: true, key: true });

const { addresses: addressesSchema, hostKeys: hostKeysSchema } = listedComputerSchema.shape;

/** Leaves out what no other computer could use, such as an address with a zone. */
function readWay(value: unknown): TrustedWay | undefined {
  const { addresses, hostKeys } = record(value) ?? {};
  if (!Array.isArray(addresses) || !Array.isArray(hostKeys)) return undefined;
  return {
    addresses: addresses
      .flatMap((one: unknown) => addressesSchema.element.safeParse(one).data ?? [])
      .slice(0, maxComputerAddresses),
    hostKeys: hostKeys
      .flatMap((one: unknown) => hostKeysSchema.element.safeParse(one).data ?? [])
      .slice(0, maxHostKeys),
  };
}

function readView(value: unknown): MachineView {
  const view = record(value);
  if (
    view &&
    isText(view.user) &&
    isText(view.hostname) &&
    isPort(view.port) &&
    view.error === undefined
  ) {
    return { user: view.user, hostname: view.hostname, port: view.port };
  }
  return { error: view && isText(view.error) ? cut(view.error) : unreadableResultText };
}

export function readMachines(
  value: unknown,
  localServer = true,
): Omit<DesktopMachines, "server"> | undefined {
  const source = record(value);
  if (!source) return undefined;
  const raw: Record<string, (...args: unknown[]) => unknown> = {};
  for (const name of methods) {
    const method = source[name];
    if (typeof method !== "function") return undefined;
    raw[name] = (...args) => (method as (...args: unknown[]) => unknown).apply(source, args);
  }
  const { check, device, join, cancelJoin, trustedWay, keyCommand, setHubWay } = source;
  return {
    ...(typeof device === "function" &&
      typeof join === "function" && {
        device: async () => {
          try {
            const read = await (device as () => unknown).call(source);
            return deviceSchema.safeParse(read).data;
          } catch {
            return undefined;
          }
        },
        join: async (...args: [ListedComputer, JoinWay, string?, string?]) => {
          try {
            return readJoin(await (join as (...args: unknown[]) => unknown).apply(source, args));
          } catch {
            return readJoin(undefined);
          }
        },
      }),
    ...(typeof cancelJoin === "function" && {
      cancelJoin: (id: string, attempt: string) =>
        void (cancelJoin as (id: string, attempt: string) => unknown).call(source, id, attempt),
    }),
    ...(typeof trustedWay === "function" && {
      trustedWay: async (id: string) => {
        try {
          const way = await (trustedWay as (id: string) => unknown).call(source, id);
          return readWay(way);
        } catch {
          return undefined;
        }
      },
    }),
    ...(typeof keyCommand === "function" && {
      keyCommand: async (id: string) => {
        try {
          const read = record(await (keyCommand as (id: string) => unknown).call(source, id));
          const command = read?.command;
          return command === null || textField(command) ? command : undefined;
        } catch {
          return undefined;
        }
      },
    }),
    ...(typeof check === "function" && {
      check: async (id: string, step: CheckStep) => {
        try {
          return readStep(await (check as (...args: unknown[]) => unknown).call(source, id, step));
        } catch {
          return { outcome: "skipped" as const, detail: unreadableResultText };
        }
      },
    }),
    ...(typeof setHubWay === "function" && {
      setHubWay: (way: HubWay | null) =>
        void (setHubWay as (way: unknown) => unknown).call(source, way),
    }),
    list: async () => {
      try {
        return readList(await raw.list!(), localServer);
      } catch {
        return [];
      }
    },
    onChange: (listener) => {
      let unsubscribe: unknown;
      try {
        unsubscribe = raw.onChange!((machines: unknown) =>
          listener(readList(machines, localServer)),
        );
      } catch {
        return () => {};
      }
      return () => {
        if (callable(unsubscribe)) unsubscribe();
      };
    },
    save: async (entry) => {
      try {
        return readResult(await raw.save!(entry));
      } catch {
        return unreadableResult;
      }
    },
    remove: async (id) => {
      try {
        return readResult(await raw.remove!(id));
      } catch {
        return unreadableResult;
      }
    },
    connect: (id) => {
      raw.connect!(id);
    },
    disconnect: (id) => {
      raw.disconnect!(id);
    },
    retry: (id) => {
      raw.retry!(id);
    },
    choose: (id) => {
      raw.choose!(id);
    },
    chosen: async () => {
      try {
        const chosen = await raw.chosen!();
        if (validMachine(chosen) && (localServer || chosen !== "local")) return chosen;
        return null;
      } catch {
        return null;
      }
    },
    describe: async (id) => {
      try {
        return readView(await raw.describe!(id));
      } catch {
        return { error: unreadableResultText };
      }
    },
    reached: async (id) => {
      try {
        return protocol["phones.pair"].params.parse({ reached: await raw.reached!(id) }).reached;
      } catch {
        return undefined;
      }
    },
    storeProblem: async () => {
      try {
        const problem = await raw.storeProblem!();
        return isText(problem) && problem !== "" ? cut(problem) : null;
      } catch {
        return null;
      }
    },
  };
}

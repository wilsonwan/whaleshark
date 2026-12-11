import { readState, unreadableState, type ServerState } from "../desktop/server";

/*
  The `machines` part of the desktop interface: the machines the desktop app keeps a link to,
  the saved connections, and the choice of the one the page shows. Everything that comes back
  through the bridge is checked here, and anything malformed is dropped or read as a failure.
*/

export interface MachineSummary {
  /** "local", or the id of a saved connection. */
  id: string;
  name: string;
  kind: "local" | "ssh";
  /** The app keeps, or tries to keep, a link. False after Disconnect. */
  active: boolean;
  state: ServerState;
  /** The saved fields of a connection. Missing for this computer, and when not set. */
  host?: string;
  user?: string;
  port?: number;
  identityFile?: string;
  connectAtStart?: boolean;
}

/** A saved connection as the person enters it. The `id` is there to edit an entry. */
export interface MachineEntryInput {
  id?: string;
  name: string;
  host: string;
  user?: string;
  port?: number;
  identityFile?: string;
  connectAtStart: boolean;
}

export const entryFields = ["name", "host", "user", "port", "identityFile"] as const;

export type EntryField = (typeof entryFields)[number];

export type MachineResult =
  | { ok: true; id: string }
  | { ok: false; field?: EntryField; message: string };

/** What `ssh -G` makes of a connection, or why it could not say. */
export type MachineView = { user: string; hostname: string; port: number } | { error: string };

export interface DesktopMachines {
  /** This computer first, then the saved connections in the order saved. */
  list(): Promise<MachineSummary[]>;
  /** Calls the listener when the list or any machine's state changes. Returns an unsubscribe. */
  onChange(listener: (machines: MachineSummary[]) => void): () => void;
  /** Saves a connection. A new one connects in the background and becomes the chosen machine. */
  save(entry: MachineEntryInput): Promise<MachineResult>;
  /** Ends the link and deletes the connection. */
  remove(id: string): Promise<MachineResult>;
  connect(id: string): void;
  disconnect(id: string): void;
  /** Tries again now. */
  retry(id: string): void;
  /** Makes the machine the one the `server` part speaks to. Also connects an inactive one. */
  choose(id: string): void;
  chosen(): Promise<string>;
  describe(id: string): Promise<MachineView>;
  /** Why the saved connections could not be read at start, or null. */
  storeProblem(): Promise<string | null>;
}

export const unreadableResultText = "The desktop app gave an answer this page cannot read.";

/** The most characters of the store problem or a view's error the page keeps. */
export const maxNoteLength = 300;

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
const cut = (text: string) => Array.from(text).slice(0, maxNoteLength).join("");

/** Reads one machine. Undefined when a field every machine has is missing or wrong. */
function readSummary(value: unknown): MachineSummary | undefined {
  const summary = record(value);
  if (!summary) return undefined;
  const { id, name, kind, active } = summary;
  if (!isText(id) || id === "" || !isText(name) || typeof active !== "boolean") return undefined;
  if (kind !== "local" && kind !== "ssh") return undefined;
  const state = { ...(readState(summary.state) ?? unreadableState), machine: id };
  const read: MachineSummary = { id, name, kind, active, state };
  if (kind === "local") return read;
  if (!isText(summary.host)) return undefined;
  read.host = summary.host;
  if (isText(summary.user)) read.user = summary.user;
  if (isPort(summary.port)) read.port = summary.port;
  if (isText(summary.identityFile)) read.identityFile = summary.identityFile;
  if (typeof summary.connectAtStart === "boolean") read.connectAtStart = summary.connectAtStart;
  return read;
}

function readList(value: unknown): MachineSummary[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const machines: MachineSummary[] = [];
  for (const item of value) {
    const machine = readSummary(item);
    if (!machine || seen.has(machine.id)) continue;
    seen.add(machine.id);
    machines.push(machine);
  }
  return machines;
}

const unreadableResult: MachineResult = { ok: false, message: unreadableResultText };

function readResult(value: unknown): MachineResult {
  const result = record(value);
  if (!result) return unreadableResult;
  if (result.ok === true) {
    return isText(result.id) && result.id !== "" ? { ok: true, id: result.id } : unreadableResult;
  }
  if (result.ok !== false || !isText(result.message)) return unreadableResult;
  const field = entryFields.find((name) => name === result.field);
  return { ok: false, ...(field ? { field } : {}), message: result.message };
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

/** Reads the `machines` part the preload exposes. Undefined when it is missing or malformed. */
export function readMachines(value: unknown): DesktopMachines | undefined {
  const source = record(value);
  if (!source) return undefined;
  const raw: Record<string, (...args: unknown[]) => unknown> = {};
  for (const name of methods) {
    const method = source[name];
    if (typeof method !== "function") return undefined;
    raw[name] = (...args) => (method as (...args: unknown[]) => unknown).apply(source, args);
  }
  return {
    list: async () => {
      try {
        return readList(await raw.list!());
      } catch {
        return [];
      }
    },
    onChange: (listener) => {
      let unsubscribe: unknown;
      try {
        unsubscribe = raw.onChange!((machines: unknown) => listener(readList(machines)));
      } catch {
        return () => {};
      }
      return () => {
        if (typeof unsubscribe === "function") unsubscribe();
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
        return isText(chosen) && chosen !== "" ? chosen : "local";
      } catch {
        return "local";
      }
    },
    describe: async (id) => {
      try {
        return readView(await raw.describe!(id));
      } catch {
        return { error: unreadableResultText };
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

import { cloudProviders, type CloudProvider } from "@whaleshark/protocol";
import { createContext, useContext, useRef, useSyncExternalStore } from "react";
import { localMachine } from "../desktop/server";
import { useMachineName } from "../machines/name";
import { useMachines, useMachinesStore } from "../machines/context";
import { useSource, useSourceState } from "../sessions/data";
import { unavailableLines } from "./display";
import {
  useDictationSource,
  type CloudSettings,
  type DictationSource,
  type DictationStatus,
} from "./source";

export type SpeechEngine = "local" | CloudProvider;

/** How one connection turns speech into text for this app: its local model, or a cloud provider with the key saved there. */
export interface SpeechUse {
  cloud: boolean;
  /** The cloud provider last chosen there, kept while the local model is in use. */
  provider?: CloudProvider;
}

/** What this app chose: the connection dictation runs on, and how each connection does the work. */
export interface SpeechChoices {
  /** Null until the person chooses. */
  machine: string | null;
  uses: Readonly<Record<string, SpeechUse>>;
}

const key = "whaleshark.speech";
const listeners = new Set<() => void>();
const none: SpeechChoices = { machine: null, uses: {} };
let fallback: string | null = null;
let last: { text: string | null; choices: SpeechChoices } = { text: null, choices: none };

function stored(): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return fallback;
  }
}

const isProvider = (value: unknown): value is CloudProvider =>
  cloudProviders.some((provider) => provider === value);

function parse(text: string | null): SpeechChoices {
  try {
    const value: unknown = JSON.parse(text ?? "null");
    if (typeof value !== "object" || value === null) return none;
    const { machine, uses } = value as Record<string, unknown>;
    const kept: Record<string, SpeechUse> = {};
    if (typeof uses === "object" && uses !== null)
      for (const [id, use] of Object.entries(uses)) {
        if (typeof use !== "object" || use === null) continue;
        const { cloud, provider } = use as Record<string, unknown>;
        kept[id] = { cloud: cloud === true, ...(isProvider(provider) && { provider }) };
      }
    return { machine: typeof machine === "string" && machine ? machine : null, uses: kept };
  } catch {
    return none;
  }
}

export function readSpeechChoices(): SpeechChoices {
  const text = stored();
  if (text !== last.text) last = { text, choices: parse(text) };
  return last.choices;
}

function save(choices: SpeechChoices) {
  const text = JSON.stringify(choices);
  try {
    localStorage.setItem(key, text);
  } catch {
    fallback = text;
  }
  for (const listener of listeners) listener();
}

export function chooseSpeechMachine(machine: string) {
  save({ ...readSpeechChoices(), machine });
}

export function chooseSpeechUse(machine: string, use: SpeechUse) {
  const choices = readSpeechChoices();
  save({ ...choices, uses: { ...choices.uses, [machine]: use } });
}

/** Calls the listener after each change of the choices. Returns an unsubscribe. */
export function watchSpeechChoice(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSpeechChoices() {
  return useSyncExternalStore(watchSpeechChoice, readSpeechChoices, readSpeechChoices);
}

/** The provider the cloud settings of a connection show: the one chosen there, else the first with a key. */
export function shownProvider(use: SpeechUse | undefined, cloud: CloudSettings): CloudProvider {
  return (
    use?.provider ??
    cloud.providers.find((entry) => entry.keySet)?.id ??
    cloud.providers[0]?.id ??
    "openai"
  );
}

/** Whether a provider can take a dictation: a model, a key and consent, and for Custom an address. */
export function cloudReady(cloud: CloudSettings, provider: CloudProvider) {
  const entry = cloud.providers.find((item) => item.id === provider);
  return (
    !!entry?.model &&
    entry.keySet &&
    entry.consented &&
    (provider !== "custom" || !!cloud.customAddress)
  );
}

/** The engine a connection uses: the chosen provider once it is ready, else the local model. */
export function speechEngine(use: SpeechUse | undefined, cloud?: CloudSettings): SpeechEngine {
  if (!use?.cloud || !cloud) return "local";
  const provider = shownProvider(use, cloud);
  return cloudReady(cloud, provider) ? provider : "local";
}

export interface SpeechMachine {
  id: string;
  name: string;
  /** This computer, on the desktop app. */
  local: boolean;
  /** Missing while the app holds no link to the connection. */
  source?: DictationSource;
  active: boolean;
}

/** Gives the dictation of each connection the app links to. */
export const SpeechSourcesContext = createContext<
  ((machine: string) => DictationSource | undefined) | null
>(null);

/** Every connection that can be chosen to turn speech into text. */
export function useSpeechMachines(): SpeechMachine[] {
  const sourceFor = useContext(SpeechSourcesContext);
  const own = useDictationSource();
  const source = useSource();
  const name = useMachineName();
  const rows = useSourceState()?.machines;
  if (!sourceFor || !rows?.length) {
    const id = source.machineId ?? localMachine;
    return [
      {
        id,
        name: name ?? "This connection",
        local: id === localMachine,
        source: own,
        active: true,
      },
    ];
  }
  return rows.map((row) => {
    const found = sourceFor(row.id);
    return {
      id: row.id,
      name: row.name,
      local: row.kind === "local",
      active: row.active,
      ...(found && { source: found }),
    };
  });
}

const unknown: DictationStatus = { status: "unavailable", reason: "not-connected" };

/** The dictation state of each connection, in the order given, the same array until one changes. */
export function useSpeechStatuses(machines: readonly SpeechMachine[]): readonly DictationStatus[] {
  const held = useRef<readonly DictationStatus[]>([]);
  const read = () => {
    const next = machines.map((machine) => machine.source?.state() ?? unknown);
    const same =
      next.length === held.current.length &&
      next.every((status, index) => status === held.current[index]);
    if (!same) held.current = next;
    return held.current;
  };
  const watch = (listener: () => void) => {
    const stops = machines.map((machine) => machine.source?.subscribe(listener));
    return () => {
      for (const stop of stops) stop?.();
    };
  };
  return useSyncExternalStore(watch, read, read);
}

const canChoose = (status: DictationStatus) => status.status === "available" && !!status.engines;

/** What a press of the microphone uses, or why it cannot. */
export type SpeechTarget =
  | {
      ok: true;
      source: DictationSource;
      machine: string;
      name: string;
      engine?: SpeechEngine;
      chosen: boolean;
    }
  | {
      ok: false;
      message: string;
      /** Connects the connection named. */
      connect?: () => void;
      /** Whether the person chose this place, so that another can be chosen. */
      chosen: boolean;
    };

/** The connection dictation runs on: the one chosen, else this computer when it can dictate, else null for each session's own. */
export function speechMachine(
  choices: SpeechChoices,
  machines: readonly SpeechMachine[],
): string | null {
  if (choices.machine !== null) return choices.machine;
  const here = machines.find((machine) => machine.local);
  const status = here?.source?.state();
  return here && status && canChoose(status) ? here.id : null;
}

/**
 * Where a dictation for a session on `session` runs. Without a choice, this computer when it can
 * dictate, and otherwise the session's own connection. It never moves elsewhere by itself.
 */
export function speechTarget(
  choices: SpeechChoices,
  machines: readonly SpeechMachine[],
  session: string,
  connect: (machine: string) => void,
): SpeechTarget {
  const wanted = speechMachine(choices, machines) ?? session;
  const chosen = choices.machine !== null;
  const machine = machines.find((row) => row.id === wanted);
  if (!machine)
    return { ok: false, chosen, message: "The connection chosen for dictation is gone." };
  const status = machine.source?.state() ?? unknown;
  if (status.status === "unavailable") {
    if (status.reason === "not-connected")
      return {
        ok: false,
        chosen,
        message: `Dictation runs on ${machine.name}, which is not connected.`,
        connect: () => connect(machine.id),
      };
    if (status.reason === "no-dictation")
      return { ok: false, chosen, message: `${machine.name} has no dictation. Update its server.` };
    return { ok: false, chosen, message: unavailableLines[status.reason] };
  }
  const engines = !!status.engines;
  if (!engines && wanted !== session)
    return {
      ok: false,
      chosen,
      message: `Update the server on ${machine.name} to dictate there for other connections.`,
    };
  return {
    ok: true,
    source: machine.source!,
    machine: machine.id,
    name: machine.name,
    chosen,
    ...(engines && { engine: speechEngine(choices.uses[machine.id], status.state.cloud) }),
  };
}

/** Reads where the next dictation for a session on `session` runs, at the moment it is called. */
export function useSpeechTarget(session: string): () => SpeechTarget {
  const machines = useSpeechMachines();
  const store = useMachinesStore();
  const { machines: known } = useMachines();
  const source = useSource();
  const latest = useRef({ machines, session, store, known, source });
  latest.current = { machines, session, store, known, source };
  return useRef(() => {
    const now = latest.current;
    return speechTarget(readSpeechChoices(), now.machines, now.session, (id) => {
      if (!now.store) return now.source.retryConnection();
      if (now.known.find((machine) => machine.id === id)?.active === false)
        now.store.desktop.connect(id);
      else now.store.desktop.retry(id);
    });
  }).current;
}

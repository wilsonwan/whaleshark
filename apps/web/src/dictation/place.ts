import type { CloudProvider } from "@whaleshark/protocol";
import { createContext, useContext, useRef, useSyncExternalStore } from "react";
import { localMachine } from "../desktop/server";
import { chosenConnection, computerOf, type Reached } from "../machines";
import { useMachineName } from "../machines/name";
import { useMachines, useMachinesStore } from "../machines/context";
import { readSavedSetting, watchSavedSettings, writeSavedSetting } from "../saved-settings/store";
import { useSource, useSourceState } from "../sessions";
import { unavailableLines } from "./display";
import {
  useDictationSource,
  type CloudSettings,
  type DictationSource,
  type DictationStatus,
} from "./source";

export type SpeechEngine = "local" | CloudProvider;

/** How speech becomes text for this app. */
export interface SpeechChoice {
  /** A cloud service rather than a model on a computer. */
  cloud: boolean;
  /** Missing until one is chosen. */
  provider?: CloudProvider;
  /**
   * The computer whose model is used, and the one that talks to the cloud service: a computer,
   * `sessionComputer`, or null for this computer when it can dictate and the session's otherwise.
   */
  modelComputer: string | null;
  cloudComputer: string | null;
}

export const choiceSettings = [
  "dictation.with",
  "dictation.service",
  "dictation.modelComputer",
  "dictation.cloudComputer",
  "dictation.computer",
  "dictation.cloud",
  "dictation.provider",
] as const;

const earlierUse = (computer: string) => ({
  cloud: readSavedSetting("dictation.cloud", computer),
  provider: readSavedSetting("dictation.provider", computer),
});

/** The choice in use for the sessions on `session`. Until one is made, what an earlier version kept. */
export function readSpeechChoice(
  machines: readonly SpeechMachine[],
  session: string,
): SpeechChoice {
  const chosen = readSavedSetting("dictation.with");
  if (chosen !== null) {
    const provider = readSavedSetting("dictation.service");
    return {
      cloud: chosen === "cloud",
      ...(provider && { provider }),
      modelComputer: readSavedSetting("dictation.modelComputer"),
      cloudComputer: readSavedSetting("dictation.cloudComputer"),
    };
  }
  const computer = readSavedSetting("dictation.computer");
  const on = speechMachine(computer, machines) ?? session;
  const machine = machines.find((row) => row.id === on);
  const { cloud, provider } = earlierUse(machine ? computerOf(machine) : on);
  return {
    cloud,
    ...(provider && { provider }),
    modelComputer: computer,
    cloudComputer: computer,
  };
}

/** Whether the sessions of some computers still use something else, as an earlier version kept it. */
export function differsBySession(machines: readonly SpeechMachine[]): boolean {
  if (readSavedSetting("dictation.with") !== null) return false;
  if (speechMachine(readSavedSetting("dictation.computer"), machines) !== null) return false;
  return new Set(machines.map((row) => JSON.stringify(earlierUse(computerOf(row))))).size > 1;
}

/** Keeps a choice for every connection, with what the person did not change as it is now. */
export function chooseSpeech(now: SpeechChoice, change: Partial<SpeechChoice>) {
  const next = { ...now, ...change };
  writeSavedSetting("dictation.service", next.provider ?? null);
  writeSavedSetting("dictation.modelComputer", next.modelComputer);
  writeSavedSetting("dictation.cloudComputer", next.cloudComputer);
  writeSavedSetting("dictation.with", next.cloud ? "cloud" : "model");
}

/** Calls the listener after each change of where and how speech becomes text. Returns a stop. */
export const watchSpeechChoice = (listener: () => void) =>
  watchSavedSettings(choiceSettings, listener);

export function useSpeechChoice(machines: readonly SpeechMachine[], session: string): SpeechChoice {
  const read = () => JSON.stringify(readSpeechChoice(machines, session));
  return JSON.parse(useSyncExternalStore(watchSpeechChoice, read, read)) as SpeechChoice;
}

/** The provider the cloud settings show: the one chosen, else the first with a key there. */
export function shownProvider(
  { provider }: Pick<SpeechChoice, "provider">,
  cloud: CloudSettings,
): CloudProvider {
  return (
    provider ??
    cloud.providers.find((entry) => entry.keySet)?.id ??
    cloud.providers[0]?.id ??
    "openai"
  );
}

/** What a provider needs next before it can take a dictation, or null when it can. */
export function missingForCloud(cloud: CloudSettings, provider: CloudProvider) {
  const entry = cloud.providers.find((item) => item.id === provider);
  if (provider === "custom" && !cloud.customAddress) return "address";
  if (!entry?.model) return "model";
  if (!entry.keySet) return "key";
  return entry.consented ? null : "consent";
}

export const cloudReady = (cloud: CloudSettings, provider: CloudProvider) =>
  missingForCloud(cloud, provider) === null;

export interface SpeechMachine extends Reached {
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
  const { machines: known } = useMachines();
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
    const serverId = known.find((machine) => machine.id === row.id)?.serverId;
    return {
      id: row.id,
      name: row.name,
      local: row.kind === "local",
      active: row.active,
      ...(serverId && { serverId }),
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

export const canDictate = ({ source }: SpeechMachine) => source?.state().status === "available";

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
      /** The computer whose server is too old for it. */
      outdated?: string;
      /** Whether the person chose this place, so that another can be chosen. */
      chosen: boolean;
    };

/** The connection a choice of a computer leads to, or null for each session's own. */
export const speechMachine = (chosen: string | null, machines: readonly SpeechMachine[]) =>
  chosenConnection(
    chosen,
    machines,
    canDictate,
    ({ source }) => !!source && canChoose(source.state()),
  );

/**
 * Where a dictation for a session on `session` runs. The model takes over from a cloud service that
 * has no key or no consent yet. It never moves elsewhere by itself for any other reason.
 */
export function speechTarget(
  choice: SpeechChoice,
  machines: readonly SpeechMachine[],
  session: string,
  connect: (machine: string) => void,
): SpeechTarget {
  if (choice.cloud) {
    const reached = reachMachine(choice.cloudComputer, machines, session, connect);
    if (!reached.ok) return reached;
    const { cloud, engines, target } = reached;
    if (!engines) return target;
    const provider = cloud && shownProvider(choice, cloud);
    if (provider && cloudReady(cloud, provider)) return { ...target, engine: provider };
  }
  const reached = reachMachine(choice.modelComputer, machines, session, connect);
  if (!reached.ok) return reached;
  return reached.engines ? { ...reached.target, engine: "local" } : reached.target;
}

type ReachedMachine =
  | Extract<SpeechTarget, { ok: false }>
  | {
      ok: true;
      target: Extract<SpeechTarget, { ok: true }>;
      engines: boolean;
      cloud?: CloudSettings | undefined;
    };

function reachMachine(
  computer: string | null,
  machines: readonly SpeechMachine[],
  session: string,
  connect: (machine: string) => void,
): ReachedMachine {
  const wanted = speechMachine(computer, machines) ?? session;
  const chosen = computer !== null;
  const machine = machines.find((row) => row.id === wanted);
  if (!machine)
    return {
      ok: false,
      chosen,
      message: "The computer chosen for dictation is not connected here.",
    };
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
      return {
        ok: false,
        chosen,
        message: `The server on ${machine.name} is too old for dictation.`,
        outdated: machine.id,
      };
    return { ok: false, chosen, message: unavailableLines[status.reason] };
  }
  const engines = !!status.engines;
  if (!engines && wanted !== session)
    return {
      ok: false,
      chosen,
      message: `The server on ${machine.name} is too old to dictate there for other connections.`,
      outdated: machine.id,
    };
  return {
    ok: true,
    engines,
    cloud: status.state.cloud,
    target: {
      ok: true,
      source: machine.source!,
      machine: machine.id,
      name: machine.name,
      chosen,
    },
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
    const choice = readSpeechChoice(now.machines, now.session);
    return speechTarget(choice, now.machines, now.session, (id) => {
      if (!now.store) return now.source.retryConnection();
      if (now.known.find((machine) => machine.id === id)?.active === false)
        now.store.desktop.connect(id);
      else now.store.desktop.retry(id);
    });
  }).current;
}

/** As `useSpeechTarget`, for the sessions of the connection in use. */
export const useSessionSpeechTarget = () => useSpeechTarget(useSource().machineId ?? localMachine);

import type { CloudProvider } from "@whaleshark/protocol";
import { createContext, useContext, useRef, useSyncExternalStore } from "react";
import { localMachine } from "../desktop/server";
import { computerOf, connectionTo, type Reached } from "../machines";
import { useMachineName } from "../machines/name";
import { useMachines, useMachinesStore } from "../machines/context";
import {
  readSavedSetting,
  useSavedSetting,
  watchSavedSettings,
  writeSavedSetting,
} from "../saved-settings/store";
import { useSource, useSourceState } from "../sessions";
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

const speechUse = (cloud: boolean, provider: CloudProvider | null): SpeechUse => ({
  cloud,
  ...(provider && { provider }),
});

export const readSpeechUse = (computer: string) =>
  speechUse(
    readSavedSetting("dictation.cloud", computer),
    readSavedSetting("dictation.provider", computer),
  );

export function useSpeechUse(computer: string): SpeechUse {
  const [cloud] = useSavedSetting("dictation.cloud", computer);
  const [provider] = useSavedSetting("dictation.provider", computer);
  return speechUse(cloud, provider);
}

export function chooseSpeechUse(computer: string, { cloud, provider }: SpeechUse) {
  writeSavedSetting("dictation.cloud", cloud, computer);
  if (provider) writeSavedSetting("dictation.provider", provider, computer);
}

/** Calls the listener after each change of where and how speech becomes text. Returns a stop. */
export const watchSpeechChoice = (listener: () => void) =>
  watchSavedSettings(["dictation.computer", "dictation.cloud", "dictation.provider"], listener);

/** The provider the cloud settings of a connection show: the one chosen there, else the first with a key. */
export function shownProvider(use: SpeechUse, cloud: CloudSettings): CloudProvider {
  return (
    use.provider ??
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
export function speechEngine(use: SpeechUse, cloud?: CloudSettings): SpeechEngine {
  if (!use.cloud || !cloud) return "local";
  const provider = shownProvider(use, cloud);
  return cloudReady(cloud, provider) ? provider : "local";
}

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
      /** Whether the person chose this place, so that another can be chosen. */
      chosen: boolean;
    };

/** The connection dictation runs on: the one chosen, else this computer when it can dictate, else null for each session's own. */
export function speechMachine(
  chosen: string | null,
  machines: readonly SpeechMachine[],
): string | null {
  if (chosen !== null) return connectionTo(chosen, machines, canDictate)?.id ?? chosen;
  const here = machines.find((machine) => machine.local);
  const status = here?.source?.state();
  return here && status && canChoose(status) ? here.id : null;
}

/**
 * Where a dictation for a session on `session` runs. Without a choice, this computer when it can
 * dictate, and otherwise the session's own connection. It never moves elsewhere by itself.
 */
export function speechTarget(
  choice: string | null,
  machines: readonly SpeechMachine[],
  session: string,
  connect: (machine: string) => void,
): SpeechTarget {
  const wanted = speechMachine(choice, machines) ?? session;
  const chosen = choice !== null;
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
    ...(engines && {
      engine: speechEngine(readSpeechUse(computerOf(machine)), status.state.cloud),
    }),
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
    return speechTarget(readSavedSetting("dictation.computer"), now.machines, now.session, (id) => {
      if (!now.store) return now.source.retryConnection();
      if (now.known.find((machine) => machine.id === id)?.active === false)
        now.store.desktop.connect(id);
      else now.store.desktop.retry(id);
    });
  }).current;
}

/** As `useSpeechTarget`, for the sessions of the connection in use. */
export const useSessionSpeechTarget = () => useSpeechTarget(useSource().machineId ?? localMachine);

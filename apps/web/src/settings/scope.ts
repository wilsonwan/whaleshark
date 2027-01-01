import {
  gitAutoPullFeature,
  agentBrowserAccessFeature,
  savedSettingsFeature,
  sessionServersFeature,
  sessionTitleInstructionsFeature,
  windowsShellFeature,
} from "@whaleshark/protocol";
import { useSyncExternalStore } from "react";
import { localMachine } from "../desktop/server";
import { inSentence, useMachineName } from "../machines/name";
import {
  hasFeature,
  useConnection,
  useSource,
  useSourceState,
  type ConnectionStatus,
  type MachineSettings,
  type SessionSource,
  type SourceMachine,
} from "../sessions";

let choice: string | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Chooses the connection that Settings apply to, or null for all of them. Kept while the app runs. */
export function chooseScope(machine: string | null) {
  if (machine === choice) return;
  choice = machine;
  for (const listener of listeners) listener();
}

export function useScopeChoice(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => choice,
    () => choice,
  );
}

/** The connection whose own values Settings show: the chosen one, or the local one while all are. */
export function ownScope(
  chosen: string | null,
  machines: readonly Pick<SourceMachine, "id">[],
): string {
  const has = (id: string | null) => machines.some((machine) => machine.id === id);
  if (chosen !== null && has(chosen)) return chosen;
  return has(localMachine) ? localMachine : (machines[0]?.id ?? localMachine);
}

const none: readonly SourceMachine[] = [];

export function useScope() {
  const source = useSource();
  const state = useSourceState();
  const chosen = useScopeChoice();
  const machines = source.forMachine ? (state?.machines ?? none) : none;
  const several = machines.length > 1;
  const one = machines.find((machine) => machine.id === chosen);
  return { machines, several, chosen: one?.id ?? null, all: several && !one };
}

/** One server that a setting is read from and written to. */
export interface SettingsTarget {
  /** Null while no connection is chosen. */
  machine: string | null;
  /** As it reads inside a sentence. */
  name: string;
  source: SessionSource;
  connection: ConnectionStatus;
  settings: MachineSettings | null;
}

/** Every server there is a connection to. */
export function useEveryTarget(): SettingsTarget[] {
  const source = useSource();
  const connection = useConnection();
  const state = useSourceState();
  const name = useMachineName();
  const { machines } = useScope();
  const { forMachine } = source;
  if (!forMachine || machines.length === 0)
    return [
      {
        machine: connection.source === "server" ? connection.state.machine : localMachine,
        name: inSentence(name ?? "this connection"),
        source,
        connection,
        settings: state?.settings ?? null,
      },
    ];
  return machines.map((row) => ({
    machine: row.id,
    name: inSentence(row.name),
    source: forMachine(row.id),
    connection: row.connection,
    settings: row.settings,
  }));
}

/** Whose value it is: true for the server of the page's source, or a connection. */
export type Own = boolean | string;

/** The servers a setting applies to. With `own`, only that one. */
export function useTargets(own: Own): SettingsTarget[] {
  const source = useSource();
  const { machines, chosen, all } = useScope();
  const targets = useEveryTarget();
  if (machines.length === 0 || (all && !own)) return targets;
  const only = typeof own === "string" ? own : own ? source.machineId : (chosen ?? machines[0]!.id);
  return targets.filter(({ machine }) => machine === only);
}

export function useDeliveryChoice() {
  return useTargets(false).some(({ connection }) => hasFeature(connection, savedSettingsFeature));
}

export function useMergeArchive() {
  return useTargets(false).some(({ settings }) => settings?.archiveAfterMerge !== undefined);
}

export function useServerDiscovery() {
  const targets = useTargets(false);
  const supported = targets.filter(
    ({ settings, connection }) =>
      settings?.discoverSessionPorts !== undefined && hasFeature(connection, sessionServersFeature),
  );
  return {
    browserAccess: targets.some(
      ({ connection, settings }) =>
        settings?.agentBrowserAccess !== undefined &&
        hasFeature(connection, agentBrowserAccessFeature),
    ),
    discovery: supported.length > 0,
    forwarding: supported.some(
      ({ connection, settings }) =>
        connection.source === "server" &&
        hasFeature(connection, "portForwardStreams") &&
        settings?.allowPortForwardStreams !== undefined,
    ),
  };
}

export function useWindowsShellTarget() {
  const targets = useTargets(false);
  const target = targets[0];
  return targets.length === 1 &&
    target?.connection.source === "server" &&
    hasFeature(target.connection, windowsShellFeature)
    ? target
    : undefined;
}

export function useAutoPullAvailable() {
  return useTargets(false).some(
    ({ connection, settings }) =>
      hasFeature(connection, gitAutoPullFeature) && settings?.gitAutoPull !== undefined,
  );
}

export function useTitleInstructionsAvailable() {
  return useTargets(false).some(({ connection }) =>
    hasFeature(connection, sessionTitleInstructionsFeature),
  );
}

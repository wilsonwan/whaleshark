import { useSyncExternalStore } from "react";
import { localMachine } from "../desktop/server";
import { inSentence, useMachineName } from "../machines/name";
import {
  useConnection,
  useSource,
  useSourceState,
  type ConnectionStatus,
  type MachineSettings,
  type SessionSource,
  type SourceMachine,
} from "../sessions/data";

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

/** The servers a setting applies to. With `own`, only the one the page's source belongs to. */
export function useTargets(own: boolean): SettingsTarget[] {
  const source = useSource();
  const connection = useConnection();
  const state = useSourceState();
  const name = useMachineName();
  const { machines, chosen, all } = useScope();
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
  const only = own ? source.machineId : (chosen ?? machines[0]!.id);
  return machines
    .filter((row) => (all && !own) || row.id === only)
    .map((row) => ({
      machine: row.id,
      name: inSentence(row.name),
      source: forMachine(row.id),
      connection: row.connection,
      settings: row.settings,
    }));
}

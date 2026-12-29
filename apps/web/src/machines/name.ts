import type { NoticeMachine } from "../connection";
import { localMachine, type ServerState } from "../desktop/server";
import { useConnection, useSource, useFromSource } from "../sessions";
import { useMachines, useMachinesStore } from "./context";

const unnamedInApp = "This computer";
const unnamedInBrowser = "This server";

/** The name for use after the start of a sentence, where a stand-in for a name is lowercase. */
export function inSentence(name: string): string {
  return name === unnamedInApp || name === unnamedInBrowser
    ? name[0]!.toLowerCase() + name.slice(1)
    : name;
}

/** The name of the given machine, or of the connected one. Null while no machine is chosen. */
export function useMachineName(id: string): string;
export function useMachineName(id?: string): string | null;
export function useMachineName(id?: string): string | null {
  const connection = useConnection();
  const source = useSource();
  const store = useMachinesStore();
  const { machines } = useMachines();
  const connected = connection.source === "server" ? connection.state.machine : localMachine;
  const machine = id ?? source.machineId ?? connected;
  const listed = useFromSource(
    (state) => state?.machines.find((entry) => entry.id === machine)?.name,
  );
  if (machine === null) return null;
  const name = listed ?? machines.find((entry) => entry.id === machine)?.name;
  if (name !== undefined) return name;
  if (id === undefined && connected === null) return null;
  if (connection.source === "server" && connected === machine && connection.machine)
    return connection.machine;
  if (machine !== localMachine) return machine;
  const inApp = store ? !store.sample : connection.source === "server";
  return inApp ? unnamedInApp : unnamedInBrowser;
}

/** The machine a notice is about, by the address of its server when it has no name. */
export function useNoticeMachine(state: ServerState | undefined): NoticeMachine {
  const { machines } = useMachines();
  const id = state?.machine ?? localMachine;
  const name = useMachineName(id);
  const row = machines.find((machine) => machine.id === id);
  if (id === localMachine && state?.machine !== null) return { name, local: true };
  return { name: row?.name ?? (state?.socket || "this connection"), local: false };
}

export { localMachine };

/** The connection of the sessions the parts below show, by id. */
export const useSessionMachine = () => useSource().machineId ?? localMachine;

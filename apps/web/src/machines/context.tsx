import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { NoticeMachine } from "../connection/status";
import { localMachine, type ServerState } from "../desktop/server";
import type { MachineSummary } from "./interface";
import type { MachinesState, MachinesStore } from "./store";

const MachinesContext = createContext<MachinesStore | null>(null);

/** Provides the machines store. With none, as in a plain browser, there are no machines. */
export function MachinesProvider({
  store,
  children,
}: {
  store: MachinesStore | null;
  children: ReactNode;
}) {
  return createElement(MachinesContext.Provider, { value: store }, children);
}

const none: MachinesState = { machines: [], storeProblem: null };
const noSubscription = () => () => {};

/** The machines store, or null where there are no machines. */
export function useMachinesStore(): MachinesStore | null {
  return useContext(MachinesContext);
}

/** The machines and their states. Empty where there are no machines, and until the first list. */
export function useMachines(): MachinesState {
  const store = useMachinesStore();
  const subscribe = useCallback(
    (listener: () => void) => (store ? store.subscribe(listener) : noSubscription()),
    [store],
  );
  const get = useCallback(() => (store ? store.get() : none), [store]);
  return useSyncExternalStore(subscribe, get, get);
}

/**
  The machine a state belongs to, for the words of a notice: its name when the list has it,
  else the address the state carries.
*/
export function useNoticeMachine(state: ServerState | undefined): NoticeMachine {
  const { machines } = useMachines();
  const found = machines.find((machine: MachineSummary) => machine.id === state?.machine);
  if (found) return { name: found.name, local: found.kind === "local" };
  if (!state || state.machine === localMachine) return { name: "This computer", local: true };
  return { name: state.socket || "the machine", local: false };
}

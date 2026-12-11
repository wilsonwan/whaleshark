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

export function useMachinesStore(): MachinesStore | null {
  return useContext(MachinesContext);
}

export function useMachines(): MachinesState {
  const store = useMachinesStore();
  const subscribe = useCallback(
    (listener: () => void) => (store ? store.subscribe(listener) : noSubscription()),
    [store],
  );
  const get = useCallback(() => (store ? store.get() : none), [store]);
  return useSyncExternalStore(subscribe, get, get);
}

export function useNoticeMachine(state: ServerState | undefined): NoticeMachine {
  const { machines } = useMachines();
  const found = machines.find((machine: MachineSummary) => machine.id === state?.machine);
  if (found) return { name: found.name, local: found.kind === "local" };
  if (!state || state.machine === localMachine) return { name: "This computer", local: true };
  return { name: state.socket || "the machine", local: false };
}

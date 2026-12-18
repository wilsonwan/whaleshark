import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useSyncExternalStore,
  type ReactNode,
} from "react";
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

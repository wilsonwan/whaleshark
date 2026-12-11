import type { DesktopMachines, MachineSummary } from "./interface";

/*
  What the page knows of the machines: the list with each machine's state, and why the saved
  connections could not be read. It is built on the desktop interface's `machines` part, and
  does not exist in a plain browser.
*/

export interface MachinesState {
  /** Empty until the first list arrives. This computer is always first after that. */
  machines: readonly MachineSummary[];
  storeProblem: string | null;
}

export interface MachinesStore {
  /** The desktop interface's part, for the actions. */
  desktop: DesktopMachines;
  get(): MachinesState;
  subscribe(listener: () => void): () => void;
  /** Starts following the part. Returns a stop. */
  start(): () => void;
}

export function createMachinesStore(desktop: DesktopMachines): MachinesStore {
  let state: MachinesState = { machines: [], storeProblem: null };
  const listeners = new Set<() => void>();
  const set = (change: Partial<MachinesState>) => {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  };
  return {
    desktop,
    get: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start() {
      let stopped = false;
      // A change reported while the list is on its way is newer.
      let changed = false;
      const stopChanges = desktop.onChange((machines) => {
        changed = true;
        set({ machines });
      });
      void desktop.list().then((machines) => {
        if (!stopped && !changed) set({ machines });
      });
      void desktop.storeProblem().then((storeProblem) => {
        if (!stopped) set({ storeProblem });
      });
      return () => {
        stopped = true;
        stopChanges();
      };
    },
  };
}

import type { DesktopBrowser } from "../browser/desktop";
import { closeMachineDrafts, deleteMachineDrafts } from "../composer/drafts";
import { dropMissingCommitDrafts } from "../git";
import { followServerIds } from "./computer";
import type { DesktopMachines, MachineSummary } from "./interface";

export interface MachinesState {
  loaded?: boolean;
  machines: readonly MachineSummary[];
  storeProblem: string | null;
}

export interface MachinesStore {
  sample?: boolean;
  sampleBrowser?: DesktopBrowser;
  desktop: DesktopMachines;
  get(): MachinesState;
  subscribe(listener: () => void): () => void;
  start(): () => void;
}

export function createMachinesStore(desktop: DesktopMachines): MachinesStore {
  let state: MachinesState = { machines: [], storeProblem: null };
  const listeners = new Set<() => void>();
  const set = (change: Partial<MachinesState>) => {
    if (change.machines) {
      followServerIds(state.machines, change.machines);
      for (const { id, route, active, serverId } of state.machines) {
        const next = change.machines.find((row) => row.id === id);
        if (!next) {
          deleteMachineDrafts(id);
        } else if (serverId && next.serverId && serverId !== next.serverId) {
          dropMissingCommitDrafts((session) => !session.startsWith(id + "/"));
          closeMachineDrafts(id);
        } else if (active && !next.active) {
          closeMachineDrafts(id, true);
        } else if (route !== next.route) closeMachineDrafts(id);
      }
    }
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
      let newerListSeen = false;
      const stopChanges = desktop.onChange((machines) => {
        newerListSeen = true;
        set({ machines, loaded: true });
      });
      void desktop.list().then((machines) => {
        if (!stopped && !newerListSeen) set({ machines, loaded: true });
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

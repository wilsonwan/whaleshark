import { useSyncExternalStore } from "react";
import { showToolsTab } from "../shell";

export interface ShownTask {
  /** The id of its timeline item. */
  id: string;
}

let shown: ShownTask | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const read = () => shown;

/** Opens the Subagents tab with the report of one subagent that has no session of its own. */
export function showTask(id: string) {
  selectTask(id);
  showToolsTab("subagents");
}

export function showSubagents() {
  selectTask(null);
  showToolsTab("subagents");
}

export function selectTask(id: string | null) {
  shown = id === null ? null : { id };
  for (const listener of listeners) listener();
}

/** The task last asked for. Asking again gives a new object. */
export const useShownTask = () => useSyncExternalStore(subscribe, read, read);

import { useSyncExternalStore } from "react";
import { updateLayout, withTools } from "../layout/layout";

export type ToolsTab = "git";

let current: ToolsTab = "git";
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getToolsTab(): ToolsTab {
  return current;
}

export function useToolsTab(): ToolsTab {
  return useSyncExternalStore(subscribe, getToolsTab, getToolsTab);
}

export function showToolsTab(tab: ToolsTab) {
  if (tab !== current) {
    current = tab;
    for (const listener of listeners) listener();
  }
  updateLayout((state, window) => withTools(state, true, window));
}

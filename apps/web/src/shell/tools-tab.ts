import { useSyncExternalStore } from "react";
import { updateLayout, withTools } from "../layout/layout";

/** The tabs of the tools pane. A later tool is one more value here and one more entry in the pane. */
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

/** Chooses a tab of the tools pane and shows the pane. */
export function showToolsTab(tab: ToolsTab) {
  if (tab !== current) {
    current = tab;
    for (const listener of listeners) listener();
  }
  updateLayout((state, window) => withTools(state, true, window));
}

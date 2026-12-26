import { useSyncExternalStore } from "react";
import type { View } from "../history/history";
import { updateLayout, withTools } from "../layout/layout";

export type ToolsTab =
  | "git"
  | "changes"
  | "pull-request"
  | "files"
  | "browser"
  | "device"
  | "subagents"
  | "side-chat"
  | `page:${string}`;

let current: ToolsTab = "git";
const listeners = new Set<() => void>();

export function subscribeToolsTab(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getToolsTab(): ToolsTab {
  return current;
}

export function useToolsTab(): ToolsTab {
  return useSyncExternalStore(subscribeToolsTab, getToolsTab, getToolsTab);
}

export function selectToolsTab(tab: ToolsTab) {
  if (tab !== current) {
    current = tab;
    for (const listener of listeners) listener();
  }
}
let shows = 0;

/** How many times a tab was asked for with `showToolsTab`. */
export function getToolsTabShows(): number {
  return shows;
}

export function showToolsTab(tab: ToolsTab) {
  shows++;
  selectToolsTab(tab);
  for (const listener of listeners) listener();
  updateLayout((state) => withTools(state, true));
}

export function hideToolsPane() {
  updateLayout((state) => withTools(state, false));
}

const ownPane: ReadonlySet<View["kind"]> = new Set([
  "forge",
  "webhooks",
  "schedules",
  "missions",
  "mission",
  "settings",
]);
export const toolsPaneFits = (view: View) => !ownPane.has(view.kind);

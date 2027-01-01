import { createContext, useContext, useSyncExternalStore } from "react";
import { currentView, getHistory, type View } from "../history/history";
import { getLayout, updateLayout, withTools } from "../layout/layout";

export type ToolsTab =
  | "git"
  | "changes"
  | "pull-request"
  | "files"
  | "browser"
  | "device"
  | "subagents"
  | "side-chat"
  | `side-chat:${string}`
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

let opensQuietly = false;

/** Whether the pane that just opened leaves the focus where it is. Answers so once. */
export function takeQuietOpening() {
  const quietly = opensQuietly;
  opensQuietly = false;
  return quietly;
}

const inProject = () => currentView(getHistory()).kind === "mission";

/** Does nothing on the page of a project, which has no tools pane. */
export function showToolsTab(tab: ToolsTab, { keepFocus = false } = {}) {
  if (inProject()) return;
  opensQuietly = keepFocus && !getLayout().state.tools;
  shows++;
  selectToolsTab(tab);
  for (const listener of listeners) listener();
  updateLayout((state) => withTools(state, true));
}

/** Does nothing on the page of a project, which has no tools pane. */
export function hideToolsPane() {
  if (inProject()) return;
  updateLayout((state) => withTools(state, false));
}

/** Whether the tools pane can stand beside a conversation. */
export const ToolsPaneBeside = createContext(true);
export const useToolsPaneBeside = () => useContext(ToolsPaneBeside);

const ownPane: ReadonlySet<View["kind"]> = new Set([
  "forge",
  "webhooks",
  "schedules",
  "missions",
  "mission",
  "settings",
]);
export const toolsPaneFits = (view: View) => !ownPane.has(view.kind);

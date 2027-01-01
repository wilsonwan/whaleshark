import { useSyncExternalStore } from "react";
import { currentView, getHistory, subscribeHistory } from "../history/history";
import { getToolsTab, showToolsTab, subscribeToolsTab } from "../shell/tools-tab";
import type { BranchCommits } from "../git";
import type { ChangeRange } from "./model";

/** How long a request to show a file waits for Changes to show it. */
export const revealWaitMs = 3000;

export interface Reveal {
  /** The session shown when the request was made, or null outside a session. */
  session: string | null;
  path: string;
  range: ChangeRange;
  commit?: BranchCommits["commits"][number];
  /** Counts the requests, so asking for the same file again scrolls to it again. */
  round: number;
}

let wanted: Reveal | null = null;
let round = 0;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const current = () => wanted;

/** The file Changes was last asked to show, until Changes has shown it. */
export function useReveal(): Reveal | null {
  return useSyncExternalStore(subscribe, current, current);
}

let stopWaiting = () => {};

/**
 * Opens the Changes tab on `range` and scrolls to the file at `path`, in the session shown now.
 * The request ends after `revealWaitMs`, or when another view or tools tab is shown.
 */
export function showInChanges(path: string, range: ChangeRange, commit?: Reveal["commit"]) {
  stopWaiting();
  const view = currentView(getHistory());
  const request: Reveal = {
    session: view.kind === "session" ? view.id : null,
    path,
    range,
    ...(commit && { commit }),
    round: ++round,
  };
  wanted = request;
  for (const listener of listeners) listener();
  showToolsTab("changes");
  const end = () => revealed(request);
  const timer = setTimeout(end, revealWaitMs);
  const stopView = subscribeHistory(() => {
    if (currentView(getHistory()) !== view) end();
  });
  const stopTab = subscribeToolsTab(() => {
    if (getToolsTab() !== "changes") end();
  });
  stopWaiting = () => {
    clearTimeout(timer);
    stopView();
    stopTab();
  };
}

export function revealed(done: Reveal) {
  if (wanted !== done) return;
  wanted = null;
  stopWaiting();
  stopWaiting = () => {};
  for (const listener of listeners) listener();
}

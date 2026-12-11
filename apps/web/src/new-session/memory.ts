import { useSyncExternalStore } from "react";

/*
  What the New session view remembers for this window: what the user typed and has not sent,
  the project and the agent last chosen, and whether a start is on its way. It lives in memory
  only, outside the view, so that it outlives the view's being drawn again.
*/

/** The key the New session composer registers under, which no session's id can equal. */
export const newSessionKey = "";

export interface NewSessionMemory {
  draft: string;
  /** The project last chosen, or of the session last opened. */
  project: string | null;
  /** The agent last chosen. */
  agent: string | null;
  /** True from the moment a start is asked for until the source answers. */
  starting: boolean;
}

const empty: NewSessionMemory = { draft: "", project: null, agent: null, starting: false };

let memory = empty;
const listeners = new Set<() => void>();

export function getMemory(): NewSessionMemory {
  return memory;
}

export function remember(change: Partial<NewSessionMemory>) {
  memory = { ...memory, ...change };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useMemory(): NewSessionMemory {
  return useSyncExternalStore(subscribe, getMemory, getMemory);
}

/** For tests: forgets everything. */
export function resetNewSession() {
  remember(empty);
}

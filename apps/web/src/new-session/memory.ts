import { useSyncExternalStore } from "react";

/** The key the New session composer registers under, which no session's id can equal. */
export const newSessionKey = "";

export interface NewSessionMemory {
  draft: string;
  /** The project last chosen, or of the session last opened. */
  project: string | null;
  agent: string | null;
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

export function resetNewSession() {
  remember(empty);
}

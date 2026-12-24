import { useSyncExternalStore } from "react";

interface Added {
  machine: string;
  /** Whether it is the first of an app that cannot do anything without one. */
  isFirst: boolean;
}

let added: Added | null = null;
const listeners = new Set<() => void>();

function set(next: Added | null) {
  if (added === next) return;
  added = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const read = () => added;

/** The person added this computer here. The app shows its page once, as soon as it is ready. */
export const noteAdded = (machine: string, isFirst = false) => set({ machine, isFirst });

export const addedIsShown = () => set(null);

/** The computer that was added last, until its page was shown. */
export const useAddedComputer = () => useSyncExternalStore(subscribe, read, read);

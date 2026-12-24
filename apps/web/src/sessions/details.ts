import { useSyncExternalStore } from "react";

let asked: string | null = null;
const listeners = new Set<() => void>();

/** Shows the summary of the session with this id on its page, or takes the request back for null. */
export function showDetails(id: string | null) {
  asked = id;
  for (const listener of listeners) listener();
}

/** The session whose summary was asked for and is not shown yet. */
export function useAskedDetails() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => asked,
  );
}

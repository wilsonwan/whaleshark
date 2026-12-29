import { useSyncExternalStore } from "react";

const none: ReadonlyMap<string, string> = new Map();
let caps = none;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Without an argument, no row shows its key. */
export function showPlaceCaps(next: ReadonlyMap<string, string> = none) {
  if (next === caps) return;
  caps = next;
  for (const listener of listeners) listener();
}

export const arePlaceCapsShown = () => caps !== none;

export function usePlaceCap(id: string | null) {
  const cap = () => (id === null ? undefined : caps.get(id));
  return useSyncExternalStore(subscribe, cap, cap);
}

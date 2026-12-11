import { useCallback, useSyncExternalStore } from "react";

/*
  The failure of each session's last send or stop, as the composer shows it, until the user
  types or sends again. It is kept for the life of the page and never stored.
*/

const failures = new Map<string, string>();
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

export function showFailure(session: string, message: string) {
  failures.set(session, message);
  notify();
}

export function clearFailure(session: string) {
  if (failures.delete(session)) notify();
}

export function resetFailures() {
  failures.clear();
  notify();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useFailure(session: string): string | null {
  const read = useCallback(() => failures.get(session) ?? null, [session]);
  return useSyncExternalStore(subscribe, read, read);
}

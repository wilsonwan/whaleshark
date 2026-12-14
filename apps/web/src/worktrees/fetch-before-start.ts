import { useSyncExternalStore } from "react";

const key = "whaleshark.fetchBeforeWorktree";
const listeners = new Set<() => void>();
let fallback = true;

function read() {
  try {
    return localStorage.getItem(key) !== "false";
  } catch {
    return fallback;
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useFetchBeforeWorktree() {
  return useSyncExternalStore(subscribe, read);
}

export function setFetchBeforeWorktree(enabled: boolean) {
  try {
    localStorage.setItem(key, String(enabled));
  } catch {
    fallback = enabled;
  }
  for (const listener of listeners) listener();
}

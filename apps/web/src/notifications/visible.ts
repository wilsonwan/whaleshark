import { useLayoutEffect } from "react";

let visibleKey: string | undefined;
const listeners = new Set<() => void>();

export function visibleSession() {
  return visibleKey;
}

export function onSessionVisible(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useVisibleSession(key: string | undefined) {
  useLayoutEffect(() => {
    if (key === undefined) return;
    visibleKey = key;
    for (const listener of listeners) listener();
    return () => {
      visibleKey = undefined;
    };
  }, [key]);
}

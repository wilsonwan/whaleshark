import { useLayoutEffect } from "react";

const visible = new Map<string, number>();
const listeners = new Set<() => void>();

export const isSessionVisible = (key: string) => visible.has(key);

export function onSessionVisible(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useVisibleSession(key: string | undefined) {
  useLayoutEffect(() => {
    if (key === undefined) return;
    visible.set(key, (visible.get(key) ?? 0) + 1);
    for (const listener of listeners) listener();
    return () => {
      const left = visible.get(key)! - 1;
      if (left) visible.set(key, left);
      else visible.delete(key);
    };
  }, [key]);
}

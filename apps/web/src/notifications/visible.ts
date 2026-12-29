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

const requests = new Map<string, number>();
const requestKey = (session: string, request: string) => JSON.stringify([session, request]);

/** Whether a request of a session is on the screen outside the session's own conversation. */
export const isRequestVisible = (session: string, request: string) =>
  requests.has(requestKey(session, request));

function useCounted(counts: Map<string, number>, key: string | undefined) {
  useLayoutEffect(() => {
    if (key === undefined) return;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    for (const listener of listeners) listener();
    return () => {
      const left = counts.get(key)! - 1;
      if (left) counts.set(key, left);
      else counts.delete(key);
    };
  }, [counts, key]);
}

export const useVisibleRequest = (session: string, request: string, isVisible: boolean) =>
  useCounted(requests, isVisible ? requestKey(session, request) : undefined);

export const useVisibleSession = (key: string | undefined) => useCounted(visible, key);

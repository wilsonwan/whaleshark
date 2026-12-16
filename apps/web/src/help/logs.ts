import { useSyncExternalStore } from "react";

let failure: string | null = null;
const listeners = new Set<() => void>();

function publish(next: string | null) {
  if (next === failure) return;
  failure = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const read = () => failure;

/** Why the logs folder last failed to open, wherever it was opened from; null once it opens. */
export function useLogsFailure(): string | null {
  return useSyncExternalStore(subscribe, read, read);
}

/** Opens the logs folder. Resolves to true when it failed, with the reason kept for `useLogsFailure`. */
export async function openLogs(logs: { open(): Promise<string> }): Promise<boolean> {
  publish(null);
  const reason = await logs.open();
  publish(reason || null);
  return !!reason;
}

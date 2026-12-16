import { useSyncExternalStore } from "react";

let wide = false;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const read = () => wide;

/** True while the tools pane fills the window in place of the conversation. */
export function useToolsWide(): boolean {
  return useSyncExternalStore(subscribe, read, read);
}

export function setToolsWide(next: boolean) {
  if (next === wide) return;
  wide = next;
  for (const listener of listeners) listener();
}

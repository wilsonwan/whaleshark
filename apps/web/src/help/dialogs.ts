import { useSyncExternalStore } from "react";

export type HelpDialog = "shortcuts" | "notes" | "report";

let shown: HelpDialog | null = null;
const listeners = new Set<() => void>();

function publish(next: HelpDialog | null) {
  shown = next;
  for (const listen of listeners) listen();
}

export const openHelp = (dialog: HelpDialog) => publish(dialog);
export const closeHelp = () => publish(null);
export const helpShown = () => shown;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useHelpDialog() {
  return useSyncExternalStore(subscribe, helpShown, helpShown);
}

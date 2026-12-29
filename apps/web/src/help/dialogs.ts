import { useSyncExternalStore } from "react";
import { focusBackTo, paletteInvoker } from "../shell";

export type HelpDialog = "shortcuts" | "notes" | "report";

let shown: HelpDialog | null = null;
let invoker: HTMLElement | null = null;
const listeners = new Set<() => void>();

function publish(next: HelpDialog | null) {
  shown = next;
  for (const listen of listeners) listen();
}

export function openHelp(dialog: HelpDialog) {
  if (shown === null) invoker = paletteInvoker();
  publish(dialog);
}
export const closeHelp = () => publish(null);
/** Where the focus goes when a help dialog closes. */
export const focusAfterHelp = () => focusBackTo(invoker);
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

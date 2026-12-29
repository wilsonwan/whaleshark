import { useSyncExternalStore } from "react";
import { focusBackTo, paletteInvoker } from "./overlays";

let isOpen = false;
let invoker: HTMLElement | null = null;
let isPossible = false;
const listeners = new Set<() => void>();

function set(open: boolean) {
  isOpen = open;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Opens the form for a new project over whatever is on the screen. */
export function openNewProject() {
  if (!isOpen) invoker = paletteInvoker();
  set(true);
}
export const closeNewProject = () => set(false);
/** Where the focus goes when the form closes without a project. */
export const focusAfterNewProject = () => focusBackTo(invoker);
export const useNewProjectOpen = () => useSyncExternalStore(subscribe, () => isOpen);

/** Whether a computer can have a project now. */
export const canStartProject = () => isPossible;
export function setCanStartProject(possible: boolean) {
  isPossible = possible;
}

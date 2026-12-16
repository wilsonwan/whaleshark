import { useSyncExternalStore } from "react";
import { showView } from "../history/history";

const key = "whaleshark.gettingStarted";
const listeners = new Set<() => void>();
let held: boolean | undefined;

/** Whether Getting started was finished or set aside, on this computer. */
export function gettingStartedDone(): boolean {
  try {
    return localStorage.getItem(key) === "done";
  } catch {
    return held ?? false;
  }
}

export function finishGettingStarted(): void {
  held = true;
  try {
    localStorage.setItem(key, "done");
  } catch {
    held = true;
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useGettingStartedDone(): boolean {
  return useSyncExternalStore(subscribe, gettingStartedDone, gettingStartedDone);
}

/** Opens the Getting started page in the centre area. */
export function openGettingStarted(): void {
  showView({ kind: "start" });
}

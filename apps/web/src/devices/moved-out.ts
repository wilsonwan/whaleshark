import { useSyncExternalStore } from "react";
import type { Session } from "../sessions";
import { chooseDevice, sessionDesktop } from "./chosen";

let current: string | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Shows the devices of a session in a window of their own, or closes that window with null. */
export function moveDevicesOut(session: string | null): void {
  if (session === current) return;
  current = session;
  for (const listener of listeners) listener();
}

/** The session whose devices have a window of their own. */
export const useMovedOut = () => useSyncExternalStore(subscribe, () => current);

export function chooseDesktopHere(session: Session) {
  if (current === session.id) moveDevicesOut(null);
  chooseDevice(session, sessionDesktop);
}

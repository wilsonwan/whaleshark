import { useSyncExternalStore } from "react";
import type { Session } from "../sessions";
import { chooseDevice, sessionDesktop } from "./chosen";

interface Floating {
  id: string;
  machine: string;
  device?: string;
}
let current: Floating | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Opens the selected device or session desktop. Pass null to close its window. */
export function moveDevicesOut(session: Floating | null): void {
  if (session === current) return;
  current = session;
  for (const listener of listeners) listener();
}

export const useMovedOut = () => useSyncExternalStore(subscribe, () => current);

export function chooseDesktopHere(session: Session) {
  if (current?.id === session.id && !current.device) moveDevicesOut(null);
  chooseDevice(session, sessionDesktop);
}

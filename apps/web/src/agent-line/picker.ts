import { useSyncExternalStore } from "react";
import { openedSession } from "../sessions/current";
import type { SessionSource } from "../sessions/data";
import { closePalette, getOverlays } from "../shell/overlays";

interface Picker {
  source: SessionSource;
  session: string;
  open: () => HTMLElement | null;
}

let enabled: Picker | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function setPicker(picker: Picker | null) {
  enabled = picker;
  for (const listener of listeners) listener();
}

export function registerAgentPicker(picker: Picker) {
  setPicker(picker);
  return () => {
    if (enabled === picker) setPicker(null);
  };
}

function currentPicker() {
  const opened = openedSession();
  return opened && enabled?.source === opened.source && enabled.session === opened.session.id
    ? enabled
    : null;
}

export const agentPickerAvailable = () => currentPicker() !== null;

export function useAgentPickerAvailable() {
  return useSyncExternalStore(subscribe, agentPickerAvailable, agentPickerAvailable);
}

export function openAgentPicker() {
  const picker = currentPicker();
  if (!picker) return;
  if (getOverlays().palette) {
    closePalette({ focus: () => (currentPicker() === picker ? picker.open() : null) });
  } else picker.open()?.focus();
}

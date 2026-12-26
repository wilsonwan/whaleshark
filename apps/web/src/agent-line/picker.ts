import { useSyncExternalStore } from "react";
import { openedSession } from "../sessions/current";
import type { SessionSource } from "../sessions";
import { closePalette, getOverlays } from "../shell/overlays";

export type PickerChoice = "model" | "effort" | "permissions";

interface Picker {
  source: SessionSource;
  session: string | undefined;
  canSwitch: boolean;
  effort: boolean;
  permissions: boolean;
  open: (choice: PickerChoice) => HTMLElement | null;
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
  if (enabled && !enabled.session) return enabled;
  const opened = openedSession();
  return opened && enabled?.source === opened.source && enabled.session === opened.session.id
    ? enabled
    : null;
}

export function pickerAvailable(choice: PickerChoice) {
  const picker = currentPicker();
  return !!picker && (choice === "model" || picker[choice]);
}

export const agentPickerAvailable = () => !!currentPicker()?.canSwitch;

export function useAgentPickerAvailable() {
  return useSyncExternalStore(subscribe, currentPicker, currentPicker);
}

export function openAgentPicker(choice: PickerChoice = "model") {
  const picker = currentPicker();
  if (!picker || !pickerAvailable(choice)) return;
  if (getOverlays().palette) {
    closePalette({ focus: () => (currentPicker() === picker ? picker.open(choice) : null) });
  } else picker.open(choice)?.focus();
}

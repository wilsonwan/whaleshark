import { useSyncExternalStore } from "react";
import { subscribeCurrentConversation } from "../sessions/conversations";
import { currentConversation } from "../sessions/current";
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

const registered = new Set<Picker>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  const stop = subscribeCurrentConversation(listener);
  return () => {
    stop();
    listeners.delete(listener);
  };
}

function changed() {
  for (const listener of listeners) listener();
}

export function registerAgentPicker(picker: Picker) {
  registered.add(picker);
  changed();
  return () => {
    registered.delete(picker);
    changed();
  };
}

function currentPicker() {
  const pickers = [...registered];
  const ofNewSession = pickers.findLast(({ session }) => !session);
  if (ofNewSession) return ofNewSession;
  const current = currentConversation();
  return (
    (current &&
      pickers.findLast(
        ({ source, session }) => source === current.source && session === current.session.id,
      )) ??
    null
  );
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

import { openedSession } from "../sessions/current";
import type { SessionSource } from "../sessions/data";
import { closePalette, getOverlays } from "../shell/overlays";

interface Picker {
  source: SessionSource;
  session: string;
  open: () => HTMLElement | null;
}

let enabled: Picker | null = null;

export function registerAgentPicker(picker: Picker) {
  enabled = picker;
  return () => {
    if (enabled === picker) enabled = null;
  };
}

function currentPicker() {
  const opened = openedSession();
  return opened && enabled?.source === opened.source && enabled.session === opened.session.id
    ? enabled
    : null;
}

export const agentPickerAvailable = () => currentPicker() !== null;

export function openAgentPicker() {
  const picker = currentPicker();
  if (!picker) return;
  if (getOverlays().palette) {
    closePalette({ focus: () => (currentPicker() === picker ? picker.open() : null) });
  } else picker.open()?.focus();
}

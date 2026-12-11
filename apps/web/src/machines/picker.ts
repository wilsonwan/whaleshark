import { useSyncExternalStore } from "react";
import { getLayout, toggleSidebar } from "../layout/layout";

let open = false;
const listeners = new Set<() => void>();

function publish(next: boolean) {
  if (next === open) return;
  open = next;
  for (const listener of listeners) listener();
}

export function setPickerOpen(next: boolean) {
  publish(next);
}

export function openPicker() {
  if (!getLayout().state.sidebar) toggleSidebar();
  publish(true);
}

export function usePickerOpen(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => open,
    () => open,
  );
}

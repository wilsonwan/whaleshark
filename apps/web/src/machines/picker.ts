import { useSyncExternalStore } from "react";
import { getLayout, toggleSidebar } from "../layout/layout";

/*
  Whether the machine picker's menu is open. The picker's own button, its keyboard shortcut and
  the command palette all open it, so it is kept here and not in the picker.
*/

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

/** Opens the picker, showing the sidebar it sits in first when that is hidden. */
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

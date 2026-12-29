import { useLayoutEffect, useSyncExternalStore } from "react";
import { getLayout, toolsOverlay } from "./layout";

let wide = false;
let fullScreenDialogs = 0;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const read = () => wide;

/** True while the tools pane fills the window in place of the conversation. */
export function useToolsWide(): boolean {
  return useSyncExternalStore(subscribe, read, read);
}

export function setToolsWide(next: boolean) {
  if (next === wide) return;
  wide = next;
  notify();
}

function notify() {
  for (const listener of listeners) listener();
}

export function useFullScreenDialog() {
  useLayoutEffect(() => {
    fullScreenDialogs++;
    notify();
    return () => {
      fullScreenDialogs--;
      notify();
    };
  }, []);
}

const dialogOpen = () => fullScreenDialogs > 0;

export function useFullScreenDialogOpen() {
  return useSyncExternalStore(subscribe, dialogOpen, dialogOpen);
}

/** Whether a dialog that fills the window or the sidebar lies over the page. */
export const pageCovered = () => dialogOpen() || getLayout().state.sidebarOver;

export function sessionCovered() {
  const { state, window } = getLayout();
  return pageCovered() || (state.tools && (wide || toolsOverlay(window)));
}

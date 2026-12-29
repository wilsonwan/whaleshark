import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import { getLayout, toolsOverlay } from "./layout";

let wide = false;
const fullScreenDialogs: object[] = [];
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

/** Says that a dialog covers the page. Gives whether no other one lies over it. */
export function useFullScreenDialog() {
  const [self] = useState(() => ({}));
  useLayoutEffect(() => {
    fullScreenDialogs.push(self);
    notify();
    return () => {
      fullScreenDialogs.splice(fullScreenDialogs.indexOf(self), 1);
      notify();
    };
  }, [self]);
  const isOnTop = () => fullScreenDialogs.at(-1) === self;
  return useSyncExternalStore(subscribe, isOnTop, isOnTop);
}

const dialogOpen = () => fullScreenDialogs.length > 0;

export function useFullScreenDialogOpen() {
  return useSyncExternalStore(subscribe, dialogOpen, dialogOpen);
}

/** Whether a dialog that fills the window or the sidebar lies over the page. */
export const pageCovered = () => dialogOpen() || getLayout().state.sidebarOver;

export function sessionCovered() {
  const { state, window } = getLayout();
  return pageCovered() || (state.tools && (wide || toolsOverlay(window)));
}

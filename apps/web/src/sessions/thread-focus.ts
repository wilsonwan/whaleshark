import { useSyncExternalStore } from "react";

/** The focus that is to go to a thread, or to its row in the list, once that is there. */
export interface ThreadFocus {
  project: string;
  thread: string;
  /** The thread is what it asks, else its message box. The box is that box, also when it asks. */
  on: "thread" | "box" | "list";
  /** In the list, the rows that get it instead of its own, the first that is there. */
  next?: readonly string[];
  /** What had the focus. When something else has it later, the person moved it. */
  from: Element | null;
}

let wanted: ThreadFocus | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const wantedThreadFocus = () => wanted;

export function wantThreadFocus(next: ThreadFocus | null) {
  if (next === wanted) return;
  wanted = next;
  for (const listener of listeners) listener();
}

export const useWantedThreadFocus = () =>
  useSyncExternalStore(subscribe, wantedThreadFocus, wantedThreadFocus);

/** Whether the person left the focus where it was, or it was lost with what had it. */
export function isFocusUnmoved({ from }: ThreadFocus) {
  const now = document.activeElement;
  return now === null || now === document.body || now === from;
}

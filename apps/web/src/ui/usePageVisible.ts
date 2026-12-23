import { useSyncExternalStore } from "react";

function subscribe(listener: () => void) {
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
}

/** False while the window is hidden, as when it is minimised or behind another tab. */
export const usePageVisible = () =>
  useSyncExternalStore(subscribe, () => document.visibilityState !== "hidden");

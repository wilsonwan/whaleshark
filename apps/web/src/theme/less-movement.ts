import { useSyncExternalStore } from "react";

const query = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)");

/** Whether the system asks for less movement, which stops every transition. */
export const asksForLessMovement = () => query()?.matches ?? false;

function subscribe(listener: () => void) {
  const system = query();
  system?.addEventListener("change", listener);
  return () => system?.removeEventListener("change", listener);
}

export function useLessMovement() {
  return useSyncExternalStore(subscribe, asksForLessMovement, () => false);
}

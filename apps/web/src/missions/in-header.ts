import { useSyncExternalStore } from "react";

/** What the name of the open project does, and for which one. */
interface InHeader {
  doing: "rename" | "look";
  key: string;
}

let shown: InHeader | undefined;
const listeners = new Set<() => void>();

/** Turns the name in the header into a field, or opens what the icon there opens. */
export function doInHeader(next: InHeader | undefined) {
  shown = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useInHeader(key: string) {
  const now = useSyncExternalStore(subscribe, () => shown);
  return now?.key === key ? now.doing : undefined;
}

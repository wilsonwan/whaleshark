import { useSyncExternalStore } from "react";
import { showToolsTab } from "../shell/tools-tab";
import type { ChangeRange } from "./model";

export interface Reveal {
  path: string;
  range: ChangeRange;
  /** Counts the requests, so asking for the same file again scrolls to it again. */
  round: number;
}

let wanted: Reveal | null = null;
let round = 0;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const current = () => wanted;

/** The file Changes was last asked to show, until Changes has shown it. */
export function useReveal(): Reveal | null {
  return useSyncExternalStore(subscribe, current, current);
}

/** Opens the Changes tab on `range` and scrolls to the file at `path`. */
export function showInChanges(path: string, range: ChangeRange) {
  wanted = { path, range, round: ++round };
  for (const listener of listeners) listener();
  showToolsTab("changes");
}

export function revealed(done: Reveal) {
  if (wanted !== done) return;
  wanted = null;
  for (const listener of listeners) listener();
}

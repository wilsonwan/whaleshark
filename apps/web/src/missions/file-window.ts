import type { MissionLibraryEntry } from "@whaleshark/protocol";
import { useSyncExternalStore } from "react";

/** A file of a project that is open over the page. */
export interface OpenedFile {
  /** The key of the project. */
  project: string;
  /** The file as it was when it was opened. */
  entry: MissionLibraryEntry;
  /** What gets the focus back, by the id of the file that was shown last. */
  opener: (entry: string) => HTMLElement | null;
}

let opened: OpenedFile | undefined;
const listeners = new Set<() => void>();

function change(next: OpenedFile | undefined) {
  if (next === opened) return;
  opened = next;
  for (const listener of listeners) listener();
}

export const openFile = (file: OpenedFile) => change(file);
export const closeFile = () => change(undefined);

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useOpenedFile(project: string): OpenedFile | undefined {
  const read = () => (opened?.project === project ? opened : undefined);
  return useSyncExternalStore(subscribe, read, read);
}

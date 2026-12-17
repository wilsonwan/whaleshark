import { useSyncExternalStore } from "react";

const key = "whaleshark.notes-read";
const listeners = new Set<() => void>();

function read() {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Remembers that the notes of `version` were read. */
export function markNotesRead(version: string) {
  try {
    localStorage.setItem(key, version);
  } catch {
    return;
  }
  for (const listen of listeners) listen();
}

/**
 * Whether `version` was installed over another version and its notes are not read yet. The first
 * version seen counts as read, so a new install shows nothing.
 */
export function notesUnread(version: string | undefined) {
  if (!version) return false;
  const last = read();
  if (last === null) {
    markNotesRead(version);
    return false;
  }
  return last !== version;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useNotesUnread(version: string | undefined) {
  return useSyncExternalStore(subscribe, () => notesUnread(version));
}

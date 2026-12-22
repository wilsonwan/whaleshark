import { useSyncExternalStore } from "react";
import { readSavedSetting, watchSavedSettings, writeSavedSetting } from "../saved-settings/store";

/** Remembers that the notes of `version` were read. */
export function markNotesRead(version: string) {
  writeSavedSetting("shown.notes", version);
}

/**
 * Whether `version` was installed over another version and its notes are not read yet. The first
 * version seen counts as read, so a new install shows nothing.
 */
export function notesUnread(version: string | undefined) {
  if (!version) return false;
  const last = readSavedSetting("shown.notes");
  if (last === null) {
    markNotesRead(version);
    return false;
  }
  return last !== version;
}

const watch = (listener: () => void) => watchSavedSettings(["shown.notes"], listener);

export function useNotesUnread(version: string | undefined) {
  return useSyncExternalStore(watch, () => notesUnread(version));
}

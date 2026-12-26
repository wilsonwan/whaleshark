import { useSyncExternalStore } from "react";

let renaming: string | null = null;
const listeners = new Set<() => void>();

/** Turns the title in the header into a field for the session with this id, or back for null. */
export function renameInHeader(id: string | null) {
  renaming = id;
  for (const listener of listeners) listener();
}

export const headerRename = () => renaming;

export function useHeaderRename() {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, headerRename);
}

export type GiveTitle = (id: string, text: string, expected: string) => Promise<boolean>;

let give: GiveTitle | null = null;

/** Lets the session lists give a title for the header. The returned function withdraws them. */
export function provideGiveTitle(next: GiveTitle) {
  give = next;
  return () => {
    if (give === next) give = null;
  };
}

/** Gives a session a title as renaming its row does: an empty or unchanged one is left out. */
export function giveTitle(id: string, text: string, expected: string) {
  return give?.(id, text, expected) ?? Promise.resolve(true);
}

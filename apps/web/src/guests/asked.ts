import { useSyncExternalStore } from "react";

interface Asked {
  /** The session that a link is made for in the dialog. */
  sharing: { session: string; invoker: () => HTMLElement | null } | null;
  /** The session whose guests are to be shown and are not shown yet. */
  showing: string | null;
}

let asked: Asked = { sharing: null, showing: null };
const listeners = new Set<() => void>();

function change(next: Partial<Asked>) {
  asked = { ...asked, ...next };
  for (const listener of listeners) listener();
}

/** Opens the dialog in which a link to a session is made, or closes it for null. */
export const share = (sharing: Asked["sharing"]) => change({ sharing });

/** Lists the guests of a session in the head of its page, or takes that back for null. */
export const showGuests = (showing: string | null) => change({ showing });

export const useAsked = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => asked,
  );

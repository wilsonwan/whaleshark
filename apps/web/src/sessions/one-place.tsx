import {
  createContext,
  useContext,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

let taken: string | null = null;
const listeners = new Set<() => void>();

function take(next: string | null) {
  if (next === taken) return;
  taken = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const TakenFromPage = createContext<string | null>(null);

/**
 * Holds every conversation that a window over the page may take. What it says goes through a
 * context, because a hidden `Activity` keeps what it holds without its subscriptions.
 */
export function TakeableConversations({ children }: { children: ReactNode }) {
  const session = useSyncExternalStore(
    subscribe,
    () => taken,
    () => null,
  );
  return <TakenFromPage.Provider value={session}>{children}</TakenFromPage.Provider>;
}

/** Whether a window has the conversation that the page would draw here. */
export const useIsTaken = (session: string) => useContext(TakenFromPage) === session;

/** Whether a window over the page shows the conversation of a session. */
export const isTaken = (session: string) => taken === session;

const isDrawn = (session: string) =>
  document.querySelector(`[data-conversation="${CSS.escape(session)}"]`) !== null;

/**
 * Takes the conversation of a session from the page for as long as the caller is drawn. False
 * until the page has let go of it.
 */
export function useTakenConversation(session: string): boolean {
  const [free, setFree] = useState<string>();
  useLayoutEffect(() => {
    take(session);
    const observer = new MutationObserver(look);
    function look() {
      if (isDrawn(session)) return;
      observer.disconnect();
      setFree(session);
    }
    observer.observe(document.body, { childList: true, subtree: true });
    look();
    return () => {
      observer.disconnect();
      if (taken === session) take(null);
    };
  }, [session]);
  return free === session;
}

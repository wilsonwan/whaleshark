import { openedSession } from "../sessions/current";
import type { Session } from "../sessions/model";
import { createGitStore, type GitStore } from "./store";
import type { GitSource } from "./source";

/*
  The one store of the session open in the centre. Asking for another session's store retires
  the one held, so what its answers bring never shows in the new session's view. Coming back to
  a session gives a new store, which reads the status again.
*/

let held: { source: GitSource; session: string; store: GitStore } | null = null;
let commandSource: GitSource | null = null;

/** The store of a session, made when it is first asked for. */
export function gitStoreFor(source: GitSource, session: string): GitStore {
  if (held && held.source === source && held.session === session) return held.store;
  held?.store.dispose();
  const store = createGitStore(source, session);
  held = { source, session, store };
  return store;
}

/** Retires the store held, as when no session is open. */
export function retireGitStore() {
  held?.store.dispose();
  held = null;
}

/** Called by the tools pane as it starts and stops, so that commands can reach the source. */
export function setGitCommandSource(next: GitSource | null) {
  commandSource = next;
}

/** The store of the session the centre area shows, with the session, or null when none is open. */
export function openedGit(): { store: GitStore; session: Session } | null {
  const opened = openedSession();
  if (!opened || !commandSource) return null;
  return { store: gitStoreFor(commandSource, opened.session.id), session: opened.session };
}

import { openedSession } from "../sessions/current";
import type { Session } from "../sessions/model";
import { createGitStore, type GitStore } from "./store";
import type { GitSource } from "./source";

let held: { machine: string; source: GitSource; session: string; store: GitStore } | null = null;
let commandSource: GitSource | null = null;

/** Disposes the store held for any other session or source. */
export function gitStoreFor(source: GitSource, session: string): GitStore {
  const machine = source.machine();
  if (held && held.machine === machine && held.source === source && held.session === session)
    return held.store;
  held?.store.dispose();
  const store = createGitStore(source, session);
  held = { machine, source, session, store };
  return store;
}

export function retireGitStore() {
  held?.store.dispose();
  held = null;
}

export function setGitCommandSource(next: GitSource | null) {
  commandSource = next;
}

export function openedGit(): { store: GitStore; session: Session } | null {
  const opened = openedSession();
  if (!opened || !commandSource) return null;
  return { store: gitStoreFor(commandSource, opened.session.id), session: opened.session };
}

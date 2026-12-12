import { useEffect, useRef, useSyncExternalStore } from "react";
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

export function useGitDirectory(source: GitSource, session: Session | null) {
  const machine = useSyncExternalStore(source.subscribeConnection, source.machine, source.machine);
  const id = session?.id;
  const summary = JSON.stringify(session?.pullRequest);
  const linked = !!session?.pullRequest;
  const previous = useRef<{
    source: GitSource;
    machine: string;
    id?: string;
    summary: string;
  } | null>(null);
  useEffect(() => {
    const last = previous.current;
    previous.current = { source, machine, id, summary };
    if (!id) return;
    const sameSession = last?.source === source && last.machine === machine && last.id === id;
    if (sameSession && last.summary === summary) return;
    const store = gitStoreFor(source, id);
    if (sameSession || (!store.isAttached() && linked)) store.readPullRequest("directory");
  }, [source, machine, id, summary, linked]);
}

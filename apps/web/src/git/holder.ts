import { useEffect, useRef, useSyncExternalStore } from "react";
import { openedSession } from "../sessions/current";
import { isWithoutFolder, folderOwner, type Session } from "../sessions";
import { createGitStore, type GitStore } from "./store";
import type { GitSource } from "./source";

let held: {
  machine: string;
  source: GitSource;
  session: string;
  branch?: string;
  store: GitStore;
} | null = null;
let commandSource: GitSource | null = null;

/** Disposes the store held for any other session or source. */
export function gitStoreFor(source: GitSource, session: string, branch?: string): GitStore {
  const machine = source.machine();
  if (
    held &&
    held.machine === machine &&
    held.source === source &&
    held.session === session &&
    held.branch === branch
  )
    return held.store;
  held?.store.dispose();
  const store = createGitStore(source, session);
  held = { machine, source, session, branch, store };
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
  if (
    !opened ||
    !commandSource ||
    isWithoutFolder(opened.source.getState(), opened.session.project)
  )
    return null;
  return {
    store: gitStoreFor(
      commandSource,
      opened.session.id,
      folderOwner(opened.session, opened.source.getState()?.sessions).worktree?.branch,
    ),
    session: opened.session,
  };
}

export function useGitDirectory(source: GitSource, session: Session | null, branch?: string) {
  const machine = useSyncExternalStore(source.subscribeConnection, source.machine, source.machine);
  const id = session?.id;
  const summary = JSON.stringify(session?.pullRequest);
  const linked = !!session?.pullRequest;
  const previous = useRef<{
    source: GitSource;
    machine: string;
    id?: string;
    branch?: string;
    summary: string;
  } | null>(null);
  useEffect(() => {
    const last = previous.current;
    previous.current = { source, machine, id, branch, summary };
    if (!id) return;
    const sameSession =
      last?.source === source &&
      last.machine === machine &&
      last.id === id &&
      last.branch === branch;
    if (sameSession && last.summary === summary) return;
    const store = gitStoreFor(source, id, branch);
    if (sameSession || (!store.isAttached() && linked)) store.readPullRequest("directory");
  }, [source, machine, id, branch, summary, linked]);
}

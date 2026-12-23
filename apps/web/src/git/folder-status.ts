import { useEffect, useSyncExternalStore } from "react";
import { agentRunning, folderOwner, useSourceState, type Session } from "../sessions";
import { gitStoreFor } from "./holder";
import { branchLine } from "./model";
import { useGitConnection, useGitSource } from "./source";

/**
  The folder a session works in and the branch it is on, each null while it is not known. It is read
  again when the window gets the focus and when the agent stops.
*/
export function useSessionFolderStatus(session: Session) {
  const source = useGitSource();
  const connection = useGitConnection();
  const { worktree } = folderOwner(session, useSourceState()?.sessions);
  const store = gitStoreFor(source, session.id, worktree?.branch);
  const running = agentRunning(session);
  useEffect(() => {
    if (connection === null) return;
    const refresh = () => {
      if (!store.isAttached()) store.refresh();
    };
    if (!running || store.getSnapshot().status.kind === "loading") refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [connection, running, store]);
  const { status } = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const read =
    status.kind === "shown" ? status.status : status.kind === "failed" ? status.lastShown : null;
  return {
    folder: read?.folder ?? null,
    branch: read?.repository ? branchLine(read.repository).name : (worktree?.branch ?? null),
    worktree: !!worktree,
  };
}

import { useEffect, useSyncExternalStore } from "react";
import { agentRunning, folderOwner, useFromSource, type Session } from "../sessions";
import { gitStoreFor } from "./holder";
import { branchLine } from "./model";
import { type GitStatus, useGitConnection, useGitSource } from "./source";

const skip = () => () => {};
const empty = () => undefined;

/**
  What Git last said of the folder a session works in, null while it is not known. It is read again
  when the window gets the focus and when the agent stops.
*/
export function useSessionGitStatus(session: Session, enabled = true): GitStatus | null {
  const source = useGitSource();
  const connection = useGitConnection();
  const worktree = useFromSource((state) => folderOwner(session, state?.sessions).worktree);
  const store = enabled ? gitStoreFor(source, session.id, session.project, worktree?.branch) : null;
  const running = agentRunning(session);
  useEffect(() => {
    if (!store || connection === null) return;
    const refresh = () => {
      if (!store.isAttached()) store.refresh();
    };
    if (!running || store.getSnapshot().status.kind === "loading") refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [connection, running, store]);
  const status = useSyncExternalStore(
    store?.subscribe ?? skip,
    store?.getSnapshot ?? empty,
  )?.status;
  if (!status) return null;
  return status.kind === "shown"
    ? status.status
    : status.kind === "failed"
      ? status.lastShown
      : null;
}

/** The folder a session works in and the branch it is on, each null while it is not known. */
export function useSessionFolderStatus(session: Session, enabled = true) {
  const worktree = useFromSource((state) => folderOwner(session, state?.sessions).worktree);
  const read = useSessionGitStatus(session, enabled);
  return {
    root: read?.repository?.root,
    folder: read?.folder ?? null,
    branch: read?.repository ? branchLine(read.repository).name : (worktree?.branch ?? null),
    worktree: !!worktree,
  };
}

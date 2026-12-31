import { worktreeRestoreFeature } from "@whaleshark/protocol";
import { hasFeature, type ConnectionStatus, type Session } from "../sessions";
import { agentRunning } from "../sessions/current";

export function canRestoreWorktree(session: Session, connection: ConnectionStatus) {
  const tree = session.worktree;
  return (
    (tree?.state === "missing" || (tree?.state === "removed" && tree.cleaned === true)) &&
    !agentRunning(session) &&
    connection.source === "server" &&
    hasFeature(connection, worktreeRestoreFeature)
  );
}

/** Why nothing can be sent to the session because of its worktree, if anything stops it. */
export function worktreeBlock(session: Pick<Session, "worktree">): string | undefined {
  const tree = session.worktree?.state;
  if (tree === "missing")
    return "Whaleshark can’t find this session’s worktree. Check its folder or start a new session.";
  if (tree === "removed") return "The worktree was removed.";
  return undefined;
}

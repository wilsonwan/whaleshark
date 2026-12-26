import type { Session } from "../sessions";

/** Why nothing can be sent to the session because of its worktree, if anything stops it. */
export function worktreeBlock(session: Pick<Session, "worktree">): string | undefined {
  const tree = session.worktree?.state;
  if (tree === "missing")
    return "Whaleshark can’t find this session’s worktree. Check its folder or start a new session.";
  if (tree === "removed") return "The worktree was removed.";
  return undefined;
}

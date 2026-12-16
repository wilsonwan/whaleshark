import type { Session } from "../sessions/model";

/** Why nothing can be sent to the session because of its worktree, if anything stops it. */
export function worktreeBlock(session: Pick<Session, "worktree">): string | undefined {
  const tree = session.worktree?.state;
  if (tree === "missing") return "The worktree is missing.";
  if (tree === "removed") return "The worktree was removed.";
  return undefined;
}

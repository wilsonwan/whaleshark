import { folderOwner, type Session } from "../sessions/model";

export type GoneWorktree = "missing" | "removed";

export const goneWorktreeText: Record<GoneWorktree, string> = {
  removed: "This session's worktree was removed.",
  missing: "This session's worktree is gone.",
};

/** How the worktree a session works in is gone, or undefined while it is there or it has none. */
export function goneWorktree(session: Session, sessions?: readonly Session[]) {
  const state = folderOwner(session, sessions).worktree?.state;
  return state === "ready" ? undefined : state;
}

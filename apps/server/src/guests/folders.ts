import type { DatabaseSync } from "node:sqlite";
import { folderOwner } from "../session-store.ts";

/** The folders a session works in, the innermost first. Paths in them may be shown to a guest. */
export function foldersOf(
  db: DatabaseSync,
  projects: { get(id: string): { path: string } | undefined },
  session: string,
): string[] {
  const row = db
    .prepare(
      "SELECT s.project_id, w.folder, w.session_folder FROM sessions s LEFT JOIN worktrees w ON w.id = s.worktree_id WHERE s.id = ?",
    )
    .get(folderOwner(db, session));
  const project = projects.get(String(row?.project_id))?.path;
  return [row?.session_folder, row?.folder, project].filter((path) => typeof path === "string");
}

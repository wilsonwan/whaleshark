import type { DatabaseSync } from "node:sqlite";

export const projectIdentityKey = (id: string) => "projectIdentity/" + id;

export function saveProjectIdentity(db: DatabaseSync, id: string, value: string) {
  db.prepare(
    "INSERT INTO settings (name,value) VALUES (?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value WHERE value<>excluded.value",
  ).run(projectIdentityKey(id), value);
}

/** What a removal deleted from the database, whose files go after the commit. */
export interface DeletedProjectRecords {
  sessions: string[];
  archived: number;
  attachments: string[];
  pages: string[];
}

/** The ids of a project's sessions, archived ones included. */
export function projectSessionIds(db: DatabaseSync, project: string): string[] {
  return db
    .prepare("SELECT id FROM sessions WHERE project_id = ? ORDER BY rowid")
    .all(project)
    .map((row) => String(row.id));
}

/** Whether a project's row is kept as removed. */
export function isRemovedProject(db: DatabaseSync, project: string): boolean {
  const row = db.prepare("SELECT removed_at FROM projects WHERE id = ?").get(project);
  return row !== undefined && row.removed_at !== null;
}

/**
 * Deletes a project's sessions and every row they own, its commands, word list and variables, and keeps
 * the project's row as removed, with its name. Usage rows stay, and each session that has some is
 * kept in `removed_sessions` by its agent, its agent's reference and its title. References to the
 * deleted sessions from other projects' rows are cleared. It runs inside the caller's transaction.
 */
export function deleteProjectRecords(
  db: DatabaseSync,
  project: string,
  now: number,
): DeletedProjectRecords {
  const sessions = projectSessionIds(db, project);
  const ofProject = "SELECT id FROM sessions WHERE project_id = ?";
  const archived = Number(
    db
      .prepare(
        "SELECT count(*) AS n FROM sessions WHERE project_id = ? AND archived_at IS NOT NULL",
      )
      .get(project)?.n,
  );
  const attachments = db
    .prepare(`SELECT id FROM attachments WHERE session_id IN (${ofProject})`)
    .all(project)
    .map((row) => String(row.id));
  const pages = db
    .prepare(`SELECT file FROM pages WHERE session_id IN (${ofProject})
      UNION ALL SELECT v.file FROM page_versions v JOIN pages p ON p.id = v.page_id
      WHERE p.session_id IN (${ofProject})`)
    .all(project, project)
    .map((row) => String(row.file));
  const run = (sql: string) => db.prepare(sql).run(project);
  run(`INSERT OR IGNORE INTO removed_sessions (id, agent, agent_reference, title)
    SELECT id, agent, agent_reference, title FROM sessions
    WHERE project_id = ? AND id IN (SELECT session_id FROM usage)`);
  run(`UPDATE sessions SET started_by = NULL
    WHERE started_by IN (${ofProject}) AND project_id <> ?1`);
  run(`UPDATE sessions SET parent_id = NULL
    WHERE parent_id IN (${ofProject}) AND project_id <> ?1`);
  run(`UPDATE queue_entries SET sender = NULL WHERE sender IN (${ofProject})`);
  run(`UPDATE timeline_items SET child_id = NULL WHERE child_id IN (${ofProject})`);
  run(`DELETE FROM attachments WHERE session_id IN (${ofProject})`);
  run(`DELETE FROM pending_subagent_reports WHERE parent_id IN (${ofProject})`);
  run(`DELETE FROM worktree_moves WHERE session_id IN (${ofProject})`);
  run(
    "DELETE FROM settings WHERE name IN (SELECT 'instead:' || id FROM sessions WHERE project_id = ?)",
  );
  run(`DELETE FROM settings WHERE name IN (
    SELECT 'queue-revision:' || json_array(session_id,id) FROM queue_entries WHERE session_id IN (${ofProject})
  )`);
  run(`DELETE FROM settings WHERE name IN (
    SELECT 'queue-quotes:' || json_array(session_id,id) FROM queue_entries WHERE session_id IN (${ofProject})
  )`);
  run(
    `DELETE FROM settings WHERE name IN (SELECT 'turn-recovery:' || id FROM sessions WHERE project_id = ?)`,
  );
  run(`DELETE FROM settings WHERE name GLOB 'discarded-message:*' AND value IN (${ofProject})`);
  run(`DELETE FROM queue_entries WHERE session_id IN (${ofProject})`);
  run(`DELETE FROM timeline_items WHERE session_id IN (${ofProject})`);
  run(
    "UPDATE sessions SET worktree_id = NULL, started_by = NULL, parent_id = NULL WHERE project_id = ?",
  );
  run("DELETE FROM worktrees WHERE project_id = ?");
  run("DELETE FROM sessions WHERE project_id = ?");
  run("DELETE FROM word_list_terms WHERE project_id = ?");
  run("DELETE FROM settings WHERE name = 'folder-commands:' || ?");
  db.prepare("DELETE FROM settings WHERE name=?").run(projectIdentityKey(project));
  db.prepare("UPDATE projects SET removed_at = ?, env = '[]' WHERE id = ?").run(now, project);
  return { sessions, archived, attachments, pages };
}

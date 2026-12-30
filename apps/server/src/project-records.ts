import { sentAttachments, deleteUnshared } from "./attachments/store.ts";
import { keepAwayThreads } from "./computer-links/away-store.ts";
import type { DatabaseSync } from "node:sqlite";
import { errorCode } from "@whaleshark/protocol";
import { MethodError } from "./method-error.ts";

export const projectIdentityKey = (id: string) => "projectIdentity/" + id;

export function previousFolderKey(project: string, path: string) {
  return "previous-folder:" + project + ":" + path;
}

export function rememberPreviousFolder(db: DatabaseSync, project: string, path: string) {
  db.prepare("INSERT OR IGNORE INTO settings (name,value) VALUES (?, '1')").run(
    previousFolderKey(project, path),
  );
}

export function inheritPreviousFolders(
  db: DatabaseSync,
  project: string,
  previous: { id: string; path: string },
) {
  const prefix = previousFolderKey(previous.id, "");
  db.prepare(`INSERT OR IGNORE INTO settings (name, value)
    SELECT ? || substr(name, length(?) + 1), value FROM settings WHERE instr(name, ?) = 1`).run(
    previousFolderKey(project, ""),
    prefix,
    prefix,
  );
  rememberPreviousFolder(db, project, previous.path);
}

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

/** Parts whose last session deletion came from removing a folder. */
export function threadsDeletedWithFolder(
  db: DatabaseSync,
  mission: string,
  parts: readonly string[],
): Set<string> {
  const rows = db
    .prepare(
      `SELECT p.value AS id FROM json_each(?) p JOIN settings s
        ON s.name = 'mission-deletion:' || ? || '/' || p.value
        WHERE s.value = 'folder'`,
    )
    .all(JSON.stringify(parts), mission);
  return new Set(rows.map(({ id }) => String(id)));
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
  const files = deleteRecords(db, ofProject, project, "folder");
  db.prepare("DELETE FROM worktrees WHERE project_id = ?").run(project);
  db.prepare("DELETE FROM settings WHERE name = 'folder-commands:' || ?").run(project);
  db.prepare("DELETE FROM settings WHERE name = 'folder-mark:' || ?").run(project);
  db.prepare("DELETE FROM settings WHERE name = 'git-text:' || ?").run(project);
  db.prepare("DELETE FROM word_list_terms WHERE project_id = ?").run(project);
  db.prepare("DELETE FROM settings WHERE name = ?").run(projectIdentityKey(project));
  db.prepare("DELETE FROM settings WHERE name GLOB ?").run(previousFolderKey(project, "*"));
  db.prepare("UPDATE projects SET removed_at = ?, env = '[]' WHERE id = ?").run(now, project);
  return { sessions, archived, ...files };
}

export function deleteSessionRecords(db: DatabaseSync, id: string) {
  if (
    db
      .prepare("SELECT 1 FROM schedules WHERE json_extract(definition, '$.target.session') = ?")
      .get(id)
  )
    throw new MethodError(
      errorCode.notAllowed,
      "An automation writes to this session. Change or delete the automation first.",
    );
  if (db.prepare("SELECT 1 FROM schedules WHERE creator = ?").get(id))
    throw new MethodError(
      errorCode.notAllowed,
      "This session made an automation. Delete the automation first.",
    );
  if (db.prepare("SELECT 1 FROM queue_entries WHERE sender = ? AND session_id <> ?").get(id, id))
    throw new MethodError(
      errorCode.notAllowed,
      "Another session still has a queued message from this one. Send or remove it first.",
    );
  if (db.prepare("SELECT 1 FROM sessions WHERE copied_from = ?").get(id)) {
    if (db.prepare("SELECT 1 FROM pages WHERE session_id = ? AND removed = 0").get(id))
      throw new MethodError(errorCode.notAllowed, "A copy of this session still uses its pages.");
    db.prepare(
      "UPDATE sessions SET copied_from = (SELECT copied_from FROM sessions WHERE id = ?1) WHERE copied_from = ?1",
    ).run(id);
  }
  const linked = db
    .prepare("SELECT id FROM sessions WHERE started_by = ? OR parent_id = ?")
    .all(id, id)
    .map((row) => String(row.id));
  const sent = [
    ...sentAttachments(db, id, "timeline_items"),
    ...sentAttachments(db, id, "left_items"),
  ];
  db.prepare(`UPDATE worktrees SET last_turn_end = max(coalesce(last_turn_end, 0),
    (SELECT last_activity FROM sessions WHERE id = ?1)) WHERE session_id = ?1`).run(id);
  const files = deleteRecords(db, "SELECT id FROM sessions WHERE id = ?", id, "session", sent);
  return { deleted: { sessions: [id], archived: 1, ...files }, linked };
}

function deleteRecords(
  db: DatabaseSync,
  selected: string,
  key: string,
  cause: "folder" | "session",
  sent: string[] = [],
) {
  const attachments = db
    .prepare(`UPDATE attachments SET state = 'sent', session_id = NULL, entry_id = NULL, position = NULL
      WHERE session_id IN (${selected}) RETURNING id`)
    .all(key)
    .map((row) => String(row.id));
  const pages = db
    .prepare(`SELECT file FROM pages WHERE session_id IN (${selected})
      UNION ALL SELECT v.file FROM page_versions v JOIN pages p ON p.id = v.page_id
      WHERE p.session_id IN (${selected})`)
    .all(key, key)
    .map((row) => String(row.file));
  const run = (sql: string) => db.prepare(sql).run(key);
  run(`INSERT OR IGNORE INTO removed_sessions (id, agent, agent_reference, title)
    SELECT id, agent, agent_reference, title FROM sessions
    WHERE id IN (${selected}) AND id IN (SELECT session_id FROM usage)`);
  run(`UPDATE sessions SET started_by = NULL
    WHERE started_by IN (${selected})`);
  run(`UPDATE sessions SET parent_id = NULL
    WHERE parent_id IN (${selected})`);
  run(`UPDATE queue_entries SET sender = NULL WHERE sender IN (${selected})`);
  run(`UPDATE timeline_items SET child_id = NULL WHERE child_id IN (${selected})`);
  run(`DELETE FROM pending_subagent_reports WHERE parent_id IN (${selected})`);
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='outgoing_moves'").get())
    run(`DELETE FROM outgoing_moves WHERE session IN (${selected})`);
  run(`DELETE FROM worktree_moves WHERE session_id IN (${selected})`);
  run(
    `DELETE FROM settings WHERE name IN (SELECT 'instead:' || id FROM sessions WHERE id IN (${selected}))`,
  );
  for (const kind of [
    "queue-revision:",
    "queue-quotes:",
    "queue-forwarded:",
    "queue-passing:",
    "queue-fresh:",
  ])
    run(`DELETE FROM settings WHERE name IN (
      SELECT '${kind}' || json_array(session_id,id) FROM queue_entries WHERE session_id IN (${selected})
    )`);
  for (const kind of ["turn-recovery:", "compact-again:", "missed-messages:"])
    run(
      `DELETE FROM settings WHERE name IN (SELECT '${kind}' || id FROM sessions WHERE id IN (${selected}))`,
    );
  run(`DELETE FROM settings WHERE name GLOB 'discarded-message:*' AND value IN (${selected})`);
  for (const kind of ["restored/", "merged/", "autoArchive/"])
    run(
      `DELETE FROM settings WHERE name IN (SELECT '${kind}' || id FROM sessions WHERE id IN (${selected}))`,
    );
  run(`DELETE FROM queue_entries WHERE session_id IN (${selected})`);
  run(`DELETE FROM timeline_items WHERE session_id IN (${selected})`);
  run(`UPDATE sessions SET worktree_id = NULL WHERE id IN (${selected})`);
  run(`UPDATE worktrees SET session_id = NULL WHERE session_id IN (${selected})`);
  run(`UPDATE mission_asks SET item = NULL, part = (SELECT part FROM mission_sessions s
    WHERE s.session = mission_asks.session) WHERE part IS NULL AND session IN (${selected})`);
  db.prepare(`INSERT INTO settings (name, value)
    SELECT 'mission-deletion:' || mission || '/' || part, ? FROM mission_sessions
    WHERE part IS NOT NULL AND session IN (${selected})
    ON CONFLICT(name) DO UPDATE SET value = excluded.value`).run(cause, key);
  keepAwayThreads(db, selected, key);
  run(`DELETE FROM sessions WHERE id IN (${selected})`);
  return { attachments: deleteUnshared(db, [...sent, ...attachments]), pages };
}

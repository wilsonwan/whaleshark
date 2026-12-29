import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";

const inside = (folder: string) => (folder.endsWith(sep) ? folder : folder + sep);

function temporaryFolders(): string[] {
  const named = [tmpdir(), "/tmp"];
  const real = named.flatMap((folder) => {
    try {
      return realpathSync(folder);
    } catch {
      return [];
    }
  });
  return [...new Set([...named, ...real])].map(inside);
}

/**
 * Whether the conversation of a session shows something that a person may want to look at: a
 * finished edit of a file, a proof or a page. A file in the temporary folder of the system counts
 * only when `folder`, that of the session, lies there too and holds it.
 */
export function hasLeftToSee(db: DatabaseSync, session: string, folder: string): boolean {
  return !!db
    .prepare(
      `SELECT 1 FROM timeline_items WHERE session_id=?1 AND CASE json_extract(body, '$.kind')
        WHEN 'proof' THEN 1 WHEN 'page' THEN 1
        WHEN 'tool' THEN json_extract(body, '$.status')='done'
          AND json_extract(body, '$.tool.kind')='edit'
          AND (json_extract(body, '$.tool.changesOmitted')>0 OR EXISTS (
            SELECT 1 FROM json_each(body, '$.tool.changes') c, json_each(c.value) f
            WHERE f.key IN ('path', 'oldPath') AND (substr(f.value, 1, length(?2))=?2
              OR NOT EXISTS (
                SELECT 1 FROM json_each(?3) t WHERE substr(f.value, 1, length(t.value))=t.value))))
      END LIMIT 1`,
    )
    .get(session, inside(folder), JSON.stringify(temporaryFolders()));
}

export const staysOpen =
  "This thread stays open, so that the person can look at what was made. Write your last message now.";
export const saysNothingOfFiles =
  "The thread stays open so far. Call mission_close again with changedFiles, which says whether any file was made, changed, moved or removed in this thread.";

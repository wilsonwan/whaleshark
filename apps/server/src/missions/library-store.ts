import type { DatabaseSync, SQLOutputValue } from "node:sqlite";

/** One file or folder of a library. The file itself lies in a folder that is named by `id`. */
export interface LibraryRow {
  id: string;
  kind: string;
  path: string;
  size: number;
  hash: string | null;
  mediaType: string | null;
  firstLine: string;
  origin: string;
  part: string | null;
  session: string | null;
  attachment: string | null;
  pinned: boolean;
  created: number;
  /** The last change of any kind. No two changes of one library have the same. */
  updated: number;
  /** No two that were removed by themselves in one library have the same. */
  removedAt: number | null;
  /** The folder it went with. */
  removedWith: string | null;
  replacedBy: string | null;
}

type Row = Record<string, SQLOutputValue>;

const text = (value: SQLOutputValue | undefined) => (value == null ? null : String(value));

const read = (row: Row): LibraryRow => ({
  id: String(row.id),
  kind: String(row.kind),
  path: String(row.path),
  size: Number(row.size),
  hash: text(row.hash),
  mediaType: text(row.media_type),
  firstLine: String(row.first_line),
  origin: String(row.origin),
  part: text(row.part),
  session: text(row.session),
  attachment: text(row.attachment),
  pinned: !!row.pinned,
  created: Number(row.created),
  updated: Number(row.updated),
  removedAt: row.removed_at === null ? null : Number(row.removed_at),
  removedWith: text(row.removed_with),
  replacedBy: text(row.replaced_by),
});

/** Run writes inside the caller's transaction. */
export class LibraryStore {
  #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS mission_library (
      mission TEXT NOT NULL REFERENCES missions (id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      kind TEXT NOT NULL,
      path TEXT NOT NULL,
      size INTEGER NOT NULL,
      hash TEXT,
      media_type TEXT,
      first_line TEXT NOT NULL,
      origin TEXT NOT NULL,
      part TEXT,
      session TEXT,
      attachment TEXT,
      pinned INTEGER NOT NULL,
      created INTEGER NOT NULL,
      updated INTEGER NOT NULL,
      removed_at INTEGER,
      removed_with TEXT,
      replaced_by TEXT,
      PRIMARY KEY (mission, id)
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS mission_library_shown
      ON mission_library (mission, path) WHERE removed_at IS NULL;`);
  }

  /** What is not hidden, the newest first. */
  shown(mission: string): LibraryRow[] {
    return this.#db
      .prepare(
        `SELECT * FROM mission_library WHERE mission=? AND removed_at IS NULL
        ORDER BY created DESC, rowid DESC`,
      )
      .all(mission)
      .map(read);
  }

  find(mission: string, id: string): LibraryRow | undefined {
    const row = this.#db
      .prepare("SELECT * FROM mission_library WHERE mission=? AND id=?")
      .get(mission, id);
    return row && read(row);
  }

  /** What went with a folder. */
  wentWith(mission: string, folder: string): LibraryRow[] {
    return this.#db
      .prepare("SELECT * FROM mission_library WHERE mission=? AND removed_with=?")
      .all(mission, folder)
      .map(read);
  }

  /**
   * What can be brought back by itself, removed last first, each with how many files come with it.
   * A folder whose content joined another one is not among them.
   */
  removed(mission: string, before: number, limit: number): (LibraryRow & { files: number })[] {
    return this.#db
      .prepare(
        `SELECT *, (SELECT count(*) FROM mission_library c
          WHERE c.mission=l.mission AND c.removed_with=l.id AND c.kind='file') AS files
        FROM mission_library l WHERE mission=? AND removed_at<? AND removed_with IS NULL
          AND NOT (kind='folder' AND replaced_by IS NOT NULL)
        ORDER BY removed_at DESC LIMIT ?`,
      )
      .all(mission, before, limit)
      .map((row) => ({ ...read(row), files: Number(row.files) }));
  }

  /** How many files are shown, and the last change, 0 before the first. */
  state(mission: string): { files: number; changedAt: number } {
    const row = this.#db
      .prepare(
        `SELECT count(*) FILTER (WHERE removed_at IS NULL AND kind='file') AS files,
          coalesce(max(updated),0) AS changed FROM mission_library WHERE mission=?`,
      )
      .get(mission)!;
    return { files: Number(row.files), changedAt: Number(row.changed) };
  }

  hiddenBytes(mission: string): number {
    const row = this.#db
      .prepare(
        `SELECT coalesce(sum(size),0) AS bytes FROM mission_library
        WHERE mission=? AND removed_at IS NOT NULL`,
      )
      .get(mission)!;
    return Number(row.bytes);
  }

  /** Hide what has a path before you show something else there. */
  save(mission: string, row: LibraryRow): void {
    this.#db
      .prepare(
        `INSERT INTO mission_library (mission,id,kind,path,size,hash,media_type,first_line,origin,part,
          session,attachment,pinned,created,updated,removed_at,removed_with,replaced_by)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(mission,id) DO UPDATE SET
          pinned=excluded.pinned,updated=excluded.updated,removed_at=excluded.removed_at,
          removed_with=excluded.removed_with,replaced_by=excluded.replaced_by`,
      )
      .run(
        mission,
        row.id,
        row.kind,
        row.path,
        row.size,
        row.hash,
        row.mediaType,
        row.firstLine,
        row.origin,
        row.part,
        row.session,
        row.attachment,
        Number(row.pinned),
        row.created,
        row.updated,
        row.removedAt,
        row.removedWith,
        row.replacedBy,
      );
  }

  setAttachment(mission: string, id: string, attachment: string): void {
    this.#db
      .prepare("UPDATE mission_library SET attachment=? WHERE mission=? AND id=?")
      .run(attachment, mission, id);
  }
}

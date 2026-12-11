import type { DatabaseSync, StatementSync } from "node:sqlite";
import {
  maxCatchUpBytes,
  maxCatchUpItems,
  maxPageBytes,
  maxPageItems,
  permissionModeSchema,
  type PermissionMode,
  type SessionState,
} from "@whaleshark/protocol";

/** A session as it is stored. */
export interface SessionRecord {
  id: string;
  project: string;
  agent: string;
  title: string;
  state: SessionState;
  created: number;
  lastActivity: number;
  /** The session's sequence number: the last `seq` or `rev` it gave. It only grows. */
  seq: number;
  reference: string | undefined;
  mode: PermissionMode;
}

/** A stored item: its JSON, with what the server reads without parsing it. */
export interface StoredItem {
  seq: number;
  id: string;
  rev: number;
  /** Whether it is still streaming or running. */
  open: boolean;
  /** The whole item, encoded as JSON. */
  body: string;
}

/** A page of a timeline, as stored: each item's JSON, oldest first. */
export interface StoredPage {
  bodies: string[];
  older: boolean;
}

/**
 * Runs a change in one transaction, started with `BEGIN IMMEDIATE`. When it or its commit fails,
 * nothing is kept and the error goes on.
 */
export function inTransaction<T>(db: DatabaseSync, change: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = change();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      if (db.isTransaction) db.exec("ROLLBACK");
    } catch {
      // The error that ended the change is the one to report.
    }
    throw error;
  }
}

function storedMode(value: unknown): PermissionMode {
  const mode = permissionModeSchema.safeParse(value);
  return mode.success ? mode.data : "ask";
}

/** The SQL of sessions and their timelines. It holds no state of its own. */
export class SessionStore {
  readonly db: DatabaseSync;
  #insertSession: StatementSync;
  #updateSession: StatementSync;
  #setReference: StatementSync;
  #setMode: StatementSync;
  #insertItem: StatementSync;
  #updateItem: StatementSync;
  #page: StatementSync;
  #changed: StatementSync;
  #item: StatementSync;
  #itemKind: StatementSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    this.#insertSession = db.prepare(
      "INSERT INTO sessions (id, project_id, agent, title, state, created, last_activity, seq, mode) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    this.#updateSession = db.prepare(
      "UPDATE sessions SET state = ?, last_activity = ?, seq = ? WHERE id = ?",
    );
    this.#setReference = db.prepare("UPDATE sessions SET agent_reference = ? WHERE id = ?");
    this.#setMode = db.prepare("UPDATE sessions SET mode = ? WHERE id = ?");
    this.#insertItem = db.prepare(
      "INSERT INTO timeline_items (session_id, seq, id, rev, open, body) VALUES (?, ?, ?, ?, ?, ?)",
    );
    this.#updateItem = db.prepare(
      "UPDATE timeline_items SET rev = ?, open = ?, body = ? WHERE session_id = ? AND seq = ?",
    );
    this.#page = db.prepare(
      "SELECT body FROM timeline_items WHERE session_id = ? AND seq < ? ORDER BY seq DESC",
    );
    this.#changed = db.prepare(
      "SELECT body FROM timeline_items WHERE session_id = ? AND rev > ? ORDER BY rev",
    );
    this.#itemKind = db.prepare(
      "SELECT json_extract(body, '$.kind') AS kind FROM timeline_items WHERE session_id = ? AND id = ?",
    );
    this.#item = db.prepare(
      "SELECT seq, id, rev, open, body FROM timeline_items WHERE session_id = ? AND id = ?",
    );
  }

  /** Every stored session, in the order they started. */
  sessions(): SessionRecord[] {
    return this.db
      .prepare(
        "SELECT id, project_id, agent, title, state, created, last_activity, seq, agent_reference, mode FROM sessions ORDER BY rowid",
      )
      .all()
      .map((row) => ({
        id: String(row.id),
        project: String(row.project_id),
        agent: String(row.agent),
        title: String(row.title),
        state: String(row.state) as SessionState,
        created: Number(row.created),
        lastActivity: Number(row.last_activity),
        seq: Number(row.seq),
        reference: typeof row.agent_reference === "string" ? row.agent_reference : undefined,
        mode: storedMode(row.mode),
      }));
  }

  insertSession(session: SessionRecord): void {
    this.#insertSession.run(
      session.id,
      session.project,
      session.agent,
      session.title,
      session.state,
      session.created,
      session.lastActivity,
      session.seq,
      session.mode,
    );
  }

  updateSession(session: SessionRecord): void {
    this.#updateSession.run(session.state, session.lastActivity, session.seq, session.id);
  }

  setReference(sessionId: string, reference: string | undefined): void {
    this.#setReference.run(reference ?? null, sessionId);
  }

  setMode(sessionId: string, mode: PermissionMode): void {
    this.#setMode.run(mode, sessionId);
  }

  insertItem(sessionId: string, item: StoredItem): void {
    this.#insertItem.run(sessionId, item.seq, item.id, item.rev, item.open ? 1 : 0, item.body);
  }

  updateItem(sessionId: string, item: StoredItem): void {
    this.#updateItem.run(item.rev, item.open ? 1 : 0, item.body, sessionId, item.seq);
  }

  itemKind(sessionId: string, id: string): string | undefined {
    const kind = this.#itemKind.get(sessionId, id)?.kind;
    return typeof kind === "string" ? kind : undefined;
  }

  item(sessionId: string, id: string): StoredItem | undefined {
    const row = this.#item.get(sessionId, id);
    if (row === undefined) return undefined;
    return {
      seq: Number(row.seq),
      id: String(row.id),
      rev: Number(row.rev),
      open: Number(row.open) === 1,
      body: String(row.body),
    };
  }

  /** The items of a session that are still streaming, running or open. */
  openItems(sessionId: string): StoredItem[] {
    return this.db
      .prepare(
        "SELECT seq, id, rev, body FROM timeline_items WHERE session_id = ? AND open = 1 ORDER BY seq",
      )
      .all(sessionId)
      .map((row) => ({
        seq: Number(row.seq),
        id: String(row.id),
        rev: Number(row.rev),
        open: true,
        body: String(row.body),
      }));
  }

  /**
   * Every item whose latest version is above `rev`, in `rev` order: at most 500, and at most 8 MiB
   * of encoded items. When there are more, it returns undefined, having read no more than one row
   * past the limit.
   */
  changedSince(sessionId: string, rev: number): string[] | undefined {
    const bodies: string[] = [];
    let bytes = 0;
    for (const row of this.#changed.iterate(sessionId, rev)) {
      const body = String(row.body);
      // The commas between items count too, as on a page.
      bytes += Buffer.byteLength(body) + 1;
      if (bodies.length === maxCatchUpItems || bytes > maxCatchUpBytes) return undefined;
      bodies.push(body);
    }
    return bodies;
  }

  /**
   * The newest items whose `seq` is below `before`, oldest first: at most 50, and at most 8 MiB of
   * encoded items, but always one when there is any. Rows are read one at a time, newest first,
   * so that no more than the page is held.
   */
  page(sessionId: string, before = Number.MAX_SAFE_INTEGER): StoredPage {
    const bodies: string[] = [];
    let bytes = 0;
    let older = false;
    for (const row of this.#page.iterate(sessionId, before)) {
      const body = String(row.body);
      // The commas between items count too.
      const size = Buffer.byteLength(body) + 1;
      if (bodies.length === maxPageItems || (bodies.length > 0 && bytes + size > maxPageBytes)) {
        older = true;
        break;
      }
      bodies.push(body);
      bytes += size;
    }
    return { bodies: bodies.reverse(), older };
  }
}

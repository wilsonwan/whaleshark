import type { DatabaseSync, StatementSync } from "node:sqlite";
import {
  maxCatchUpBytes,
  maxCatchUpItems,
  maxPageBytes,
  maxPageItems,
  permissionModeSchema,
  type PermissionMode,
  type SessionContext,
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
  /** Grows by one at every change of the session's queue. */
  queueVersion: number;
  model: string | null;
  /** Null whenever `model` is. */
  thinkingLevel: string | null;
  context: SessionContext | null;
}

export type QueueKind = "follow-up" | "steer";

export interface QueuedEntry {
  id: string;
  kind: QueueKind;
  at: number;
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
  #setModel: StatementSync;
  #setContext: StatementSync;
  #insertItem: StatementSync;
  #updateItem: StatementSync;
  #page: StatementSync;
  #changed: StatementSync;
  #item: StatementSync;
  #itemKind: StatementSync;
  #queue: StatementSync;
  #queueTexts: StatementSync;
  #entryText: StatementSync;
  #insertEntry: StatementSync;
  #placeEntry: StatementSync;
  #deleteEntry: StatementSync;
  #bumpQueue: StatementSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    this.#insertSession = db.prepare(
      "INSERT INTO sessions (id, project_id, agent, title, state, created, last_activity, seq, mode, model, thinking_level) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    this.#updateSession = db.prepare(
      "UPDATE sessions SET state = ?, last_activity = ?, seq = ? WHERE id = ?",
    );
    this.#setReference = db.prepare("UPDATE sessions SET agent_reference = ? WHERE id = ?");
    this.#setMode = db.prepare("UPDATE sessions SET mode = ? WHERE id = ?");
    this.#setModel = db.prepare("UPDATE sessions SET model = ?, thinking_level = ? WHERE id = ?");
    this.#setContext = db.prepare(
      "UPDATE sessions SET context_used = ?, context_limit = ? WHERE id = ?",
    );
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
    this.#queue = db.prepare(
      "SELECT id, kind, at FROM queue_entries WHERE session_id = ? ORDER BY position",
    );
    this.#queueTexts = db.prepare(
      "SELECT id, kind, text, at FROM queue_entries WHERE session_id = ? ORDER BY position",
    );
    this.#entryText = db.prepare("SELECT text FROM queue_entries WHERE session_id = ? AND id = ?");
    this.#insertEntry = db.prepare(
      "INSERT INTO queue_entries (session_id, id, position, kind, text, at) VALUES (?, ?, (SELECT coalesce(max(position), 0) + 1 FROM queue_entries WHERE session_id = ?), ?, ?, ?)",
    );
    this.#placeEntry = db.prepare(
      "UPDATE queue_entries SET position = ?, kind = ? WHERE session_id = ? AND id = ?",
    );
    this.#deleteEntry = db.prepare("DELETE FROM queue_entries WHERE session_id = ? AND id = ?");
    this.#bumpQueue = db.prepare(
      "UPDATE sessions SET queue_version = queue_version + 1 WHERE id = ?",
    );
  }

  /** Every stored session, in the order they started. */
  sessions(): SessionRecord[] {
    return this.db
      .prepare(
        "SELECT id, project_id, agent, title, state, created, last_activity, seq, agent_reference, mode, queue_version, model, thinking_level, context_used, context_limit FROM sessions ORDER BY rowid",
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
        queueVersion: Number(row.queue_version),
        model: typeof row.model === "string" ? row.model : null,
        thinkingLevel:
          typeof row.model === "string" && typeof row.thinking_level === "string"
            ? row.thinking_level
            : null,
        context:
          row.context_used === null || row.context_limit === null
            ? null
            : { used: Number(row.context_used), limit: Number(row.context_limit) },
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
      session.model,
      session.thinkingLevel,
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

  setModel(sessionId: string, model: string | null, thinkingLevel: string | null): void {
    this.#setModel.run(model, thinkingLevel, sessionId);
  }

  setContext(sessionId: string, context: SessionContext): void {
    this.#setContext.run(context.used, context.limit, sessionId);
  }

  insertItem(sessionId: string, item: StoredItem): void {
    this.#insertItem.run(sessionId, item.seq, item.id, item.rev, item.open ? 1 : 0, item.body);
  }

  updateItem(sessionId: string, item: StoredItem): void {
    this.#updateItem.run(item.rev, item.open ? 1 : 0, item.body, sessionId, item.seq);
  }

  queue(sessionId: string): QueuedEntry[] {
    return this.#queue.all(sessionId).map((row) => ({
      id: String(row.id),
      kind: String(row.kind) as QueueKind,
      at: Number(row.at),
    }));
  }

  queueWithTexts(sessionId: string): (QueuedEntry & { text: string })[] {
    return this.#queueTexts.all(sessionId).map((row) => ({
      id: String(row.id),
      kind: String(row.kind) as QueueKind,
      text: String(row.text),
      at: Number(row.at),
    }));
  }

  entryText(sessionId: string, id: string): string | undefined {
    const text = this.#entryText.get(sessionId, id)?.text;
    return typeof text === "string" ? text : undefined;
  }

  /** Adds an entry at the end of a session's queue, and grows its queue version. */
  appendEntry(sessionId: string, entry: QueuedEntry & { text: string }): void {
    this.#insertEntry.run(sessionId, entry.id, sessionId, entry.kind, entry.text, entry.at);
    this.#bumpQueue.run(sessionId);
  }

  /** Removes an entry from a session's queue, and grows its queue version. */
  removeEntry(sessionId: string, id: string): void {
    this.#deleteEntry.run(sessionId, id);
    this.#bumpQueue.run(sessionId);
  }

  /**
   * Turns every `steer` entry of a session's queue into a `follow-up` at its front, in the order
   * they were sent, and grows its queue version. It returns their ids, and changes nothing when
   * there are none.
   */
  steersToFront(sessionId: string): string[] {
    const queue = this.queue(sessionId);
    const steers = queue.filter((entry) => entry.kind === "steer");
    if (steers.length === 0) return [];
    const order = [...steers, ...queue.filter((entry) => entry.kind !== "steer")];
    order.forEach((entry, index) => {
      const kind = entry.kind === "steer" ? "follow-up" : entry.kind;
      this.#placeEntry.run(index + 1, kind, sessionId, entry.id);
    });
    this.#bumpQueue.run(sessionId);
    return steers.map((entry) => entry.id);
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

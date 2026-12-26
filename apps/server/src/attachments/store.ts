import type { DatabaseSync, StatementSync } from "node:sqlite";
import {
  attachmentKinds,
  audioMediaTypes,
  imageMediaTypes,
  type Attachment,
  type AttachmentKind,
} from "@whaleshark/protocol";

const mediaTypes: readonly (string | null)[] = [...imageMediaTypes, ...audioMediaTypes];

export type AttachmentState = "pending" | "queued" | "sent";

export interface StoredAttachment extends Attachment {
  /** The name of its file, in the folder named by its id. */
  file: string;
  state: AttachmentState;
  /** When it entered its state, in milliseconds since the epoch. */
  since: number;
}

function attachmentOf(row: Record<string, unknown>): StoredAttachment {
  return {
    id: String(row.id),
    kind: (attachmentKinds as readonly string[]).includes(String(row.kind))
      ? (row.kind as AttachmentKind)
      : "file",
    name: String(row.name),
    size: Number(row.size),
    mediaType: mediaTypes.includes(row.media_type as string | null)
      ? (row.media_type as Attachment["mediaType"])
      : null,
    file: String(row.file),
    state: String(row.state) as AttachmentState,
    since: Number(row.since),
  };
}

export function publicAttachment({
  id,
  kind,
  name,
  size,
  mediaType,
  durationMs,
}: Attachment): Attachment {
  return { id, kind, name, size, mediaType, ...(durationMs !== undefined && { durationMs }) };
}

const columns = "id, kind, name, size, media_type, file, state, since";

/** Never opens a transaction: run each call inside the caller's. */
export class AttachmentStore {
  #insert: StatementSync;
  #get: StatementSync;
  #queue: StatementSync;
  #send: StatementSync;
  #ofEntry: StatementSync;
  #ofSession: StatementSync;
  #returnEntry: StatementSync;
  #delete: StatementSync;
  #storedBytes: StatementSync;
  #sentOldestFirst: StatementSync;
  #expired: StatementSync;
  #orphaned: StatementSync;
  #all: StatementSync;

  constructor(db: DatabaseSync) {
    this.#insert = db.prepare(
      `INSERT INTO attachments (${columns}) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`,
    );
    this.#get = db.prepare(`SELECT ${columns} FROM attachments WHERE id = ?`);
    this.#queue = db.prepare(
      "UPDATE attachments SET state = 'queued', since = ?, session_id = ?, entry_id = ?, position = ? WHERE id = ?",
    );
    this.#send = db.prepare(
      "UPDATE attachments SET state = 'sent', since = ?, session_id = NULL, entry_id = NULL, position = NULL WHERE id = ?",
    );
    this.#ofEntry = db.prepare(
      `SELECT ${columns} FROM attachments WHERE session_id = ? AND entry_id = ? ORDER BY position`,
    );
    this.#ofSession = db.prepare(
      `SELECT entry_id, ${columns} FROM attachments WHERE session_id = ? AND entry_id IS NOT NULL ORDER BY position`,
    );
    this.#returnEntry = db.prepare(
      "UPDATE attachments SET state = 'pending', since = ?, session_id = NULL, entry_id = NULL, position = NULL WHERE session_id = ? AND entry_id = ?",
    );
    this.#delete = db.prepare("DELETE FROM attachments WHERE id = ?");
    this.#storedBytes = db.prepare("SELECT coalesce(sum(size), 0) AS bytes FROM attachments");
    this.#sentOldestFirst = db.prepare(
      `SELECT ${columns} FROM attachments WHERE state = 'sent' ORDER BY since, rowid`,
    );
    this.#expired = db.prepare(
      `SELECT ${columns} FROM attachments WHERE (state = 'pending' AND since < ?) OR (state = 'sent' AND since < ?)`,
    );
    this.#orphaned = db.prepare(
      `SELECT ${columns} FROM attachments AS a WHERE state = 'queued' AND NOT EXISTS (SELECT 1 FROM queue_entries AS q WHERE q.session_id = a.session_id AND q.id = a.entry_id)`,
    );
    this.#all = db.prepare(`SELECT ${columns} FROM attachments`);
  }

  insert(attachment: Omit<StoredAttachment, "state">): void {
    const { id, kind, name, size, mediaType, file, since } = attachment;
    this.#insert.run(id, kind, name, size, mediaType, file, since);
  }

  get(id: string): StoredAttachment | undefined {
    const row = this.#get.get(id);
    return row === undefined ? undefined : attachmentOf(row);
  }

  /** Links attachments to a queue entry, in the order given. */
  queue(ids: readonly string[], sessionId: string, entryId: string, now: number): void {
    ids.forEach((id, position) => this.#queue.run(now, sessionId, entryId, position, id));
  }

  send(ids: readonly string[], now: number): void {
    for (const id of ids) this.#send.run(now, id);
  }

  /** The attachments of a queue entry, in its order. */
  ofEntry(sessionId: string, entryId: string): StoredAttachment[] {
    return this.#ofEntry.all(sessionId, entryId).map(attachmentOf);
  }

  /** The attachments of a session's queue entries, by entry, each in its order. */
  ofSession(sessionId: string): Map<string, StoredAttachment[]> {
    const byEntry = new Map<string, StoredAttachment[]>();
    for (const row of this.#ofSession.all(sessionId)) {
      const entry = String(row.entry_id);
      const list = byEntry.get(entry) ?? [];
      list.push(attachmentOf(row));
      byEntry.set(entry, list);
    }
    return byEntry;
  }

  /** Makes the attachments of a queue entry pending again, from `now`. */
  returnEntry(sessionId: string, entryId: string, now: number): void {
    this.#returnEntry.run(now, sessionId, entryId);
  }

  delete(id: string): void {
    this.#delete.run(id);
  }

  storedBytes(): number {
    return Number(this.#storedBytes.get()?.bytes ?? 0);
  }

  sentOldestFirst(): StoredAttachment[] {
    return this.#sentOldestFirst.all().map(attachmentOf);
  }

  /** Pending attachments that entered their state before `pendingBefore`, and sent ones before `sentBefore`. */
  expired(pendingBefore: number, sentBefore: number): StoredAttachment[] {
    return this.#expired.all(pendingBefore, sentBefore).map(attachmentOf);
  }

  /** Queued attachments whose queue entry no longer exists. */
  orphaned(): StoredAttachment[] {
    return this.#orphaned.all().map(attachmentOf);
  }

  all(): StoredAttachment[] {
    return this.#all.all().map(attachmentOf);
  }
}

export function sentAttachments(
  db: DatabaseSync,
  session: string,
  table: "timeline_items" | "left_items",
  after = 0,
): string[] {
  return db
    .prepare(`SELECT json_extract(file.value, '$.id') AS id
    FROM ${table} item, json_each(item.body, '$.attachments') file
    WHERE item.session_id = ? AND item.seq > ? AND json_extract(item.body, '$.kind') = 'user'`)
    .all(session, after)
    .map((row) => String(row.id));
}

export function deleteUnshared(db: DatabaseSync, sent: string[]): string[] {
  if (!sent.length) return [];
  return db
    .prepare(`DELETE FROM attachments WHERE state = 'sent' AND id IN (
      SELECT value FROM json_each(?)
      EXCEPT SELECT json_extract(file.value, '$.id')
        FROM timeline_items item, json_each(item.body, '$.attachments') file
        WHERE json_extract(item.body, '$.kind') = 'user'
      EXCEPT SELECT json_extract(file.value, '$.id')
        FROM left_items item, json_each(item.body, '$.attachments') file
        WHERE json_extract(item.body, '$.kind') = 'user'
    ) RETURNING id`)
    .all(JSON.stringify(sent))
    .map((row) => String(row.id));
}

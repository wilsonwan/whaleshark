import type { DatabaseSync, SQLOutputValue, StatementSync } from "node:sqlite";
import {
  maxFindPaths,
  sideChatTitle,
  type SideChatSummary,
  type QuoteLink,
  type Result,
} from "@whaleshark/protocol";
import type { UsageSoFar } from "../adapter.ts";
import {
  catchUp,
  quoteLinks,
  pageOf,
  type StoredItem,
  type StoredPage,
  type TimelineStore,
} from "../session-store.ts";

// Older servers reserve NULL for their one chat and purge timestamps before the current time.
const independent = Number.MAX_SAFE_INTEGER;
const archived = independent - 1;
export const activeSideChat = `(deleted_at IS NULL OR deleted_at = ${independent})`;

export interface SideChatRecord {
  independent: boolean;
  id: string;
  session: string;
  agent: string;
  /** The agent's own conversation of the chat. Undefined until it answered once. */
  reference: string | undefined;
  /** The last `seq` or `rev` it gave. */
  seq: number;
  asked: boolean;
  working: boolean;
  usageSoFar: UsageSoFar | undefined;
  created: number;
  deletedAt: number | null;
}

function record(row: Record<string, SQLOutputValue>): SideChatRecord {
  return {
    id: String(row.id),
    session: String(row.session_id),
    agent: String(row.agent),
    reference: typeof row.agent_reference === "string" ? row.agent_reference : undefined,
    seq: Number(row.seq),
    asked: row.asked === 1,
    working: row.working === 1,
    usageSoFar:
      typeof row.usage_so_far === "string"
        ? (JSON.parse(row.usage_so_far) as UsageSoFar)
        : undefined,
    created: Number(row.created),
    independent: row.deleted_at === independent,
    deletedAt: row.deleted_at === archived ? Number(row.archived_at) : null,
  };
}

const items = "SELECT body FROM side_chat_items WHERE chat_id = ?";

export class SideChatStore implements TimelineStore {
  readonly db: DatabaseSync;
  #nextUsage = -1;
  #insertItem: StatementSync;
  #itemKind: StatementSync;
  #updateItem: StatementSync;
  #page: StatementSync;
  #changed: StatementSync;
  #setSeq: StatementSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS side_chat_archives (
      chat_id TEXT PRIMARY KEY REFERENCES side_chats(id) ON DELETE CASCADE,
      archived_at INTEGER NOT NULL
    ) STRICT, WITHOUT ROWID;
    CREATE TRIGGER IF NOT EXISTS retain_side_chat AFTER UPDATE OF deleted_at ON side_chats
    WHEN NEW.asked = 1 AND NEW.deleted_at < ${archived}
    BEGIN
      INSERT OR REPLACE INTO side_chat_archives VALUES (NEW.id, NEW.deleted_at);
      UPDATE side_chats SET deleted_at = ${archived} WHERE id = NEW.id;
    END;
    UPDATE side_chats SET deleted_at = deleted_at WHERE asked = 1 AND deleted_at < ${archived};`);
    this.#itemKind = db.prepare(
      "SELECT seq,json_extract(body,'$.kind') AS kind FROM side_chat_items WHERE chat_id=? AND id=?",
    );
    this.#insertItem = db.prepare(
      "INSERT INTO side_chat_items (chat_id, seq, id, rev, open, body) VALUES (?, ?, ?, ?, ?, ?)",
    );
    this.#updateItem = db.prepare(
      "UPDATE side_chat_items SET rev = ?, open = ?, body = ? WHERE chat_id = ? AND seq = ?",
    );
    this.#page = db.prepare(`${items} AND seq < ? ORDER BY seq DESC`);
    this.#changed = db.prepare(`${items} AND rev > ? ORDER BY rev`);
    this.#setSeq = db.prepare("UPDATE side_chats SET seq = ? WHERE id = ?");
  }

  find(query: string) {
    const needle = query.toLowerCase();
    const first: Result<"sideChats.find">["chats"] = [];
    const other: typeof first = [];
    const rows = this.db.prepare(`SELECT id, session_id,
      (SELECT json_extract(body, '$.text') FROM side_chat_items
       WHERE chat_id = side_chats.id AND json_extract(body, '$.kind') = 'user'
       ORDER BY seq LIMIT 1) AS question
      FROM side_chats WHERE deleted_at IS NULL AND asked = 1 ORDER BY created DESC`);
    for (const row of rows.iterate()) {
      if (typeof row.question !== "string") continue;
      const title = Array.from(row.question.trim().replace(/\s+/gu, " ")).slice(0, 120).join("");
      const name = title.toLowerCase();
      if (!title || !name.includes(needle)) continue;
      const group = name.startsWith(needle) ? first : other;
      if (group.length < maxFindPaths)
        group.push({ id: String(row.id), session: String(row.session_id), title });
      if (first.length === maxFindPaths) break;
    }
    return first.concat(other).slice(0, maxFindPaths);
  }

  chat(id: string): SideChatRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM side_chats LEFT JOIN side_chat_archives ON chat_id=id WHERE id = ?")
      .get(id);
    return row && record(row);
  }

  received(session: string, id: string): boolean {
    return !!this.db
      .prepare(
        "SELECT 1 FROM side_chat_items JOIN side_chats ON side_chats.id = chat_id WHERE session_id = ? AND side_chat_items.id = ?",
      )
      .get(session, id);
  }

  ofSession(session: string): SideChatRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM side_chats WHERE session_id = ? AND deleted_at IS NULL")
      .get(session);
    return row && record(row);
  }

  interrupted() {
    return this.db.prepare("SELECT * FROM side_chats WHERE working = 1").all().map(record);
  }

  list(session: string, includeArchived: boolean): SideChatSummary[] {
    const rows = this.db
      .prepare(`SELECT id, created, working,
      (SELECT json_extract(body,'$.text') FROM side_chat_items WHERE chat_id=side_chats.id
        AND json_extract(body,'$.kind')='user' ORDER BY seq LIMIT 1) question,
      (SELECT json_extract(body,'$.outcome') FROM side_chat_items WHERE chat_id=side_chats.id
        ORDER BY seq DESC LIMIT 1) outcome
      FROM side_chats WHERE session_id=? AND asked=1 AND ${includeArchived ? "NOT" : ""} ${activeSideChat}
      ORDER BY created DESC, id`)
      .all(session);
    return rows.map(({ id, created, working, question, outcome }) => ({
      id: String(id),
      session,
      created: Number(created),
      title: sideChatTitle(String(question ?? "")),
      state:
        working === 1
          ? "working"
          : outcome === "stopped" || outcome === "interrupted" || outcome === "failed"
            ? outcome
            : "done",
    }));
  }

  insert({ id, session, agent, created, independent: separate }: SideChatRecord): void {
    this.db
      .prepare(
        "INSERT INTO side_chats (id, session_id, agent, created, deleted_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(id, session, agent, created, separate ? independent : null);
  }

  update(chat: SideChatRecord): void {
    this.db
      .prepare(`UPDATE side_chats SET agent = ?, agent_reference = ?, seq = ?, asked = ?,
        working = ?, usage_so_far = ?, deleted_at = ? WHERE id = ?`)
      .run(
        chat.agent,
        chat.reference ?? null,
        chat.seq,
        chat.asked ? 1 : 0,
        chat.working ? 1 : 0,
        chat.usageSoFar ? JSON.stringify(chat.usageSoFar) : null,
        chat.deletedAt ?? (chat.independent ? independent : null),
        chat.id,
      );
  }

  setSeq(id: string, seq: number): void {
    this.#setSeq.run(seq, id);
  }

  remove(id: string): void {
    this.db.prepare("DELETE FROM side_chats WHERE id = ?").run(id);
  }

  /** Remembers a conversation an agent made for a chat, which stays known when the chat is gone. */
  addCopy(agent: string, reference: string): void {
    this.db
      .prepare("INSERT OR IGNORE INTO side_chat_copies (agent, agent_reference) VALUES (?, ?)")
      .run(agent, reference);
  }

  /** A turn number for the usage of a chat, which no turn of the session itself has. */
  usageTurn(session: string): number {
    const row = this.db
      .prepare("SELECT min(turn_seq) AS first FROM usage WHERE session_id = ?")
      .get(session);
    const seq = Math.min(this.#nextUsage, Number(row?.first ?? 0) - 1);
    this.#nextUsage = seq - 1;
    return seq;
  }

  quoteLinks(chat: string, text: string, links?: QuoteLink[]) {
    return quoteLinks(this.#itemKind, chat, text, links);
  }

  openItems(chat: string): StoredItem[] {
    return this.db
      .prepare("SELECT seq, id, rev, body FROM side_chat_items WHERE chat_id = ? AND open = 1")
      .all(chat)
      .map((row) => ({
        seq: Number(row.seq),
        id: String(row.id),
        rev: Number(row.rev),
        open: true,
        body: String(row.body),
      }));
  }

  insertItem(chat: string, item: StoredItem): void {
    this.#insertItem.run(chat, item.seq, item.id, item.rev, item.open ? 1 : 0, item.body);
  }

  updateItem(chat: string, item: StoredItem): void {
    this.#updateItem.run(item.rev, item.open ? 1 : 0, item.body, chat, item.seq);
  }

  linkRun(): void {}

  page(chat: string, before = Number.MAX_SAFE_INTEGER): StoredPage {
    return pageOf(this.#page.iterate(chat, before));
  }

  changedSince(chat: string, rev: number): string[] | undefined {
    return catchUp(this.#changed.iterate(chat, rev));
  }
}

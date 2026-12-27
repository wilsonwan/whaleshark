import type { DatabaseSync, SQLOutputValue, StatementSync } from "node:sqlite";
import type { QuoteLink } from "@whaleshark/protocol";
import type { UsageSoFar } from "../adapter.ts";
import {
  catchUp,
  quoteLinks,
  pageOf,
  type StoredItem,
  type StoredPage,
  type TimelineStore,
} from "../session-store.ts";

export interface SideChatRecord {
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
    deletedAt: row.deleted_at === null ? null : Number(row.deleted_at),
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

  chat(id: string): SideChatRecord | undefined {
    const row = this.db.prepare("SELECT * FROM side_chats WHERE id = ?").get(id);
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

  insert({ id, session, agent, created }: SideChatRecord): void {
    this.db
      .prepare("INSERT INTO side_chats (id, session_id, agent, created) VALUES (?, ?, ?, ?)")
      .run(id, session, agent, created);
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
        chat.deletedAt,
        chat.id,
      );
  }

  setSeq(id: string, seq: number): void {
    this.#setSeq.run(seq, id);
  }

  remove(id: string): void {
    this.db.prepare("DELETE FROM side_chats WHERE id = ?").run(id);
  }

  /** The chats deleted before a time, given as their ids. */
  deletedBefore(time: number): string[] {
    return this.db
      .prepare("SELECT id FROM side_chats WHERE deleted_at < ?")
      .all(time)
      .map((row) => String(row.id));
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

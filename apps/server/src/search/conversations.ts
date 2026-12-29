import { DatabaseSync, type StatementSync } from "node:sqlite";
import { timelineItemSchema, withThreadTitles, type TimelineItem } from "@whaleshark/protocol";
import { busyTimeoutMs, readNumber } from "../database.ts";
import { isStoredCodexMark } from "../codex-marks.ts";
import type { IndexedText } from "./index-file.ts";

export interface StoredSession {
  id: string;
  seq: number;
  /** The `seq` at which items last left the conversation or came back, or 0. */
  cutAt: number;
}

const searchedKinds = "('user', 'agent', 'request')";
const maxStepItems = 200;

/**
 * What a person or an agent wrote in an item, with the titles of threads in place of the links to
 * them, or null. Never anything about a secret.
 */
export function writtenText(item: TimelineItem): string | null {
  const text = markdownOf(item);
  return text === null ? null : withThreadTitles(text);
}

function markdownOf(item: TimelineItem): string | null {
  if (item.kind === "agent") return isStoredCodexMark(item.author, item.text) ? null : item.text;
  if (item.kind === "user") return item.automatic || item.news ? null : item.text;
  if (item.kind !== "request" || item.details.kind !== "question") return null;
  return item.details.questions
    .flatMap(({ text }, index) => {
      const answer = item.answers?.[index];
      return [text, ...(answer?.chosen ?? []), answer?.written ?? ""];
    })
    .filter(Boolean)
    .join("\n");
}

/** Reads the conversations from the server's database, which it never writes. */
export class Conversations {
  #db: DatabaseSync;
  #sessions: StatementSync;
  #changed: StatementSync;
  #item: StatementSync;

  constructor(path: string) {
    this.#db = new DatabaseSync(path, {
      readOnly: true,
      timeout: busyTimeoutMs,
      allowExtension: false,
    });
    this.#sessions = this.#db.prepare(
      "SELECT id, seq, cut_at FROM sessions ORDER BY last_activity DESC",
    );
    this.#changed = this.#db.prepare(`SELECT seq, rev,
      CASE WHEN open = 0 AND json_extract(body, '$.kind') IN ${searchedKinds} THEN body END AS body
      FROM timeline_items WHERE session_id = ? AND rev > ? ORDER BY rev LIMIT ${maxStepItems}`);
    this.#item = this.#db.prepare(
      "SELECT body FROM timeline_items WHERE session_id = ? AND seq = ?",
    );
  }

  /** Changes whenever the server wrote something. */
  version(): number {
    return readNumber(this.#db, "PRAGMA data_version", "data_version");
  }

  sessionsIn(project: string): Set<string> {
    const rows = this.#db.prepare("SELECT id FROM sessions WHERE project_id = ?").all(project);
    return new Set(rows.map((row) => String(row.id)));
  }

  /** The coordinator and the threads of a mission, with all their subagents. */
  sessionsOfMission(mission: string): Set<string> {
    const rows = this.#db
      .prepare(
        `WITH RECURSIVE own (id) AS (
          SELECT session FROM mission_sessions WHERE mission = ?
          UNION SELECT s.id FROM own JOIN sessions s ON s.parent_id = own.id
        ) SELECT id FROM own`,
      )
      .all(mission);
    return new Set(rows.map((row) => String(row.id)));
  }

  /** Every session, the most recently active first. */
  sessions(): StoredSession[] {
    return this.#sessions.all().map((row) => ({
      id: String(row.id),
      seq: Number(row.seq),
      cutAt: Number(row.cut_at),
    }));
  }

  /**
   * The texts of some items of a session that changed after `rev`, in the order they changed, and
   * the `rev` of the last item read. `done` when no item is left.
   */
  changedAfter(session: string, rev: number): { texts: IndexedText[]; to: number; done: boolean } {
    const rows = this.#changed.all(session, rev);
    const texts: IndexedText[] = [];
    for (const row of rows) {
      const item = typeof row.body === "string" ? parsed(row.body) : undefined;
      if (item) texts.push({ seq: item.seq, time: item.time, text: writtenText(item) });
    }
    return { texts, to: Number(rows.at(-1)?.rev ?? rev), done: rows.length < maxStepItems };
  }

  item(session: string, seq: number): TimelineItem | undefined {
    const body = this.#item.get(session, seq)?.body;
    return typeof body === "string" ? parsed(body) : undefined;
  }

  close(): void {
    this.#db.close();
  }
}

function parsed(body: string): TimelineItem | undefined {
  try {
    return timelineItemSchema.safeParse(JSON.parse(body)).data;
  } catch {
    return undefined;
  }
}

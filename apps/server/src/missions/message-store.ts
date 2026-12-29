import type { DatabaseSync, SQLOutputValue } from "node:sqlite";

/** The latest message of the person in the chat of each project of a pair, by its item. */
type Wrote = readonly [first: string | null, second: string | null];

interface Pair {
  /** How many messages went without the person, since they last wrote or said yes. */
  sent: number;
  wrote: Wrote;
}

const inOrder = (one: string, other: string): [string, string] =>
  one < other ? [one, other] : [other, one];

const text = (value: SQLOutputValue | undefined) => (value == null ? null : String(value));

/** The pairs of projects that write to each other without a question. Run writes in a transaction. */
export class MessageStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS mission_message_pairs (
      first TEXT NOT NULL REFERENCES missions (id) ON DELETE CASCADE,
      second TEXT NOT NULL REFERENCES missions (id) ON DELETE CASCADE,
      at INTEGER NOT NULL,
      sent INTEGER NOT NULL,
      first_wrote TEXT,
      second_wrote TEXT,
      PRIMARY KEY (first, second)
    ) STRICT`);
  }

  pair(one: string, other: string): Pair | undefined {
    const row = this.#db
      .prepare("SELECT * FROM mission_message_pairs WHERE first=? AND second=?")
      .get(...inOrder(one, other));
    return (
      row && { sent: Number(row.sent), wrote: [text(row.first_wrote), text(row.second_wrote)] }
    );
  }

  allow(one: string, other: string, at: number): void {
    this.#db
      .prepare(
        "INSERT OR IGNORE INTO mission_message_pairs (first,second,at,sent) VALUES (?,?,?,0)",
      )
      .run(...inOrder(one, other), at);
  }

  /** Does nothing for projects that are no pair. */
  count(one: string, other: string, { sent, wrote }: Pair): void {
    this.#db
      .prepare(
        "UPDATE mission_message_pairs SET sent=?, first_wrote=?, second_wrote=? WHERE first=? AND second=?",
      )
      .run(sent, ...wrote, ...inOrder(one, other));
  }

  forget(mission: string): void {
    this.#db
      .prepare("DELETE FROM mission_message_pairs WHERE first=? OR second=?")
      .run(mission, mission);
  }

  /** The latest message of the person in each of the two chats, in the order of the pair. */
  wrote(one: { id: string; session: string }, other: { id: string; session: string }): Wrote {
    const [first, second] = one.id < other.id ? [one, other] : [other, one];
    return [this.#lastWritten(first.session), this.#lastWritten(second.session)];
  }

  #lastWritten(session: string): string | null {
    const row = this.#db
      .prepare(
        `SELECT id FROM timeline_items WHERE session_id=? AND json_extract(body, '$.kind') = 'user'
        AND json_extract(body, '$.news') IS NULL AND json_extract(body, '$.automatic') IS NULL
        AND json_extract(body, '$.from') IS NULL ORDER BY seq DESC LIMIT 1`,
      )
      .get(session);
    return text(row?.id);
  }
}

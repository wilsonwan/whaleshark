import type { DatabaseSync } from "node:sqlite";
import { hubNoticeLifetimeMs, maxHubBatch, type Notification } from "@whaleshark/protocol";
import { inTransaction } from "../session-store.ts";
import { subjectOf } from "./notice.ts";

/** More sessions than a person has open. The oldest go first. */
export const maxOutbox = 500;

export interface Waiting {
  subject: string;
  notice: Notification;
  ended: boolean;
}

/**
 * What a computer has to tell its hub, one row for each session or automation. A row is `new`,
 * `tried` when the hub may have it, `taken` when the hub has it, or `ended` when the hub has to
 * hear that it is over.
 */
export class Outbox {
  readonly #db: DatabaseSync;
  readonly #standing = new Map<string, Notification>();

  constructor(db: DatabaseSync) {
    this.#db = db;
    for (const row of db.prepare("SELECT * FROM hub_outbox WHERE state != 'ended'").all())
      this.#standing.set(String(row.subject), JSON.parse(String(row.notice)) as Notification);
  }

  get standing(): ReadonlyMap<string, Notification> {
    return this.#standing;
  }

  add(notice: Notification, now: number): void {
    const subject = subjectOf(notice);
    const before = this.#db.prepare("SELECT state FROM hub_outbox WHERE subject = ?").get(subject);
    const state = before && before.state !== "new" ? "tried" : "new";
    this.#db
      .prepare(
        "INSERT OR REPLACE INTO hub_outbox (subject, id, notice, state, at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(subject, notice.id, JSON.stringify(notice), state, now);
    this.#standing.set(subject, notice);
    const oldest = this.#db
      .prepare("SELECT subject FROM hub_outbox ORDER BY at DESC LIMIT -1 OFFSET ?")
      .all(maxOutbox);
    for (const row of oldest) this.#delete(String(row.subject));
  }

  end(subject: string, now: number): void {
    this.#standing.delete(subject);
    this.#db.prepare("DELETE FROM hub_outbox WHERE subject = ? AND state = 'new'").run(subject);
    this.#db
      .prepare(
        "UPDATE hub_outbox SET state = 'ended', at = ? WHERE subject = ? AND state != 'ended'",
      )
      .run(now, subject);
  }

  /** The oldest that the hub does not have, noted as tried. */
  next(now: number): Waiting[] {
    this.#dropOld(now);
    const rows = this.#db
      .prepare("SELECT * FROM hub_outbox WHERE state != 'taken' ORDER BY at, subject LIMIT ?")
      .all(maxHubBatch);
    const tried = this.#db.prepare(
      "UPDATE hub_outbox SET state = 'tried' WHERE subject = ? AND state = 'new'",
    );
    inTransaction(this.#db, () => {
      for (const { subject } of rows) tried.run(String(subject));
    });
    return rows.map((row) => ({
      subject: String(row.subject),
      notice: JSON.parse(String(row.notice)) as Notification,
      ended: row.state === "ended",
    }));
  }

  get waits(): boolean {
    return !!this.#db.prepare("SELECT 1 FROM hub_outbox WHERE state != 'taken' LIMIT 1").get();
  }

  /** Notes what the hub has. A row that changed since it was sent waits on. */
  taken(sent: readonly Waiting[]): void {
    const taken = this.#db.prepare(
      "UPDATE hub_outbox SET state = 'taken' WHERE subject = ? AND id = ? AND state = 'tried'",
    );
    const over = this.#db.prepare(
      "DELETE FROM hub_outbox WHERE subject = ? AND id = ? AND state = 'ended'",
    );
    inTransaction(this.#db, () => {
      for (const { subject, notice, ended } of sent) (ended ? over : taken).run(subject, notice.id);
    });
  }

  /** Another hub has to hear of all that still stands. */
  startOver(): void {
    this.#db.exec(
      "DELETE FROM hub_outbox WHERE state = 'ended'; UPDATE hub_outbox SET state = 'new';",
    );
  }

  clear(): void {
    this.#db.exec("DELETE FROM hub_outbox");
    this.#standing.clear();
  }

  #delete(subject: string): void {
    this.#db.prepare("DELETE FROM hub_outbox WHERE subject = ?").run(subject);
    this.#standing.delete(subject);
  }

  /** One that may have arrived stays, so that its end can follow. */
  #dropOld(now: number): void {
    const before = now - hubNoticeLifetimeMs;
    this.#db
      .prepare("UPDATE hub_outbox SET state = 'taken' WHERE state = 'tried' AND at < ?")
      .run(before);
    const old = this.#db
      .prepare("SELECT subject FROM hub_outbox WHERE state IN ('new', 'ended') AND at < ?")
      .all(before);
    for (const { subject } of old) this.#delete(String(subject));
  }
}

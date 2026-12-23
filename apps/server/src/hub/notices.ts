import type { DatabaseSync } from "node:sqlite";
import {
  hubNoticeLifetimeMs,
  hubNoticeSchema,
  maxHubNoticeBytes,
  maxHubNotices,
  type HubNotice,
  type KeptHubNotice,
} from "@whaleshark/protocol";
import { inTransaction } from "../session-store.ts";
import type { SessionClock } from "../timeline.ts";
import { subjectOf } from "./notice.ts";

/** The notices a hub keeps for the phones: the last one about each session or automation. */
export class HubNotices {
  readonly #db: DatabaseSync;
  readonly #clock: SessionClock;
  #timer: unknown;

  constructor(db: DatabaseSync, clock: SessionClock) {
    this.#db = db;
    this.#clock = clock;
  }

  /** The number of the last one that was ever kept. */
  get seq(): number {
    const row = this.#db
      .prepare("SELECT seq FROM sqlite_sequence WHERE name = 'hub_notices'")
      .get();
    return Number(row?.seq ?? 0);
  }

  after(seq: number): KeptHubNotice[] {
    this.expire();
    return this.#db
      .prepare("SELECT seq, computer, notice FROM hub_notices WHERE seq > ? ORDER BY seq")
      .all(seq)
      .map((row) => ({
        seq: Number(row.seq),
        computer: String(row.computer),
        notice: JSON.parse(String(row.notice)) as HubNotice,
      }));
  }

  /** Keeps what it can read and does not have yet, and returns that. */
  keep(computer: string, notices: readonly unknown[]): KeptHubNotice[] {
    const now = this.#clock.now();
    const from = this.seq;
    inTransaction(this.#db, () => {
      for (const given of notices) {
        const { data } = hubNoticeSchema.safeParse(given);
        if (data) this.#put(computer, data, now);
      }
      this.#trim(computer);
    });
    return this.after(from);
  }

  drop(computer: string): void {
    this.#db.prepare("DELETE FROM hub_notices WHERE computer = ?").run(computer);
  }

  clear(): void {
    this.#db.exec("DELETE FROM hub_notices");
    this.stop();
  }

  /** Drops what is too old, now and each time something becomes that. */
  expire(): void {
    this.stop();
    const now = this.#clock.now();
    this.#db.prepare("DELETE FROM hub_notices WHERE at <= ?").run(now - hubNoticeLifetimeMs);
    const oldest = this.#db.prepare("SELECT min(at) AS at FROM hub_notices").get()?.at;
    if (typeof oldest !== "number") return;
    const left = Math.min(oldest + hubNoticeLifetimeMs - now, hubNoticeLifetimeMs);
    this.#timer = this.#clock.setTimeout(() => this.expire(), left);
  }

  stop(): void {
    this.#clock.clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  #put(computer: string, notice: HubNotice, now: number): void {
    const subject = subjectOf(notice);
    const ended = "ended" in notice;
    const before = this.#db
      .prepare("SELECT id, ended FROM hub_notices WHERE computer = ? AND subject = ?")
      .get(computer, subject);
    if (before?.id === notice.id && (before.ended === 1 || !ended)) return;
    const kept = ended ? notice : { ...notice, at: Math.min(notice.at, now) };
    this.#db
      .prepare(
        "INSERT OR REPLACE INTO hub_notices (computer, subject, id, ended, notice, at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(computer, subject, notice.id, Number(ended), JSON.stringify(kept), now);
  }

  #trim(computer: string): void {
    this.#db
      .prepare(
        `DELETE FROM hub_notices WHERE seq IN (
          SELECT seq FROM (
            SELECT seq,
              row_number() OVER newest AS number,
              sum(octet_length(notice)) OVER newest AS bytes
            FROM hub_notices WHERE computer = ? WINDOW newest AS (ORDER BY seq DESC)
          ) WHERE number > ? OR bytes > ?
        )`,
      )
      .run(computer, maxHubNotices, maxHubNoticeBytes);
  }
}

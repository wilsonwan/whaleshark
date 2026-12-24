import type { DatabaseSync } from "node:sqlite";
import type { GuestLinkLasts } from "@whaleshark/protocol";

const hourMs = 60 * 60_000;
export const lengths: Readonly<Record<GuestLinkLasts, number>> = {
  hour: hourMs,
  day: 24 * hourMs,
  week: 7 * 24 * hourMs,
};
/** A timer stands still while the computer sleeps, so nothing waits for an end longer than this. */
export const longestWaitMs = 30_000;

export interface LentFrom {
  computer: string;
  loan: string;
}

export interface StoredLink {
  id: string;
  session: string;
  /** Where the session is lent from, or null for a session of this computer. */
  from: LentFrom | null;
  /** Since when the computer that lends the session is away, or null while it is there. */
  away: number | null;
  /** Whether that computer gave its notice of the link. */
  told: boolean;
  name: string;
  scope: "all" | "new";
  /** Items of the session up to this one are never copied. */
  after: number;
  lasts: GuestLinkLasts;
  suggest: boolean;
  made: number;
  until: number;
  /** SHA-256 in base64. The secret and the key of the browser themselves are never kept. */
  secret: string;
  key: string | null;
  /** The address of the page that the link was made for. It works under no other. */
  origin: string;
  opened: number | null;
  seen: number | null;
}

export interface StoredSuggestion {
  id: string;
  text: string;
  at: number;
}

/** The switch, the port and the links of guests, as they outlast a restart. */
export class GuestStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  get active(): boolean {
    return this.#db.prepare("SELECT active FROM guests").get()?.active === 1;
  }

  set active(isOn: boolean) {
    this.#db
      .prepare(
        "INSERT INTO guests (only, active, port) VALUES (1, ?, 0) ON CONFLICT DO UPDATE SET active = excluded.active",
      )
      .run(Number(isOn));
  }

  /** The port that the links name, or 0 before there was one. */
  get port(): number {
    return Number(this.#db.prepare("SELECT port FROM guests").get()?.port ?? 0);
  }

  set port(port: number) {
    this.#db.prepare("UPDATE guests SET port = ?").run(port);
  }

  links(): StoredLink[] {
    return this.#db
      .prepare("SELECT * FROM guest_links ORDER BY made, id")
      .all()
      .map((row) => ({
        id: String(row.id),
        session: String(row.session),
        from:
          row.computer === null || row.loan === null
            ? null
            : { computer: String(row.computer), loan: String(row.loan) },
        away: row.away === null ? null : Number(row.away),
        told: row.told === 1,
        name: String(row.name),
        scope: row.scope === "all" ? "all" : "new",
        after: Number(row.after),
        lasts: String(row.lasts) as GuestLinkLasts,
        suggest: row.suggest === 1,
        made: Number(row.made),
        until: Number(row.until),
        secret: String(row.secret),
        key: row.key === null ? null : String(row.key),
        origin: String(row.origin),
        opened: row.opened === null ? null : Number(row.opened),
        seen: row.seen === null ? null : Number(row.seen),
      }));
  }

  add(link: StoredLink): void {
    this.#db
      .prepare(
        `INSERT INTO guest_links
          (id, session, name, scope, after, lasts, suggest, made, until, secret, key, origin, opened, seen, computer, loan, away, told)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        link.id,
        link.session,
        link.name,
        link.scope,
        link.after,
        link.lasts,
        Number(link.suggest),
        link.made,
        link.until,
        link.secret,
        link.key,
        link.origin,
        link.opened,
        link.seen,
        link.from?.computer ?? null,
        link.from?.loan ?? null,
        link.away,
        Number(link.told),
      );
  }

  /** Moves every time of the links back, as the clock was. */
  setBack(ms: number): void {
    this.#db
      .prepare("UPDATE guest_links SET made = made - ?, until = until - ?, away = away - ?")
      .run(ms, ms, ms);
  }

  away(id: string, since: number | null): void {
    this.#db.prepare("UPDATE guest_links SET away = ? WHERE id = ?").run(since, id);
  }

  told(id: string): void {
    this.#db.prepare("UPDATE guest_links SET told = 1 WHERE id = ?").run(id);
  }

  remove(id: string): void {
    this.#db.prepare("DELETE FROM guest_links WHERE id = ?").run(id);
  }

  /** False when another browser opened the link first. */
  open(id: string, key: string, now: number): boolean {
    const { changes } = this.#db
      .prepare("UPDATE guest_links SET key = ?, opened = ? WHERE id = ? AND key IS NULL")
      .run(key, now, id);
    return Number(changes) === 1;
  }

  saw(id: string, now: number): void {
    this.#db.prepare("UPDATE guest_links SET seen = ? WHERE id = ?").run(now, id);
  }

  suggestion(link: string): StoredSuggestion | undefined {
    const row = this.#db
      .prepare("SELECT id, text, at FROM guest_suggestions WHERE link = ? AND text IS NOT NULL")
      .get(link);
    return row && { id: String(row.id), text: String(row.text), at: Number(row.at) };
  }

  /** How many came since then, also those that were closed. */
  suggestedSince(link: string, since: number): number {
    this.#db
      .prepare("DELETE FROM guest_suggestions WHERE link = ? AND text IS NULL AND at <= ?")
      .run(link, since);
    const row = this.#db
      .prepare("SELECT count(*) AS count FROM guest_suggestions WHERE link = ? AND at > ?")
      .get(link, since);
    return Number(row?.count);
  }

  suggest(link: string, { id, text, at }: StoredSuggestion): void {
    this.#db
      .prepare("INSERT INTO guest_suggestions (id, link, at, text) VALUES (?, ?, ?, ?)")
      .run(id, link, at, text);
  }

  /** Forgets what a suggestion said, and keeps that there was one. */
  closeSuggestion(link: string, id: string): boolean {
    const { changes } = this.#db
      .prepare(
        "UPDATE guest_suggestions SET text = NULL WHERE link = ? AND id = ? AND text IS NOT NULL",
      )
      .run(link, id);
    return Number(changes) === 1;
  }
}

export interface StoredLoan {
  id: string;
  session: string;
  name: string;
  scope: "all" | "new";
  /** Items of the session up to this one are never copied. */
  after: number;
  lasts: GuestLinkLasts;
  made: number;
  until: number;
  /** Whether the hub was ever sent something of it. */
  used: boolean;
  /** Whether it ended and the hub may not know that yet. */
  over: boolean;
}

/** What this computer lends to the hub `hub`, as it outlasts a restart. */
export class LoanStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  /** Forgets what was lent to any other hub. */
  loans(hub: string | null): StoredLoan[] {
    this.#db.prepare("DELETE FROM guest_loans WHERE hub IS NOT ?").run(hub);
    return this.#db
      .prepare("SELECT * FROM guest_loans ORDER BY made, id")
      .all()
      .map((row) => ({
        id: String(row.id),
        session: String(row.session),
        name: String(row.name),
        scope: row.scope === "all" ? "all" : "new",
        after: Number(row.after),
        lasts: String(row.lasts) as GuestLinkLasts,
        made: Number(row.made),
        until: Number(row.until),
        used: row.used === 1,
        over: row.over === 1,
      }));
  }

  add(hub: string, loan: StoredLoan): void {
    this.#db
      .prepare(
        `INSERT INTO guest_loans
          (id, hub, session, name, scope, after, lasts, made, until, used, over)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        loan.id,
        hub,
        loan.session,
        loan.name,
        loan.scope,
        loan.after,
        loan.lasts,
        loan.made,
        loan.until,
        Number(loan.used),
        Number(loan.over),
      );
  }

  /** Moves every time of the loans back, as the clock was. */
  setBack(ms: number): void {
    this.#db.prepare("UPDATE guest_loans SET made = made - ?, until = until - ?").run(ms, ms);
  }

  use(id: string): void {
    this.#db.prepare("UPDATE guest_loans SET used = 1 WHERE id = ?").run(id);
  }

  /** Keeps nothing of it but that it ended, until the hub knows. */
  over(id: string): void {
    this.#db
      .prepare("UPDATE guest_loans SET over = 1, name = '', session = '', after = 0 WHERE id = ?")
      .run(id);
  }

  remove(id: string): void {
    this.#db.prepare("DELETE FROM guest_loans WHERE id = ?").run(id);
  }
}

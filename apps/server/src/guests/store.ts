import type { DatabaseSync } from "node:sqlite";
import type { GuestLinkLasts } from "@whaleshark/protocol";

const hourMs = 60 * 60_000;
export const lengths: Readonly<Record<GuestLinkLasts, number>> = {
  hour: hourMs,
  day: 24 * hourMs,
  week: 7 * 24 * hourMs,
};

export interface StoredLink {
  id: string;
  session: string;
  name: string;
  scope: "all" | "new";
  /** Items of the session up to this one are never copied. */
  after: number;
  lasts: GuestLinkLasts;
  suggest: boolean;
  made: number;
  until: number;
  /** SHA-256 in base64. The secret and the cookie themselves are never kept. */
  secret: string;
  cookie: string | null;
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
        name: String(row.name),
        scope: row.scope === "all" ? "all" : "new",
        after: Number(row.after),
        lasts: String(row.lasts) as GuestLinkLasts,
        suggest: row.suggest === 1,
        made: Number(row.made),
        until: Number(row.until),
        secret: String(row.secret),
        cookie: row.cookie === null ? null : String(row.cookie),
        opened: row.opened === null ? null : Number(row.opened),
        seen: row.seen === null ? null : Number(row.seen),
      }));
  }

  add(link: StoredLink): void {
    this.#db
      .prepare(
        `INSERT INTO guest_links
          (id, session, name, scope, after, lasts, suggest, made, until, secret, cookie, opened, seen)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        link.cookie,
        link.opened,
        link.seen,
      );
  }

  remove(id: string): void {
    this.#db.prepare("DELETE FROM guest_links WHERE id = ?").run(id);
  }

  /** False when another browser opened the link first. */
  open(id: string, cookie: string, now: number): boolean {
    const { changes } = this.#db
      .prepare("UPDATE guest_links SET cookie = ?, opened = ? WHERE id = ? AND cookie IS NULL")
      .run(cookie, now, id);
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

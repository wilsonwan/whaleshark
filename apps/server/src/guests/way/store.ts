import type { DatabaseSync } from "node:sqlite";
import type { GuestAudience } from "@whaleshark/protocol";

export interface OutsideChoice {
  to: GuestAudience;
  /** The public name that a person agreed to. */
  name: string | null;
  port: number;
  /** Whether the sign-out of the device began and did not end yet. */
  isLeaving: boolean;
}

const nothing: OutsideChoice = { to: "here", name: null, port: 443, isLeaving: false };

/** Whom a person let in from outside, as it outlasts a restart. */
export class OutsideStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  get choice(): OutsideChoice {
    const row = this.#db.prepare("SELECT audience, name, port, leaving FROM guest_outside").get();
    if (!row) return nothing;
    return {
      to: row.audience === "network" || row.audience === "anyone" ? row.audience : "here",
      name: row.name === null ? null : String(row.name),
      port: Number(row.port),
      isLeaving: row.leaving === 1,
    };
  }

  change(changes: Partial<OutsideChoice>): void {
    const { to, name, port, isLeaving } = { ...this.choice, ...changes };
    this.#db
      .prepare(
        `INSERT INTO guest_outside (only, audience, name, port, leaving) VALUES (1, ?, ?, ?, ?)
          ON CONFLICT DO UPDATE SET audience = excluded.audience, name = excluded.name, port = excluded.port,
            leaving = excluded.leaving`,
      )
      .run(to, name, port, Number(isLeaving));
  }
}

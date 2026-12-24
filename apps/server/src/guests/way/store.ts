import type { DatabaseSync } from "node:sqlite";
import type { GuestAudience } from "@whaleshark/protocol";

export interface OutsideChoice {
  to: GuestAudience;
  /** The public name that a person agreed to. */
  name: string | null;
  port: number;
}

const nothing: OutsideChoice = { to: "here", name: null, port: 443 };

/** Whom a person let in from outside, as it outlasts a restart. */
export class OutsideStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  get choice(): OutsideChoice {
    const row = this.#db.prepare("SELECT audience, name, port FROM guest_outside").get();
    if (!row) return nothing;
    return {
      to: row.audience === "network" || row.audience === "anyone" ? row.audience : "here",
      name: row.name === null ? null : String(row.name),
      port: Number(row.port),
    };
  }

  change(changes: Partial<OutsideChoice>): void {
    const { to, name, port } = { ...this.choice, ...changes };
    this.#db
      .prepare(
        `INSERT INTO guest_outside (only, audience, name, port) VALUES (1, ?, ?, ?)
          ON CONFLICT DO UPDATE SET audience = excluded.audience, name = excluded.name, port = excluded.port`,
      )
      .run(to, name, port);
  }
}

import type { DatabaseSync } from "node:sqlite";

/** The result of a turn for a starter on another computer, which asks for it when it is back. */
export interface EndedTurn {
  /** Another number for each turn of a session. */
  turn: number;
  state: "done" | "stopped" | "error";
  report?: string;
  error?: string;
}

/**
 * Whose the last turn of a session is that an agent started: the starter's, which `runs` or
 * `ended`, or that of `another`.
 */
export type TurnOwner = "runs" | "ended" | "another";

/** Keeps which turns of a top-level session belong to the session whose agent started it. */
export class StarterTurns {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS starter_turns (
      session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
      owner TEXT NOT NULL,
      ended TEXT
    ) STRICT`);
  }

  owner(session: string): TurnOwner | undefined {
    const row = this.#db
      .prepare("SELECT owner FROM starter_turns WHERE session_id = ?")
      .get(session);
    return row && (String(row.owner) as TurnOwner);
  }

  lastEnded(session: string): EndedTurn | undefined {
    const ended = this.#db
      .prepare("SELECT ended FROM starter_turns WHERE session_id = ?")
      .get(session)?.ended;
    return typeof ended === "string" ? (JSON.parse(ended) as EndedTurn) : undefined;
  }

  begins(session: string, owner: Exclude<TurnOwner, "ended">): void {
    this.#db
      .prepare(`INSERT INTO starter_turns (session_id, owner) VALUES (?, ?)
        ON CONFLICT (session_id) DO UPDATE SET owner = excluded.owner`)
      .run(session, owner);
  }

  ends(session: string, ended?: EndedTurn): void {
    this.#db
      .prepare(
        "UPDATE starter_turns SET owner = 'ended', ended = coalesce(?, ended) WHERE session_id = ?",
      )
      .run(ended ? JSON.stringify(ended) : null, session);
  }
}

import type { DatabaseSync } from "node:sqlite";

/** Keeps which tools the agent of a session loaded, for the next connection of that session. */
export class LoadedTools {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS loaded_tools (
      id INTEGER PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      tool TEXT NOT NULL,
      UNIQUE (session_id, tool)
    ) STRICT`);
  }

  /** In the order in which they were first loaded. */
  of(session: string): string[] {
    return this.#db
      .prepare("SELECT tool FROM loaded_tools WHERE session_id = ? ORDER BY id")
      .all(session)
      .map(({ tool }) => String(tool));
  }

  add(session: string, tools: readonly string[]): void {
    this.#db
      .prepare(`INSERT INTO loaded_tools (session_id, tool)
        SELECT ?, value FROM json_each(?) WHERE true ORDER BY key
        ON CONFLICT DO NOTHING`)
      .run(session, JSON.stringify(tools));
  }
}

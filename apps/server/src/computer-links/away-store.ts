import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { AwayRun } from "../sessions.ts";
import { newsSchema, type News } from "./wire.ts";

/** A session on another computer that one here started. */
export interface AwaySessionRow {
  /** Its `awaySessionId` with the role `for`. */
  id: string;
  computer: string;
  /** Its id on that computer. */
  session: string;
  starter: string;
  isChild: boolean;
  created: number;
  /** Where it stood when this computer last heard of it. */
  news: News;
  /** The run in the timeline of the starter that is not over. */
  run: AwayRun | undefined;
}

const runSchema = z.object({ id: z.string(), seq: z.number(), time: z.number() });

const allStarts = "(SELECT * FROM pending_away_starts UNION ALL SELECT * FROM kept_away_starts)";
const allSessions = "(SELECT * FROM away_sessions UNION ALL SELECT * FROM kept_away_sessions)";

/**
 * Keeps what is known of the threads of projects on other computers when the sessions that started
 * them are deleted. `selected` is a query with one parameter that gives the ids of those sessions.
 */
export function keepAwayThreads(db: DatabaseSync, selected: string, key: string): void {
  const tables = db
    .prepare(
      "SELECT count(*) AS n FROM sqlite_schema WHERE type='table' AND name IN ('mission_away','kept_away_sessions')",
    )
    .get();
  if (tables?.n !== 2) return;
  const starts = "SELECT start_id FROM mission_away WHERE start_id IS NOT NULL";
  db.prepare(`INSERT INTO kept_away_starts SELECT * FROM pending_away_starts
    WHERE starter IN (${selected}) AND id IN (${starts})`).run(key);
  db.prepare(`INSERT INTO kept_away_sessions SELECT * FROM away_sessions
    WHERE starter IN (${selected}) AND (json_extract(news, '$.startId') IN (${starts}) OR id IN (
      SELECT t.away FROM mission_threads t JOIN mission_away a ON a.mission = t.mission AND a.part = t.part
      WHERE t.away IS NOT NULL))`).run(key);
}

export class AwayStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS pending_away_starts (
      id TEXT PRIMARY KEY,
      computer TEXT NOT NULL,
      starter TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      is_child INTEGER NOT NULL,
      created INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS visitor_starts (
      session TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
      start_id TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS kept_away_starts (
      id TEXT PRIMARY KEY,
      computer TEXT NOT NULL,
      starter TEXT NOT NULL,
      is_child INTEGER NOT NULL,
      created INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS kept_away_sessions (
      id TEXT PRIMARY KEY,
      starter TEXT NOT NULL,
      computer TEXT NOT NULL,
      session TEXT NOT NULL,
      is_child INTEGER NOT NULL,
      created INTEGER NOT NULL,
      is_working INTEGER NOT NULL,
      news TEXT NOT NULL,
      run TEXT
    ) STRICT;`);
  }

  rememberStart(
    id: string,
    computer: string,
    starter: string,
    isChild: boolean,
    created: number,
  ): void {
    this.#db
      .prepare("INSERT INTO pending_away_starts VALUES (?, ?, ?, ?, ?)")
      .run(id, computer, starter, Number(isChild), created);
  }

  pendingStarts(computer: string) {
    return this.#db
      .prepare(`SELECT id, starter FROM ${allStarts} WHERE computer = ?`)
      .all(computer)
      .map(({ id, starter }) => ({ session: String(starter), startId: String(id) }));
  }

  sessionForStart(starter: string, startId: string): string | undefined {
    const row = this.#db
      .prepare(`SELECT session FROM visitor_starts JOIN sessions ON sessions.id = visitor_starts.session
      WHERE started_away = ? AND start_id = ?`)
      .get(starter, startId);
    return row && String(row.session);
  }

  findStart(id: string, computer: string, starter: string) {
    const row = this.#db
      .prepare(
        `SELECT is_child, created FROM ${allStarts} WHERE id = ? AND computer = ? AND starter = ?`,
      )
      .get(id, computer, starter);
    return row && { isChild: row.is_child === 1, created: Number(row.created) };
  }

  starterOf(startId: string): string | undefined {
    const row = this.#db.prepare(`SELECT starter FROM ${allStarts} WHERE id = ?`).get(startId);
    return row && String(row.starter);
  }

  isPending(id: string): boolean {
    return !!this.#db.prepare(`SELECT 1 FROM ${allStarts} WHERE id = ?`).get(id);
  }

  forgetStart(id: string): void {
    for (const table of ["pending_away_starts", "kept_away_starts"])
      this.#db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
  }

  forgetStarts(computer: string): void {
    for (const table of ["pending_away_starts", "kept_away_starts"])
      this.#db.prepare(`DELETE FROM ${table} WHERE computer = ?`).run(computer);
  }

  recordVisitorStart(session: string, id: string): void {
    this.#db.prepare("INSERT INTO visitor_starts VALUES (?, ?)").run(session, id);
  }

  visitorStart(session: string): string | undefined {
    const row = this.#db
      .prepare("SELECT start_id FROM visitor_starts WHERE session = ?")
      .get(session);
    return row && String(row.start_id);
  }

  add({ id, computer, session, starter, isChild, created, news, run }: AwaySessionRow): void {
    const isHere = this.#db.prepare("SELECT 1 FROM sessions WHERE id = ?").get(starter);
    this.#db
      .prepare(
        `INSERT OR IGNORE INTO ${isHere ? "away_sessions" : "kept_away_sessions"} (id, starter, computer, session, is_child, created, is_working, news, run) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        starter,
        computer,
        session,
        Number(isChild),
        created,
        Number(isWorking(news)),
        JSON.stringify(news),
        run ? JSON.stringify(run) : null,
      );
  }

  set(id: string, news: News, run: AwayRun | undefined): void {
    for (const table of ["away_sessions", "kept_away_sessions"])
      this.#db
        .prepare(`UPDATE ${table} SET is_working = ?, news = ?, run = ? WHERE id = ?`)
        .run(Number(isWorking(news)), JSON.stringify(news), run ? JSON.stringify(run) : null, id);
  }

  forgetKept(id: string): void {
    this.#db.prepare("DELETE FROM kept_away_sessions WHERE id = ?").run(id);
  }

  get(id: string): AwaySessionRow | undefined {
    return this.#read("id = ?", id)[0];
  }

  /** The newest one with this id on any computer. */
  withSession(session: string): AwaySessionRow | undefined {
    return this.#read("session = ? ORDER BY created DESC LIMIT 1", session)[0];
  }

  /** What came of a start. */
  withStart(startId: string, computer: string): AwaySessionRow | undefined {
    return this.#read(
      "computer = ? AND json_extract(news, '$.startId') = ? LIMIT 1",
      computer,
      startId,
    )[0];
  }

  childrenOf(starter: string, limit: number): AwaySessionRow[] {
    return this.#read("starter = ? AND is_child = 1 ORDER BY created DESC LIMIT ?", starter, limit);
  }

  computersOf(starter: string): string[] {
    return this.#db
      .prepare(`SELECT DISTINCT computer FROM ${allSessions} WHERE starter = ?`)
      .all(starter)
      .map((row) => String(row.computer));
  }

  working(computer: string): AwaySessionRow[] {
    return this.#read("computer = ? AND is_working = 1", computer);
  }

  startersWithWorkingChildren(): string[] {
    return this.#db
      .prepare("SELECT DISTINCT starter FROM away_sessions WHERE is_child = 1 AND is_working = 1")
      .all()
      .map(({ starter }) => String(starter));
  }

  workingChildren(starter: string): number {
    const row = this.#db
      .prepare(
        "SELECT count(*) AS n FROM away_sessions WHERE starter = ? AND is_child = 1 AND is_working = 1",
      )
      .get(starter);
    return Number(row?.n);
  }

  #read(where: string, ...values: (string | number)[]): AwaySessionRow[] {
    return this.#db
      .prepare(`SELECT * FROM ${allSessions} WHERE ${where}`)
      .all(...values)
      .map((row) => ({
        id: String(row.id),
        computer: String(row.computer),
        session: String(row.session),
        starter: String(row.starter),
        isChild: row.is_child === 1,
        created: Number(row.created),
        news: newsSchema.parse(JSON.parse(String(row.news))),
        run: typeof row.run === "string" ? runSchema.parse(JSON.parse(row.run)) : undefined,
      }));
  }
}

export const isWorking = ({ state }: Pick<News, "state">) =>
  state === "working" || state === "needs-you";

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
    CREATE TABLE IF NOT EXISTS untracked_away_starts (
      id TEXT PRIMARY KEY REFERENCES pending_away_starts(id) ON DELETE CASCADE
    ) STRICT;
    CREATE TABLE IF NOT EXISTS visitor_starts (
      session TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
      start_id TEXT NOT NULL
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
      .prepare("SELECT id, starter FROM pending_away_starts WHERE computer = ?")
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
        "SELECT is_child, created FROM pending_away_starts WHERE id = ? AND computer = ? AND starter = ?",
      )
      .get(id, computer, starter);
    return row && { isChild: row.is_child === 1, created: Number(row.created) };
  }

  isPending(id: string): boolean {
    return !!this.#db.prepare("SELECT 1 FROM pending_away_starts WHERE id = ?").get(id);
  }

  markUntracked(id: string): void {
    this.#db.prepare("INSERT OR IGNORE INTO untracked_away_starts VALUES (?)").run(id);
  }

  /** A computer that did not record start ids cannot rule out this start, even after an update. */
  isUntracked(id: string): boolean {
    return !!this.#db.prepare("SELECT 1 FROM untracked_away_starts WHERE id = ?").get(id);
  }

  forgetStart(id: string): void {
    this.#db.prepare("DELETE FROM pending_away_starts WHERE id = ?").run(id);
  }

  forgetStarts(computer: string): void {
    this.#db.prepare("DELETE FROM pending_away_starts WHERE computer = ?").run(computer);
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
    this.#db
      .prepare(
        "INSERT OR IGNORE INTO away_sessions (id, starter, computer, session, is_child, created, is_working, news, run) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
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
    this.#db
      .prepare("UPDATE away_sessions SET is_working = ?, news = ?, run = ? WHERE id = ?")
      .run(Number(isWorking(news)), JSON.stringify(news), run ? JSON.stringify(run) : null, id);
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
      .prepare("SELECT DISTINCT computer FROM away_sessions WHERE starter = ?")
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
      .prepare(`SELECT * FROM away_sessions WHERE ${where}`)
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

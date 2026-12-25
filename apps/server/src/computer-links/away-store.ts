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

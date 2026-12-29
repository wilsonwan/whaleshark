import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { errorCode, missionLimits } from "@whaleshark/protocol";
import { ActionError } from "../sessions.ts";
import type { MissionStore } from "./store.ts";

/** The most parts of a plan after one was added. The places above are for threads that come back. */
export const fullPlan = 180;

/** The plan is full, and no thread of it can leave. */
export class TooManyThreads extends ActionError {
  constructor(text: string) {
    super(errorCode.limitReached, text);
  }
}

type Row = Record<string, SQLOutputValue>;

const columns = "mission,id,position,title,detail,state,note,updated";
const inList = "IN (SELECT value FROM json_each(?))";
/** An older server may have made a part again that left the plan. Then the plan counts. */
const isOld = `NOT EXISTS (SELECT 1 FROM mission_parts p WHERE p.mission=o.mission AND p.id=o.id)`;
const restingSince = `CASE o.state WHEN 'done' THEN coalesce(t.resolved_at, o.updated)
  ELSE coalesce(t.dismissed_at, o.updated) END`;

/**
 * The parts that made room in the plan of their mission. They were resolved or turned down.
 * What writes runs in the caller's transaction.
 */
export class OldParts {
  readonly #db: DatabaseSync;
  readonly #counts = new Map<string, { all: number; done: number }>();

  constructor(db: DatabaseSync) {
    this.#db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS mission_old_parts (
      mission TEXT NOT NULL REFERENCES missions (id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      position INTEGER NOT NULL,
      title TEXT NOT NULL,
      detail TEXT NOT NULL,
      state TEXT NOT NULL,
      note TEXT NOT NULL,
      updated INTEGER NOT NULL,
      moved_at INTEGER NOT NULL,
      PRIMARY KEY (mission, id)
    ) STRICT;`);
  }

  rows(mission: string, ids: readonly string[]): Row[] {
    return this.#db
      .prepare(
        `SELECT o.* FROM mission_old_parts o WHERE o.mission=? AND o.id ${inList} AND ${isOld}`,
      )
      .all(mission, JSON.stringify(ids));
  }

  has(mission: string, part: string): boolean {
    return !!this.#db
      .prepare(`SELECT 1 FROM mission_old_parts o WHERE o.mission=? AND o.id=? AND ${isOld}`)
      .get(mission, part);
  }

  /** The one at rest last first. */
  ids(mission: string): string[] {
    return this.#db
      .prepare(
        `SELECT o.id FROM mission_old_parts o
        LEFT JOIN mission_threads t ON t.mission=o.mission AND t.part=o.id
        WHERE o.mission=? AND ${isOld} ORDER BY ${restingSince} DESC, o.position DESC`,
      )
      .all(mission)
      .map(({ id }) => String(id));
  }

  titles(mission: string): { id: string; title: string }[] {
    if (!this.count(mission).all) return [];
    return this.#db
      .prepare(
        `SELECT o.id, o.title FROM mission_old_parts o WHERE o.mission=? AND ${isOld}
        ORDER BY o.position`,
      )
      .all(mission)
      .map(({ id, title }) => ({ id: String(id), title: String(title) }));
  }

  count(mission: string): { all: number; done: number } {
    const known = this.#counts.get(mission);
    if (known) return known;
    const row = this.#db
      .prepare(
        `SELECT count(*) AS n, count(*) FILTER (WHERE o.state='done' OR (
          o.state IN ('working','checking') AND t.dismissed_at IS NULL AND o.id NOT IN (
            SELECT part FROM mission_sessions WHERE mission=?1 AND part IS NOT NULL))) AS done
        FROM mission_old_parts o
        LEFT JOIN mission_threads t ON t.mission=o.mission AND t.part=o.id
        WHERE o.mission=?1 AND ${isOld}`,
      )
      .get(mission)!;
    const count = { all: Number(row.n), done: Number(row.done) };
    if (!this.#db.isTransaction) this.#counts.set(mission, count);
    return count;
  }

  /** How many were resolved by somebody who did not say that they were finished. */
  unchecked(mission: string): number {
    const row = this.#db
      .prepare(
        `SELECT count(*) AS n FROM mission_old_parts o
        JOIN mission_threads t ON t.mission=o.mission AND t.part=o.id
        WHERE o.mission=? AND o.state='done' AND t.resolved_at IS NOT NULL
          AND t.resolved_by IN ('person', 'quiet') AND ${isOld}`,
      )
      .get(mission)!;
    return Number(row.n);
  }

  /** False when there is no such part here. It stays where it is. */
  save(
    mission: string,
    {
      id,
      title,
      detail,
      state,
      note,
      updatedAt,
    }: Record<"id" | "title" | "detail" | "state" | "note", string> & { updatedAt: number },
  ): boolean {
    this.#counts.delete(mission);
    return !!this.#db
      .prepare(
        `UPDATE mission_old_parts SET title=?,detail=?,state=?,note=?,updated=?
        WHERE mission=? AND id=?`,
      )
      .run(title, detail, state, note, updatedAt, mission, id).changes;
  }

  leave(mission: string, parts: readonly string[], now: number): void {
    if (!parts.length) return;
    this.#counts.delete(mission);
    const ids = JSON.stringify(parts);
    this.#db
      .prepare(
        `INSERT OR REPLACE INTO mission_old_parts (${columns},moved_at)
        SELECT ${columns},? FROM mission_parts WHERE mission=? AND id ${inList}`,
      )
      .run(now, mission, ids);
    this.#db
      .prepare(`DELETE FROM mission_parts WHERE mission=? AND id ${inList}`)
      .run(mission, ids);
  }

  comeBack(mission: string, parts: readonly string[]): void {
    if (!parts.length) return;
    this.#counts.delete(mission);
    const ids = JSON.stringify(parts);
    this.#db
      .prepare(
        `INSERT INTO mission_parts (${columns})
        SELECT ${columns} FROM mission_old_parts WHERE mission=? AND id ${inList}`,
      )
      .run(mission, ids);
    this.#db
      .prepare(`DELETE FROM mission_old_parts WHERE mission=? AND id ${inList}`)
      .run(mission, ids);
  }

  remove(mission: string, part: string): void {
    this.#counts.delete(mission);
    this.#db.prepare("DELETE FROM mission_old_parts WHERE mission=? AND id=?").run(mission, part);
  }

  /**
   * Gives each part a position of its own again. An older server puts a new part right after the
   * plan, where one that left can stand when the last part of the plan was dropped.
   */
  mendPositions(): void {
    const clashes = this.#db
      .prepare(
        `SELECT p.mission, min(p.position) AS position FROM mission_parts p
        JOIN mission_old_parts o ON o.mission=p.mission AND o.position=p.position AND ${isOld}
        GROUP BY p.mission`,
      )
      .all();
    for (const { mission, position } of clashes)
      this.#db
        .prepare(
          `UPDATE mission_parts SET position=position-?1+1+max(
            (SELECT max(position) FROM mission_old_parts WHERE mission=?2),
            (SELECT max(position) FROM mission_parts WHERE mission=?2))
          WHERE mission=?2 AND position>=?1`,
        )
        .run(position!, mission!);
  }
}

/** A thread of the plan that is resolved or was turned down. */
export interface Resting {
  id: string;
  since: number;
  /** Whether it has an open pull request, or an open ask names it. */
  isNeeded: boolean;
}

/** What a change does to the size of a plan. */
export interface PlanChange {
  adds?: number;
  /** What comes back when it left the plan. The others have no meaning here. */
  back?: Iterable<string>;
  drops?: Iterable<string>;
  /** What the change is about beside that, which stays. */
  named?: Iterable<string>;
}

interface Facts {
  /** The parts of the plan in its order, without what the change drops. */
  plan: readonly string[];
  adds: number;
  back: number;
  /** How many threads are being started that are not in the plan yet. */
  starts: number;
  /** In the order of the plan. */
  resting: readonly Resting[];
  /** What stays whatever it is. */
  held: ReadonlySet<string>;
}

/**
 * Which threads leave the plan for a change, in the order in which they go. The part made last
 * goes only when one is added behind it and nothing else is left. Throws when it does not fit.
 */
export function leaving({ plan, adds, back, starts, resting, held }: Facts): string[] {
  if (!adds && !back) return [];
  const last = plan.at(-1);
  const free = resting
    .filter(({ id }) => !held.has(id) && (adds > 0 || id !== last))
    .sort(
      (a, b) =>
        Number(a.id === last) - Number(b.id === last) ||
        Number(a.isNeeded) - Number(b.isNeeded) ||
        a.since - b.since,
    )
    .map(({ id }) => id);
  const size = plan.length + adds + back;
  if (adds && size + starts - free.length > fullPlan)
    throw new TooManyThreads(
      `${plan.length + back + starts - free.length} threads of this project are open, and ${fullPlan} is the most. Resolve with mission_resolve those with nothing left to do, or drop from the plan what is not needed with mission_part`,
    );
  if (size - free.length > missionLimits.parts)
    throw new TooManyThreads("This project has too many open threads. Resolve some of them first.");
  return free.slice(0, Math.max(0, size - fullPlan));
}

interface Options {
  store: MissionStore;
  resting: (mission: string) => Resting[];
  /** The threads that are being started, resolved or stopped now. */
  busy: (mission: string) => Iterable<string>;
  now: () => number;
}

/** Keeps the plans within their size. */
export class PlanRoom {
  readonly #options: Options;

  constructor(options: Options) {
    this.#options = options;
  }

  /** Throws when a change does not fit, and changes nothing. */
  check(mission: string, change: PlanChange): void {
    this.#look(mission, change);
  }

  /** Runs in the transaction of the change, before what it adds is written. */
  make(mission: string, change: PlanChange): void {
    const { leaves, back } = this.#look(mission, change);
    const { store, now } = this.#options;
    store.old.leave(mission, leaves, now());
    store.old.comeBack(mission, back);
  }

  #look(mission: string, { adds = 0, back = [], drops = [], named = [] }: PlanChange) {
    const { store, resting, busy } = this.#options;
    const returning = store.old.rows(mission, [...back]).map(({ id }) => String(id));
    if (!adds && !returning.length) return { leaves: [], back: [] };
    const dropped = new Set(drops);
    const others = new Set(named);
    const starting = [...busy(mission)];
    const plan = store.planIds(mission).filter((id) => !dropped.has(id));
    const leaves = leaving({
      plan,
      adds,
      back: returning.length,
      starts: starting.filter((id) => !others.has(id) && !store.hasPart(mission, id)).length,
      resting: resting(mission).filter(({ id }) => !dropped.has(id)),
      held: new Set([...others, ...starting, ...back]),
    });
    return { leaves, back: returning };
  }
}

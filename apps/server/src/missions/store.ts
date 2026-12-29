import { randomBytes } from "node:crypto";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import {
  errorCode,
  missionLimits,
  type Mission,
  type MissionAgent,
  type MissionAsk,
  type MissionDecision,
  type MissionPart,
  type PermissionMode,
} from "@whaleshark/protocol";
import { MethodError } from "../method-error.ts";
import { OldParts } from "./old-parts.ts";

/** Fits where the protocol takes the id of a request too, as a notice about an ask has one. */
export function newId() {
  return randomBytes(16).toString("base64url").replaceAll("_", "-");
}

type Row = Record<string, SQLOutputValue>;

export interface Definition {
  title: string;
  icon: string;
  color?: string;
  goal: string;
  /** What the server filled in for the person. It counts only while it is still the same. */
  standIn?: { goal?: string };
  /** How the project began: `waits` or `begins`. */
  opening?: string;
  endless: boolean;
  folders: string[];
  coordinator: MissionAgent;
  worker: MissionAgent;
  maxSessions: number;
  rules: string;
  /** The permission mode of the coordinator, for the case that it needs a new session. */
  mode?: PermissionMode;
  /** How much it notifies, as it was stored: absent, or a word of any version. */
  notify?: string;
  /** Present when the person wants to hear of each thread as soon as it is done. */
  reports?: "each";
  /** The version of the instructions that the coordinator has. */
  taught?: number;
  /** The message that brought them. */
  taughtIn?: string | undefined;
  /** Since when it is paused. */
  pausedAt?: number | null;
  /** On when absent. */
  continueAfterLimit?: boolean;
  /** Since when a week without anything happening counts. */
  quietFrom?: number;
  /** Whether it writes to other projects and they to it. On when absent. */
  projectMessages?: boolean;
}

export interface StoredMission extends Definition {
  id: string;
  state: "working" | "reached";
  reached: Mission["reached"];
  seenAt: number;
  /** When the coordinator was last told the news. */
  toldAt: number;
  createdAt: number;
  updatedAt: number;
  archivedAt: number | null;
}

export interface StoredPart extends Omit<MissionPart, "pullRequests" | "on"> {
  /** It runs, or ran last, on another computer. `session` is null then. */
  isAway?: boolean;
}

export const hasStarted = ({ session, isAway }: Pick<StoredPart, "session" | "isAway">) =>
  session !== null || !!isAway;

export interface Member {
  session: string;
  mission: string;
  /** The coordinator has none. */
  part: string | null;
  state: string;
}

export const newsKinds = [
  "done",
  "failed",
  "stopped",
  "waits",
  "told",
  "reopened",
  "merged",
  "closed",
  "checks-failed",
] as const;
export type NewsKind = (typeof newsKinds)[number];
/** How the news begins that a thread ended its turn with a question in plain words. */
export const askedInWords = "It ended its turn with a question";
/** Of these, only the latest about a session is news. */
const standKinds: readonly NewsKind[] = ["done", "failed", "stopped", "waits"];

export interface News {
  id: number;
  kind: NewsKind;
  session: string | null;
  text: string;
  at: number;
}

export interface ThreadRow {
  origin: string;
  /** What is kept of a suggestion until it starts, as JSON. */
  start: string | null;
  waitsSince: number | null;
  problem: string | null;
  resolvedAt: number | null;
  resolvedBy: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface PartSession {
  session: string;
  part: string;
  state: string;
  created: number;
  lastActivity: number;
  archivedAt: number | null;
  /** Whether it was archived together with its mission. */
  isPutAway: boolean;
  hasOpenPullRequest: boolean;
  /** Whether an open one does not merge by itself, as far as is known. */
  hasPullToMerge: boolean;
  hasDraft: boolean;
}

const readMission = (row: Row): StoredMission => ({
  ...(JSON.parse(String(row.definition)) as Definition),
  id: String(row.id),
  state: row.state === "reached" ? "reached" : "working",
  reached: row.reached === null ? null : (JSON.parse(String(row.reached)) as Mission["reached"]),
  seenAt: Number(row.seen_at),
  toldAt: Number(row.told_at),
  createdAt: Number(row.created),
  updatedAt: Number(row.updated),
  archivedAt: row.archived_at === null ? null : Number(row.archived_at),
});

const text = (value: SQLOutputValue | undefined) => (value == null ? null : String(value));
const time = (value: SQLOutputValue | undefined) => (value == null ? null : Number(value));

const readDecision = (row: Row): MissionDecision => ({
  id: String(row.id),
  what: String(row.what),
  instead: String(row.instead),
  undo: String(row.undo),
  differs: !!row.differs,
  part: text(row.part),
  at: Number(row.at),
});

const readAsk = (row: Row): MissionAsk => ({
  id: String(row.id),
  kind: String(row.kind),
  text: String(row.text),
  choices: JSON.parse(String(row.choices)) as string[],
  blocks: !!row.blocks,
  part: text(row.part),
  session: text(row.session),
  item: text(row.item),
  at: Number(row.at),
});

const inList = "IN (SELECT value FROM json_each(?))";

/**
 * What is stored of the missions. The parts of a mission are those of its plan, and what takes ids
 * also finds the parts that left it.
 */
export class MissionStore {
  #db: DatabaseSync;
  readonly old: OldParts;
  /** The parts that may have something untold, by mission, so that the others are not read. */
  readonly #maybeUntold = new Map<string, Set<string>>();

  constructor(db: DatabaseSync) {
    this.#db = db;
    this.old = new OldParts(db);
    db.exec(`CREATE TABLE IF NOT EXISTS mission_threads (
      mission TEXT NOT NULL REFERENCES missions (id) ON DELETE CASCADE,
      part TEXT NOT NULL,
      origin TEXT NOT NULL,
      start TEXT,
      waits_since INTEGER,
      problem TEXT,
      resolved_at INTEGER,
      resolved_by TEXT,
      dismissed_at INTEGER,
      away TEXT,
      untold TEXT,
      created INTEGER NOT NULL,
      updated INTEGER NOT NULL,
      PRIMARY KEY (mission, part)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS mission_away (
      mission TEXT NOT NULL REFERENCES missions (id) ON DELETE CASCADE,
      part TEXT NOT NULL,
      computer TEXT NOT NULL,
      name TEXT NOT NULL,
      start_id TEXT,
      told TEXT NOT NULL,
      asked_at INTEGER,
      created INTEGER NOT NULL,
      stops INTEGER NOT NULL DEFAULT 0,
      cut_at INTEGER,
      cut_told_at INTEGER,
      PRIMARY KEY (mission, part)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS mission_files_removed (
      mission TEXT NOT NULL REFERENCES missions (id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      text TEXT NOT NULL,
      updated INTEGER NOT NULL,
      removed INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS mission_files_removed_mission ON mission_files_removed (mission);`);
  }

  all(): StoredMission[] {
    return this.#db.prepare("SELECT * FROM missions ORDER BY created, id").all().map(readMission);
  }

  find(id: string): StoredMission | undefined {
    const row = this.#db.prepare("SELECT * FROM missions WHERE id=?").get(id);
    return row && readMission(row);
  }

  get(id: string): StoredMission {
    const mission = this.find(id);
    if (!mission) throw new MethodError(errorCode.notFound, "There is no such project.");
    return mission;
  }

  save(mission: StoredMission): void {
    const { id, state, reached, seenAt, toldAt, createdAt, updatedAt, archivedAt, ...definition } =
      mission;
    this.#db
      .prepare(
        `INSERT INTO missions (id,definition,state,reached,seen_at,told_at,created,updated,archived_at)
        VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET definition=excluded.definition,
        state=excluded.state,reached=excluded.reached,seen_at=excluded.seen_at,
        told_at=excluded.told_at,updated=excluded.updated,archived_at=excluded.archived_at`,
      )
      .run(
        id,
        JSON.stringify(definition),
        state,
        reached && JSON.stringify(reached),
        seenAt,
        toldAt,
        createdAt,
        updatedAt,
        archivedAt,
      );
  }

  naming(folder: string): StoredMission[] {
    return this.all().filter(({ folders }) => folders.includes(folder));
  }

  isEmpty(): boolean {
    return !this.#db.prepare("SELECT 1 FROM missions LIMIT 1").get();
  }

  hasAgentWritten(session: string): boolean {
    return !!this.#db
      .prepare(
        `SELECT 1 FROM timeline_items WHERE session_id=? AND json_extract(body, '$.kind') = 'agent'
        AND trim(json_extract(body, '$.text')) <> '' LIMIT 1`,
      )
      .get(session);
  }

  hasMessage(session: string): boolean {
    return !!this.#db
      .prepare(
        `SELECT 1 FROM timeline_items WHERE session_id=? AND json_extract(body, '$.kind') = 'user'
        LIMIT 1`,
      )
      .get(session);
  }

  /** Whether a person wrote a message, or an answer, that the agent of the session got. */
  hasPersonWritten(session: string): boolean {
    return !!this.#db
      .prepare(
        `SELECT 1 FROM timeline_items WHERE session_id=? AND json_extract(body, '$.kind') = 'user'
        AND json_extract(body, '$.news') IS NULL AND json_extract(body, '$.automatic') IS NULL
        AND json_extract(body, '$.from') IS NULL LIMIT 1`,
      )
      .get(session);
  }

  /**
   * The sessions of a part in the order in which they joined. Whoever holds them in memory puts a
   * quicker way here, as no index of the table has the part.
   */
  sessionsOf = (mission: string, part: string): string[] =>
    this.#db
      .prepare("SELECT session FROM mission_sessions WHERE mission=? AND part=? ORDER BY rowid")
      .all(mission, part)
      .map(({ session }) => String(session));

  #readPart = (row: Row, away: ReadonlySet<string>): StoredPart => ({
    id: String(row.id),
    title: String(row.title),
    detail: String(row.detail),
    state: String(row.state),
    note: String(row.note),
    session: this.sessionsOf(String(row.mission), String(row.id)).at(-1) ?? null,
    updatedAt: Number(row.updated),
    ...(away.has(String(row.id)) && { isAway: true }),
  });

  #awayParts(mission: string): ReadonlySet<string> {
    const rows = this.#db.prepare("SELECT part FROM mission_away WHERE mission=?").all(mission);
    return new Set(rows.map(({ part }) => String(part)));
  }

  parts(mission: string): StoredPart[] {
    const away = this.#awayParts(mission);
    return this.#db
      .prepare("SELECT * FROM mission_parts WHERE mission=? ORDER BY position")
      .all(mission)
      .map((row) => this.#readPart(row, away));
  }

  planIds(mission: string): string[] {
    return this.#db
      .prepare("SELECT id FROM mission_parts WHERE mission=? ORDER BY position")
      .all(mission)
      .map(({ id }) => String(id));
  }

  /** Those of the ids that there are, in the order in which they were made. */
  partsOf(mission: string, ids: Iterable<string>): StoredPart[] {
    const wanted = new Set(ids);
    if (!wanted.size) return [];
    const rows = this.#db
      .prepare(`SELECT * FROM mission_parts WHERE mission=? AND id ${inList}`)
      .all(mission, JSON.stringify([...wanted]));
    if (rows.length < wanted.size) rows.push(...this.old.rows(mission, [...wanted]));
    const away = this.#awayParts(mission);
    return rows
      .sort((a, b) => Number(a.position) - Number(b.position))
      .map((row) => this.#readPart(row, away));
  }

  part(mission: string, id: string): StoredPart | undefined {
    return this.partsOf(mission, [id])[0];
  }

  /** The titles of all threads by their id. Those outside of the plan are read one by one. */
  titles(mission: string): Pick<ReadonlyMap<string, string>, "get"> {
    const plan = new Map(this.parts(mission).map(({ id, title }) => [id, title]));
    return { get: (id) => plan.get(id) ?? this.part(mission, id)?.title };
  }

  /** The ids of the plan and of what left it. */
  everyId(mission: string): string[] {
    return [...this.old.ids(mission), ...this.planIds(mission)];
  }

  /** Changes a part where it stands, or puts a new one at the end of the plan. */
  savePart(mission: string, part: Omit<StoredPart, "session" | "isAway">): void {
    const { id, title, detail, state, note, updatedAt } = part;
    const { changes } = this.#db
      .prepare(
        `UPDATE mission_parts SET title=?,detail=?,state=?,note=?,updated=?
        WHERE mission=? AND id=?`,
      )
      .run(title, detail, state, note, updatedAt, mission, id);
    if (changes || this.old.save(mission, part)) return;
    this.#db
      .prepare(
        `INSERT INTO mission_parts (mission,id,position,title,detail,state,note,updated)
        VALUES (?1,?2,1+max(
          coalesce((SELECT max(position) FROM mission_parts WHERE mission=?1),0),
          coalesce((SELECT max(position) FROM mission_old_parts WHERE mission=?1),0)
        ),?3,?4,?5,?6,?7)`,
      )
      .run(mission, id, title, detail, state, note, updatedAt);
  }

  hasPart(mission: string, part: string): boolean {
    return (
      !!this.#db
        .prepare("SELECT 1 FROM mission_parts WHERE mission=? AND id=?")
        .get(mission, part) || this.old.has(mission, part)
    );
  }

  removePart(mission: string, part: string): void {
    this.#db.prepare("DELETE FROM mission_parts WHERE mission=? AND id=?").run(mission, part);
    this.old.remove(mission, part);
  }

  /** The parts before a position, the one made last first, also those that left the plan. */
  lastParts(mission: string, before: number, limit: number): { id: string; position: number }[] {
    return this.#db
      .prepare(
        `SELECT id, position FROM (
          SELECT id, position FROM mission_parts WHERE mission=?1
          UNION ALL SELECT id, position FROM mission_old_parts WHERE mission=?1
            AND id NOT IN (SELECT id FROM mission_parts WHERE mission=?1)
        ) WHERE position<?2 ORDER BY position DESC LIMIT ?3`,
      )
      .all(mission, before, limit)
      .map((row) => ({ id: String(row.id), position: Number(row.position) }));
  }

  threads(mission: string, ids: Iterable<string> = this.planIds(mission)): Map<string, ThreadRow> {
    const rows = this.#db
      .prepare(`SELECT * FROM mission_threads WHERE mission=? AND part ${inList}`)
      .all(mission, JSON.stringify([...ids]));
    return new Map(
      rows.map((row) => [
        String(row.part),
        {
          origin: String(row.origin),
          start: text(row.start),
          waitsSince: time(row.waits_since),
          problem: text(row.problem),
          resolvedAt: time(row.resolved_at),
          resolvedBy: text(row.resolved_by),
          createdAt: Number(row.created),
          updatedAt: Number(row.updated),
        },
      ]),
    );
  }

  thread(mission: string, part: string): ThreadRow | undefined {
    return this.threads(mission, [part]).get(part);
  }

  /** The suggestions that the person turned down, with when. */
  dismissed(mission: string, ids: Iterable<string> = this.planIds(mission)): Map<string, number> {
    const rows = this.#db
      .prepare(
        `SELECT part, dismissed_at FROM mission_threads
        WHERE mission=? AND part ${inList} AND dismissed_at IS NOT NULL`,
      )
      .all(mission, JSON.stringify([...ids]));
    const times = new Map(rows.map((row) => [String(row.part), Number(row.dismissed_at)]));
    const parts = this.partsOf(mission, times.keys());
    return new Map(
      parts
        .filter((part) => part.state !== "done" && !hasStarted(part))
        .map(({ id }) => [id, times.get(id)!]),
    );
  }

  /** Makes the row of a thread that has none, with the age that it showed without one. */
  keepThread(
    mission: string,
    part: Pick<StoredPart, "id" | "updatedAt">,
    now: number,
    origin: "coordinator" | "schedule" = "coordinator",
  ): void {
    if (this.thread(mission, part.id)) return;
    this.#db
      .prepare(
        `INSERT INTO mission_threads (mission,part,origin,created,updated)
        VALUES (?,?,?,
          coalesce((SELECT min(created) FROM sessions WHERE id ${inList}),?),?)`,
      )
      .run(
        mission,
        part.id,
        origin,
        JSON.stringify(this.sessionsOf(mission, part.id)),
        part.updatedAt,
        now,
      );
  }

  resolveThread(mission: string, part: string, by: string | null, at: number, now: number): void {
    this.#db
      .prepare(
        `UPDATE mission_threads SET resolved_at=?, resolved_by=?, dismissed_at=NULL,
        waits_since=NULL, updated=? WHERE mission=? AND part=?`,
      )
      .run(at, by, now, mission, part);
  }

  dismissThread(mission: string, part: string, now: number): void {
    this.#db
      .prepare(
        `UPDATE mission_threads SET dismissed_at=?1, waits_since=NULL, updated=?1
        WHERE mission=?2 AND part=?3`,
      )
      .run(now, mission, part);
  }

  restoreThread(mission: string, part: string, now: number): void {
    this.#db
      .prepare(
        `UPDATE mission_threads SET dismissed_at=NULL, updated=?
        WHERE mission=? AND part=? AND dismissed_at IS NOT NULL`,
      )
      .run(now, mission, part);
  }

  /** What the coordinator was not told yet, by the part. */
  untold(mission: string): Map<string, string> {
    let maybe = this.#maybeUntold.get(mission);
    if (!maybe) {
      const rows = this.#db
        .prepare("SELECT part FROM mission_threads WHERE mission=? AND untold IS NOT NULL")
        .all(mission);
      maybe = new Set(rows.map(({ part }) => String(part)));
      this.#maybeUntold.set(mission, maybe);
    }
    if (!maybe.size) return new Map();
    const rows = this.#db
      .prepare(
        `SELECT part, untold FROM mission_threads
        WHERE mission=? AND part ${inList} AND untold IS NOT NULL`,
      )
      .all(mission, JSON.stringify([...maybe]));
    const acts = new Map(rows.map((row) => [String(row.part), String(row.untold)]));
    if (!this.#db.isTransaction) this.#maybeUntold.set(mission, new Set(acts.keys()));
    return new Map(this.partsOf(mission, acts.keys()).map(({ id }) => [id, acts.get(id)!]));
  }

  setUntold(mission: string, part: string, act: string | null): void {
    if (act !== null) this.#maybeUntold.get(mission)?.add(part);
    this.#db
      .prepare("UPDATE mission_threads SET untold=? WHERE mission=? AND part=?")
      .run(act, mission, part);
  }

  /** Forgets an act that was told, unless another one took its place. */
  clearTold(mission: string, part: string, act: string): void {
    this.#db
      .prepare("UPDATE mission_threads SET untold=NULL WHERE mission=? AND part=? AND untold=?")
      .run(mission, part, act);
  }

  reopenThread(mission: string, part: string, now: number): void {
    this.#db
      .prepare(
        `UPDATE mission_threads SET resolved_at=NULL, resolved_by=NULL, updated=?
        WHERE mission=? AND part=? AND (resolved_at IS NOT NULL OR resolved_by IS NOT NULL)`,
      )
      .run(now, mission, part);
  }

  /** The sessions that a start of the line made and gave no message before the server ended. */
  halfMade(): { mission: string; session: string }[] {
    return this.#db
      .prepare(
        `SELECT m.mission, m.session FROM mission_threads t
        JOIN mission_sessions m ON m.mission=t.mission AND m.part=t.part
        JOIN sessions s ON s.id=m.session
        WHERE t.waits_since IS NOT NULL AND s.seq=0`,
      )
      .all()
      .map((row) => ({ mission: String(row.mission), session: String(row.session) }));
  }

  /** Clears what the parts and their sessions contradict, as after an older server ran. */
  tidyThreads(now: number): void {
    this.old.mendPositions();
    this.#db
      .prepare(
        `UPDATE mission_threads AS t SET resolved_at=NULL, resolved_by=NULL, updated=?
        WHERE (resolved_at IS NOT NULL OR resolved_by IS NOT NULL) AND EXISTS (
          SELECT 1 FROM mission_parts p WHERE p.mission=t.mission AND p.id=t.part AND p.state<>'done')`,
      )
      .run(now);
    this.#db
      .prepare(
        `UPDATE mission_threads AS t SET waits_since=NULL, updated=?
        WHERE waits_since IS NOT NULL AND (EXISTS (
          SELECT 1 FROM missions m WHERE m.id=t.mission AND m.archived_at IS NOT NULL) OR EXISTS (
          SELECT 1 FROM mission_parts p WHERE p.mission=t.mission AND p.id=t.part AND p.state='done'))`,
      )
      .run(now);
    this.#db
      .prepare(
        `UPDATE mission_threads AS t SET start=NULL, waits_since=NULL, problem=NULL, updated=?
        WHERE (start IS NOT NULL OR waits_since IS NOT NULL OR problem IS NOT NULL) AND EXISTS (
          SELECT 1 FROM mission_parts p WHERE p.mission=t.mission AND p.id=t.part) AND EXISTS (
          SELECT 1 FROM mission_sessions s WHERE s.mission=t.mission AND s.part=t.part)
        AND NOT (waits_since IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM mission_sessions m JOIN sessions s ON s.id=m.session
          WHERE m.mission=t.mission AND m.part=t.part AND s.seq>0))`,
      )
      .run(now);
    this.#db
      .prepare(
        `UPDATE mission_threads AS t SET dismissed_at=NULL, updated=?
        WHERE dismissed_at IS NOT NULL AND EXISTS (
          SELECT 1 FROM mission_parts p WHERE p.mission=t.mission AND p.id=t.part
          AND (p.state='done' OR EXISTS (
            SELECT 1 FROM mission_sessions s WHERE s.mission=t.mission AND s.part=t.part)))`,
      )
      .run(now);
  }

  /** The sessions of parts in the order in which they joined. */
  partSessions(mission: string, parts: Iterable<string> = this.planIds(mission)): PartSession[] {
    const sessions = [...parts].flatMap((part) => this.sessionsOf(mission, part));
    if (!sessions.length) return [];
    return this.#db
      .prepare(
        `SELECT m.session, m.part, m.put_away, s.state, s.created, s.last_activity, s.archived_at,
          EXISTS (SELECT 1 FROM session_pull_requests p
            WHERE p.session_id=m.session AND p.state='open') AS open_pull,
          EXISTS (SELECT 1 FROM session_pull_requests p
            WHERE p.session_id=m.session AND p.state='open'
              AND json_extract(p.details, '$.landing') IS NOT 1) AS pull_to_merge,
          EXISTS (SELECT 1 FROM session_pull_requests p
            WHERE p.session_id=m.session AND p.state='draft') AS draft
        FROM json_each(?) j CROSS JOIN mission_sessions m ON m.session=j.value
        JOIN sessions s ON s.id=m.session WHERE m.mission=? ORDER BY m.rowid`,
      )
      .all(JSON.stringify(sessions), mission)
      .map((row) => ({
        session: String(row.session),
        part: String(row.part),
        state: String(row.state),
        created: Number(row.created),
        lastActivity: Number(row.last_activity),
        archivedAt: time(row.archived_at),
        isPutAway: !!row.put_away,
        hasOpenPullRequest: !!row.open_pull,
        hasPullToMerge: !!row.pull_to_merge,
        hasDraft: !!row.draft,
      }));
  }

  /**
   * The sessions of the mission and the subagents below them at any depth, each with the part of
   * the nearest member. The coordinator has none.
   */
  sessionsWithSubagents(mission: string): Pick<Member, "session" | "part">[] {
    return this.#db
      .prepare(
        `SELECT session, part FROM (WITH RECURSIVE own (session, part) AS (
          SELECT session, part FROM mission_sessions WHERE mission=?1
          UNION SELECT s.id, own.part FROM own JOIN sessions s ON s.parent_id=own.session
            WHERE NOT EXISTS (SELECT 1 FROM mission_sessions m WHERE m.session=s.id AND m.mission=?1))
          SELECT session, part FROM own)`,
      )
      .all(mission)
      .map((row) => ({ session: String(row.session), part: text(row.part) }));
  }

  members(): Member[] {
    return this.#db
      .prepare("SELECT * FROM mission_sessions ORDER BY rowid")
      .all()
      .map((row) => ({
        session: String(row.session),
        mission: String(row.mission),
        part: text(row.part),
        state: String(row.state),
      }));
  }

  addMember({ session, mission, part, state }: Member): void {
    this.#db
      .prepare("INSERT INTO mission_sessions (session,mission,part,state) VALUES (?,?,?,?)")
      .run(session, mission, part, state);
  }

  setMemberState(session: string, state: string): void {
    this.#db.prepare("UPDATE mission_sessions SET state=? WHERE session=?").run(state, session);
  }

  setPutAway(session: string, putAway: boolean): void {
    this.#db
      .prepare("UPDATE mission_sessions SET put_away=? WHERE session=?")
      .run(Number(putAway), session);
  }

  putAway(mission: string): string[] {
    return this.#db
      .prepare("SELECT session FROM mission_sessions WHERE mission=? AND put_away=1 ORDER BY rowid")
      .all(mission)
      .map((row) => String(row.session));
  }

  decisions(mission: string): MissionDecision[] {
    return this.#db
      .prepare("SELECT * FROM mission_decisions WHERE mission=? ORDER BY at DESC, rowid DESC")
      .all(mission)
      .map(readDecision);
  }

  addDecision(mission: string, decision: MissionDecision): void {
    const { id, what, instead, undo, differs, part, at } = decision;
    this.#db
      .prepare(
        "INSERT INTO mission_decisions (mission,id,what,instead,undo,differs,part,at) VALUES (?,?,?,?,?,?,?,?)",
      )
      .run(mission, id, what, instead, undo, Number(differs), part, at);
    this.#db
      .prepare(
        `DELETE FROM mission_decisions WHERE mission=?1 AND id IN (SELECT id FROM mission_decisions
        WHERE mission=?1 ORDER BY at DESC, rowid DESC LIMIT -1 OFFSET ?2)`,
      )
      .run(mission, missionLimits.decisions);
  }

  keepDecision(mission: string, decision: string): boolean {
    return !!this.#db
      .prepare("UPDATE mission_decisions SET differs=0 WHERE mission=? AND id=?")
      .run(mission, decision).changes;
  }

  asks(mission: string): MissionAsk[] {
    return this.#db
      .prepare("SELECT * FROM mission_asks WHERE mission=? ORDER BY at, rowid")
      .all(mission)
      .map(readAsk);
  }

  /**
   * The asks that wait for the person, the oldest first, and of too many only the newest. One about
   * a thread, by its part or else by its session, rests while that is resolved: something to look at
   * always, and a question when the person resolved it. The marks of a thread outlive its part.
   */
  openAsks(mission: string): MissionAsk[] {
    return this.#db
      .prepare(
        `SELECT * FROM (SELECT a.*, a.rowid AS place FROM mission_asks a
          LEFT JOIN mission_sessions s ON s.mission=a.mission AND s.session=a.session
          LEFT JOIN mission_parts p ON p.mission=a.mission AND p.id=coalesce(a.part, s.part)
          LEFT JOIN mission_old_parts o ON o.mission=a.mission AND o.id=coalesce(a.part, s.part)
          LEFT JOIN mission_threads t ON t.mission=a.mission AND t.part=coalesce(a.part, s.part)
          WHERE a.mission=? AND (coalesce(p.state, o.state, 'done')='done'
            AND a.at<=coalesce(t.resolved_at, p.updated, o.updated)
            AND (a.kind='look' OR (t.resolved_at IS NOT NULL AND t.resolved_by='person'))
          ) IS NOT TRUE ORDER BY a.at DESC, a.rowid DESC LIMIT ?) ORDER BY at, place`,
      )
      .all(mission, missionLimits.asks)
      .map(readAsk);
  }

  addAsk(mission: string, ask: MissionAsk): void {
    const { id, kind, text, choices, blocks, part, session, item, at } = ask;
    this.#db
      .prepare(
        "INSERT INTO mission_asks (mission,id,kind,text,choices,blocks,part,session,item,at) VALUES (?,?,?,?,?,?,?,?,?,?)",
      )
      .run(
        mission,
        id,
        kind,
        text,
        JSON.stringify(choices),
        Number(blocks),
        part,
        session,
        item,
        at,
      );
  }

  removeAsk(mission: string, ask: string): MissionAsk {
    const row = this.#db
      .prepare("DELETE FROM mission_asks WHERE mission=? AND id=? RETURNING *")
      .get(mission, ask);
    if (!row) throw new MethodError(errorCode.notFound, "This is no longer open.");
    return readAsk(row);
  }

  files(mission: string): { name: string; updatedAt: number }[] {
    return this.#db
      .prepare("SELECT name, updated FROM mission_files WHERE mission=? ORDER BY name")
      .all(mission)
      .map((row) => ({ name: String(row.name), updatedAt: Number(row.updated) }));
  }

  file(mission: string, name: string) {
    const row = this.#db
      .prepare("SELECT * FROM mission_files WHERE mission=? AND name=?")
      .get(mission, name);
    return row && { name, text: String(row.text), updatedAt: Number(row.updated) };
  }

  /** Null removes the file and keeps its text apart. Runs in the transaction of the caller. */
  writeFile(mission: string, name: string, content: string | null, now: number): void {
    if (content === null) {
      this.#db
        .prepare(
          `INSERT INTO mission_files_removed (mission,name,text,updated,removed)
          SELECT mission,name,text,updated,? FROM mission_files WHERE mission=? AND name=?`,
        )
        .run(now, mission, name);
      this.#db.prepare("DELETE FROM mission_files WHERE mission=? AND name=?").run(mission, name);
    } else
      this.#db
        .prepare(
          `INSERT INTO mission_files (mission,name,text,updated) VALUES (?,?,?,?)
          ON CONFLICT(mission,name) DO UPDATE SET text=excluded.text,updated=excluded.updated`,
        )
        .run(mission, name, content, now);
  }

  news(mission: string): News[] {
    return this.#db
      .prepare("SELECT * FROM mission_news WHERE mission=? ORDER BY id")
      .all(mission)
      .map((row) => ({
        id: Number(row.id),
        kind: String(row.kind) as NewsKind,
        session: text(row.session),
        text: String(row.text),
        at: Number(row.at),
      }));
  }

  addNews(mission: string, news: Omit<News, "id">): void {
    if (news.session !== null && standKinds.includes(news.kind))
      this.forgetStand(mission, news.session);
    this.#db
      .prepare("INSERT INTO mission_news (mission,kind,session,text,at) VALUES (?,?,?,?,?)")
      .run(mission, news.kind, news.session, news.text, news.at);
  }

  /** Drops what was to be told about how a session stands, as it no longer does. */
  forgetStand(mission: string, session: string): void {
    this.#db
      .prepare(
        `DELETE FROM mission_news WHERE mission=? AND session=? AND kind IN (${standKinds.map(() => "?").join(",")})`,
      )
      .run(mission, session, ...standKinds);
  }

  /** Takes back that sessions of a mission go on by themselves after a usage limit. */
  cancelContinues(mission: string): void {
    this.#db
      .prepare(
        `UPDATE sessions SET continue_at=NULL WHERE continue_at IS NOT NULL
        AND id IN (SELECT session FROM mission_sessions WHERE mission=?)`,
      )
      .run(mission);
  }

  cancelReopening(mission: string): void {
    this.#db.prepare("DELETE FROM mission_news WHERE mission=? AND kind='reopened'").run(mission);
  }

  /** Forgets that a thread ended, as it works again. What a turn carries now is kept until it ends. */
  forgetEnd(mission: string, session: string, carried: readonly number[]): void {
    this.#db
      .prepare(
        `DELETE FROM mission_news WHERE mission=? AND session=? AND kind IN ('done','stopped')
        AND id NOT IN (SELECT value FROM json_each(?))`,
      )
      .run(mission, session, JSON.stringify(carried));
  }

  /** The same for the news that it ended with a question in plain words. */
  forgetAsked(mission: string, session: string, carried: readonly number[]): void {
    this.#db
      .prepare(
        `DELETE FROM mission_news WHERE mission=? AND session=? AND kind='waits'
        AND substr(text,1,?)=? AND id NOT IN (SELECT value FROM json_each(?))`,
      )
      .run(mission, session, askedInWords.length, askedInWords, JSON.stringify(carried));
  }
}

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

/** Fits where the protocol takes the id of a request too, as a notice about an ask has one. */
export function newId() {
  return randomBytes(16).toString("base64url").replaceAll("_", "-");
}

type Row = Record<string, SQLOutputValue>;

export interface Definition {
  title: string;
  icon: string;
  goal: string;
  endless: boolean;
  folders: string[];
  coordinator: MissionAgent;
  worker: MissionAgent;
  maxSessions: number;
  rules: string;
  /** The permission mode of the coordinator, for the case that it needs a new session. */
  mode?: PermissionMode;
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

export type StoredPart = Omit<MissionPart, "pullRequests">;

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
/** Of these, only the latest about a session is news. */
const standKinds: readonly NewsKind[] = ["done", "failed", "stopped", "waits"];

export interface News {
  id: number;
  kind: NewsKind;
  session: string | null;
  text: string;
  at: number;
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

export class MissionStore {
  #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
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

  parts(mission: string): StoredPart[] {
    return this.#db
      .prepare(
        `SELECT p.*, (SELECT session FROM mission_sessions s
          WHERE s.mission=p.mission AND s.part=p.id ORDER BY s.rowid DESC LIMIT 1) AS session
        FROM mission_parts p WHERE mission=? ORDER BY position`,
      )
      .all(mission)
      .map((row) => ({
        id: String(row.id),
        title: String(row.title),
        detail: String(row.detail),
        state: String(row.state),
        note: String(row.note),
        session: text(row.session),
        updatedAt: Number(row.updated),
      }));
  }

  savePart(mission: string, part: Omit<StoredPart, "session">): void {
    this.#db
      .prepare(
        `INSERT INTO mission_parts (mission,id,position,title,detail,state,note,updated)
        VALUES (?1,?2,(SELECT coalesce(max(position),0)+1 FROM mission_parts WHERE mission=?1),?3,?4,?5,?6,?7)
        ON CONFLICT(mission,id) DO UPDATE SET title=excluded.title,detail=excluded.detail,
        state=excluded.state,note=excluded.note,updated=excluded.updated`,
      )
      .run(mission, part.id, part.title, part.detail, part.state, part.note, part.updatedAt);
  }

  hasPart(mission: string, part: string): boolean {
    return !!this.#db
      .prepare("SELECT 1 FROM mission_parts WHERE mission=? AND id=?")
      .get(mission, part);
  }

  removePart(mission: string, part: string): void {
    this.#db.prepare("DELETE FROM mission_parts WHERE mission=? AND id=?").run(mission, part);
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

  writeFile(mission: string, name: string, content: string | null, now: number): void {
    if (content === null)
      this.#db.prepare("DELETE FROM mission_files WHERE mission=? AND name=?").run(mission, name);
    else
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

  cancelReopening(mission: string): void {
    this.#db.prepare("DELETE FROM mission_news WHERE mission=? AND kind='reopened'").run(mission);
  }

  deliverNews(session: string, last: number, at: number): void {
    this.#db
      .prepare("INSERT OR REPLACE INTO settings (name,value) VALUES (?,?)")
      .run("mission-news:" + session, JSON.stringify({ last, at }));
  }

  finishNews(session: string, mission: string, done: boolean): void {
    const row = this.#db
      .prepare("DELETE FROM settings WHERE name=? RETURNING value")
      .get("mission-news:" + session);
    if (!done || !row) return;
    const { last, at } = JSON.parse(String(row.value)) as { last: number; at: number };
    this.#db.prepare("DELETE FROM mission_news WHERE mission=? AND id<=?").run(mission, last);
    this.#db.prepare("UPDATE missions SET told_at=? WHERE id=?").run(at, mission);
  }
}

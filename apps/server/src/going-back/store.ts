import type { DatabaseSync } from "node:sqlite";
import {
  type GitTurnChanges,
  timelineItemSchema,
  type SessionState,
  type TimelineItem,
} from "@whaleshark/protocol";
import type { ConversationPoint } from "../adapter.ts";
import type { Builds } from "../builds/builds.ts";
import type { Proofs } from "../proofs/proofs.ts";
import { prepareRetainUsageReference, type SessionRecord } from "../session-store.ts";
import { sentAttachments, deleteUnshared } from "../attachments/store.ts";
import type { Folder } from "./file-points.ts";

/** What the agent knew and did in one turn, and the files before and after it. */
export interface TurnPoint {
  /** The `seq` of the message that started it, or of what stands for it. */
  turn: number;
  at: number;
  /** The agent's conversation the turn ran in. */
  reference?: string;
  point?: ConversationPoint;
  /** The agent never got the message, so its conversation stayed as it was. */
  untaken: boolean;
  /** Another session worked in the folder meanwhile. */
  shared: boolean;
  folder?: Folder;
  before?: string;
  after?: string;
}

/** The conversation that the agent's next turn goes on from. */
export interface Head {
  copyOf?: { reference: string; upTo?: ConversationPoint };
  /** For a new conversation, the `seq` of the change of agent whose handover it gets. */
  handover?: number;
}

/** What `undo` needs, kept from before the first of the go-backs that are not sent yet. */
export interface WentBack {
  /** The `seq` of the first item that left. */
  from: number;
  /** The session's `seq` when it went back. Every later item came after. */
  at: number;
  /** A new message was sent. It counts as undone only once the agent took it. */
  sent: boolean;
  /** Only edits removed these messages, so no go-back draft needs their attachments. */
  editsOnly?: true;
  /** The files in the folder may be newer than what the agent knows. */
  filesNewer: boolean;
  /** `turn` is the turn whose first files the last go-back brought back. */
  files?: {
    folder: Folder;
    was: string;
    now: string;
    turn: number;
    capturedAt?: number;
    preserve?: string[];
  };
  session: Pick<SessionRecord, "reference" | "copyOf" | "pendingHandover" | "title" | "context"> & {
    state: SessionState;
    plan?: SessionRecord["plan"];
  };
}

const json = <T>(value: unknown): T | undefined =>
  typeof value === "string" ? (JSON.parse(value) as T) : undefined;

const text = (value: unknown) => (typeof value === "string" ? value : undefined);

function turnPoint(row: Record<string, unknown>): TurnPoint {
  return {
    turn: Number(row.turn),
    at: Number(row.at),
    reference: text(row.agent_reference),
    point: json(row.point),
    untaken: row.untaken === 1,
    shared: row.shared === 1,
    folder: json(row.folder),
    before: text(row.files_before),
    after: text(row.files_after),
  };
}

const keepMessageKeys = `INSERT OR IGNORE INTO settings (name, value)
  SELECT 'discarded-message:' || json_array(session_id, id), session_id`;

const itemColumns = "session_id, seq, id, rev, open, body, child_id";

type Review = Pick<GitTurnChanges, "files" | "more" | "incomplete"> & { base: string };

/** Everything here runs inside the caller's transaction. */
export class PointStore {
  readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS turn_reviews (
      session_id TEXT NOT NULL, turn INTEGER NOT NULL, review TEXT NOT NULL,
      PRIMARY KEY (session_id, turn),
      FOREIGN KEY (session_id, turn) REFERENCES turn_points(session_id, turn) ON DELETE CASCADE
    ) STRICT, WITHOUT ROWID`);
  }

  reviewTurns(session: string) {
    return this.db
      .prepare(
        "SELECT turn,at FROM turn_points WHERE session_id=? AND left_at IS NULL ORDER BY turn",
      )
      .all(session)
      .map((row, i) => ({ turn: Number(row.turn), at: Number(row.at), number: i + 1 }))
      .reverse();
  }

  activeTurn(session: string, turn: number) {
    const row = this.db
      .prepare("SELECT * FROM turn_points WHERE session_id=? AND turn=? AND left_at IS NULL")
      .get(session, turn);
    return row && turnPoint(row);
  }

  saveReview(session: string, turn: number, review: Review) {
    this.db
      .prepare("INSERT OR REPLACE INTO turn_reviews VALUES (?, ?, ?)")
      .run(session, turn, JSON.stringify(review));
  }

  review(session: string, turn: number): Review | undefined {
    const row = this.db
      .prepare(
        "SELECT review FROM turn_reviews JOIN turn_points USING(session_id,turn) WHERE session_id=? AND turn=? AND left_at IS NULL",
      )
      .get(session, turn);
    return row ? (JSON.parse(String(row.review)) as Review) : undefined;
  }

  reviewBases(session: string) {
    return new Map(
      this.db
        .prepare(
          "SELECT turn, json_extract(review,'$.base') AS base FROM turn_reviews WHERE session_id=?",
        )
        .all(session)
        .map((row) => [Number(row.turn), String(row.base)]),
    );
  }

  /** The turns after a `seq` that are still in the conversation, oldest first. */
  turns(session: string, after: number): TurnPoint[] {
    return this.db
      .prepare(
        "SELECT * FROM turn_points WHERE session_id = ? AND left_at IS NULL AND turn > ? ORDER BY turn",
      )
      .all(session, after)
      .map(turnPoint);
  }

  /** The turns that left and can still come back, oldest first. */
  leftTurns(session: string): TurnPoint[] {
    return this.db
      .prepare("SELECT * FROM turn_points WHERE session_id = ? AND left_at > 0 ORDER BY turn")
      .all(session)
      .map(turnPoint);
  }

  hasUserMessageAfter(session: string, seq: number): boolean {
    return (
      this.db
        .prepare(`SELECT 1 FROM timeline_items WHERE session_id = ? AND seq > ?
        AND json_extract(body, '$.kind') = 'user' LIMIT 1`)
        .get(session, seq) !== undefined
    );
  }

  /** Whether no message and no compaction lies between a `seq` and a turn. */
  startsWith(session: string, turn: number, after: number): boolean {
    return (
      this.db
        .prepare(`SELECT 1 FROM timeline_items WHERE session_id = ? AND seq < ?
          AND seq > ? AND json_extract(body, '$.kind') IN ('user', 'compaction')`)
        .get(session, turn, after) === undefined
    );
  }

  /** The `seq` of the last change of agent, or 0. */
  switchedAt(session: string): number {
    const row = this.db
      .prepare(`SELECT max(seq) AS seq FROM timeline_items
        WHERE session_id = ?1 AND json_extract(body, '$.kind') = 'agent-switch'
          AND (SELECT earlier_agents FROM sessions WHERE id = ?1) IS NOT NULL`)
      .get(session);
    return Number(row?.seq ?? 0);
  }

  /** A turn that adds no message, such as compacting, begins where the next one will. */
  begin(session: string, turn: number, at: number): void {
    this.db
      .prepare(
        `INSERT INTO turn_points (session_id, turn, at) VALUES (?, ?, ?)
          ON CONFLICT (session_id, turn) DO NOTHING`,
      )
      .run(session, turn, at);
  }

  end(
    session: string,
    turn: number,
    { reference, point, untaken }: Pick<TurnPoint, "reference" | "point" | "untaken">,
  ): void {
    this.db
      .prepare(`UPDATE turn_points SET agent_reference = ?, point = ?, untaken = ?
        WHERE session_id = ? AND turn = ?`)
      .run(reference ?? null, point ? JSON.stringify(point) : null, untaken ? 1 : 0, session, turn);
  }

  setFiles(session: string, turn: number, side: "before" | "after", tree: string, folder: Folder) {
    this.db
      .prepare(
        `UPDATE turn_points SET files_${side} = ?, folder = ? WHERE session_id = ? AND turn = ?`,
      )
      .run(tree, JSON.stringify(folder), session, turn);
  }

  share(session: string, turn: number): void {
    this.db
      .prepare("UPDATE turn_points SET shared = 1 WHERE session_id = ? AND turn = ?")
      .run(session, turn);
  }

  /** The agent no longer has the conversation. */
  forgetReference(session: string, reference: string): void {
    this.db
      .prepare(`UPDATE turn_points SET agent_reference = NULL, point = NULL
        WHERE session_id = ? AND agent_reference = ?`)
      .run(session, reference);
  }

  /** The oldest of the newest `kept` turns, or 0 when there are not more. */
  oldestKept(session: string, kept: number): number {
    return Number(
      this.db
        .prepare(`SELECT turn FROM turn_points WHERE session_id = ? AND left_at IS NOT 0
          ORDER BY turn DESC LIMIT 1 OFFSET ?`)
        .get(session, kept - 1)?.turn ?? 0,
    );
  }

  /** Lets go of the files of old turns. Returns the turns of each session that still hold some. */
  prune(session: string, before: number, kept: number): TurnPoint[] {
    this.db
      .prepare(`UPDATE turn_points SET files_before = NULL, files_after = NULL
        WHERE session_id = ?1 AND (files_before IS NOT NULL OR files_after IS NOT NULL)
          AND (at < ?2 OR turn < ?3)`)
      .run(session, before, this.oldestKept(session, kept));
    this.db
      .prepare(`DELETE FROM turn_reviews WHERE session_id=?1 AND turn IN
      (SELECT turn FROM turn_points WHERE session_id=?1 AND files_before IS NULL)`)
      .run(session);
    return this.db
      .prepare(`SELECT * FROM turn_points WHERE session_id = ?
        AND (files_before IS NOT NULL OR files_after IS NOT NULL) ORDER BY turn`)
      .all(session)
      .map(turnPoint);
  }

  turnTime(session: string, turn: number): number {
    return Number(
      this.db
        .prepare("SELECT at FROM turn_points WHERE session_id = ? AND turn = ?")
        .get(session, turn)?.at,
    );
  }

  /** A discarded turn with left_at = 0 keeps only its folder until Git confirms the release. */
  released(session: string, folder: Folder): void {
    this.db
      .prepare("DELETE FROM turn_points WHERE session_id = ? AND folder = ? AND left_at = 0")
      .run(session, JSON.stringify(folder));
    this.db
      .prepare(`UPDATE turn_points SET folder = NULL WHERE session_id = ? AND folder = ?
      AND files_before IS NULL AND files_after IS NULL`)
      .run(session, JSON.stringify(folder));
  }

  /** The sessions that hold files older than a time. */
  holdingBefore(time: number): string[] {
    return this.db
      .prepare(`SELECT DISTINCT session_id AS id FROM turn_points
        WHERE folder IS NOT NULL AND (at < ? OR (files_before IS NULL AND files_after IS NULL))`)
      .all(time)
      .map((row) => String(row.id));
  }

  /** The folders whose repositories hold files for a session. */
  folders(session: string): Folder[] {
    return this.db
      .prepare(
        "SELECT DISTINCT folder FROM turn_points WHERE session_id = ? AND folder IS NOT NULL",
      )
      .all(session)
      .map((row) => JSON.parse(String(row.folder)) as Folder);
  }

  /** The person's messages that started the newest turns after a `seq`, oldest first. */
  messages(session: string, limit: number, after: number): { turn: number; item: string }[] {
    return this.db
      .prepare(`SELECT p.turn, i.id FROM turn_points p
        JOIN timeline_items i ON i.session_id = p.session_id AND i.seq = p.turn
        WHERE p.session_id = ?1 AND p.left_at IS NULL AND p.turn > ?3
          AND json_extract(i.body, '$.kind') = 'user'
          AND json_extract(i.body, '$.automatic') IS NULL AND json_extract(i.body, '$.from') IS NULL
        ORDER BY p.turn DESC LIMIT ?2`)
      .all(session, limit, after)
      .map((row) => ({ turn: Number(row.turn), item: String(row.id) }))
      .reverse();
  }

  /** The items from one `seq` on, before another, with those that left. */
  *items(session: string, from: number, to = Number.MAX_SAFE_INTEGER): Generator<TimelineItem> {
    const rows = this.db
      .prepare(
        `SELECT seq, body FROM timeline_items WHERE session_id = ?1 AND seq >= ?2 AND seq < ?3
          UNION ALL SELECT seq, body FROM left_items
          WHERE session_id = ?1 AND seq >= ?2 AND seq < ?3 ORDER BY seq`,
      )
      .iterate(session, from, to);
    for (const row of rows) {
      const item = timelineItemSchema.safeParse(JSON.parse(String(row.body)));
      if (item.success) yield item.data;
    }
  }

  /** Takes every item from one `seq` on out of the conversation. */
  leave(session: string, from: number): void {
    this.db
      .prepare(`INSERT OR REPLACE INTO left_items (${itemColumns})
        SELECT ${itemColumns} FROM timeline_items WHERE session_id = ? AND seq >= ?`)
      .run(session, from);
    this.db
      .prepare("DELETE FROM timeline_items WHERE session_id = ? AND seq >= ?")
      .run(session, from);
    this.db
      .prepare(
        "UPDATE turn_points SET left_at = turn WHERE session_id = ? AND turn >= ? AND left_at IS NULL",
      )
      .run(session, from);
  }

  /** Brings back what left, in place of what came after `at`. */
  comeBack(
    session: string,
    at: number,
    files: { builds: Pick<Builds, "keptIds">; proofs: Pick<Proofs, "missing"> },
  ): string[] {
    const cards = this.db
      .prepare(`SELECT seq, body, json_extract(body, '$.kind') AS kind
        FROM left_items WHERE session_id = ? AND kind IN ('proof', 'build') AND json_extract(body, '$.state') = 'ready'`)
      .all(session);
    const builds = cards.some((row) => row.kind === "build") ? files.builds.keptIds() : undefined;
    for (const row of cards) {
      const item = timelineItemSchema.safeParse(JSON.parse(String(row.body))).data;
      if (item?.kind === "build") {
        if (builds?.has(item.build) !== false) continue;
      } else if (item?.kind !== "proof" || !files.proofs.missing(session, item.id, item.shows))
        continue;
      this.db
        .prepare(`UPDATE left_items SET body = json_set(body, '$.state', 'gone')
        WHERE session_id = ? AND seq = ?`)
        .run(session, Number(row.seq));
    }
    const removed = this.drop(session, at);
    this.db
      .prepare(`INSERT INTO timeline_items (${itemColumns})
        SELECT session_id, seq, id, rev, open, body,
          (SELECT s.id FROM sessions s WHERE s.id = left_items.child_id)
        FROM left_items WHERE session_id = ?`)
      .run(session);
    this.db
      .prepare("UPDATE turn_points SET left_at = NULL WHERE session_id = ? AND left_at > 0")
      .run(session);
    this.db.prepare("DELETE FROM left_items WHERE session_id = ?").run(session);
    return removed;
  }

  /** What left is gone for good. */
  forgetLeft(session: string): string[] {
    const sent = this.wentBack(session)?.editsOnly
      ? sentAttachments(this.db, session, "left_items")
      : [];
    this.db
      .prepare(`${keepMessageKeys} FROM left_items
        WHERE session_id = ? AND json_extract(body, '$.kind') = 'user'`)
      .run(session);
    this.db.prepare("DELETE FROM left_items WHERE session_id = ?").run(session);
    this.db
      .prepare("DELETE FROM turn_points WHERE session_id = ? AND left_at > 0 AND folder IS NULL")
      .run(session);
    this.db
      .prepare(`UPDATE turn_points SET left_at = 0, files_before = NULL, files_after = NULL,
        agent_reference = NULL, point = NULL WHERE session_id = ? AND left_at > 0`)
      .run(session);
    this.db
      .prepare("UPDATE sessions SET went_back = NULL, copy_of = NULL WHERE id = ?")
      .run(session);
    return deleteUnshared(this.db, sent);
  }

  /** Takes the items and turns after a `seq` away for good, but not the attachments in `keep`. */
  drop(session: string, at: number, keep: readonly string[] = []): string[] {
    const sent = sentAttachments(this.db, session, "timeline_items", at).filter(
      (id) => !keep.includes(id),
    );
    this.db
      .prepare(`${keepMessageKeys} FROM timeline_items
        WHERE session_id = ? AND seq > ? AND json_extract(body, '$.kind') = 'user'`)
      .run(session, at);
    this.db.prepare("DELETE FROM timeline_items WHERE session_id = ? AND seq > ?").run(session, at);
    this.db.prepare("DELETE FROM turn_points WHERE session_id = ? AND turn > ?").run(session, at);
    return deleteUnshared(this.db, sent);
  }

  /** Whether the agent did something from one `seq` on that may have changed files. */
  changedFiles(session: string, from: number): boolean {
    return (
      this.db
        .prepare(`SELECT 1 FROM timeline_items WHERE session_id = ? AND seq >= ?
          AND json_extract(body, '$.kind') IN ('tool', 'subagent')
          AND ifnull(json_extract(body, '$.tool.kind'), '') NOT IN ('read', 'search', 'fetch')
          LIMIT 1`)
        .get(session, from) !== undefined
    );
  }

  discardQueued(session: string, id: string): void {
    this.db
      .prepare(`${keepMessageKeys} FROM queue_entries WHERE session_id = ? AND id = ?`)
      .run(session, id);
  }

  restoreQueued(session: string, id: string): void {
    this.db
      .prepare("DELETE FROM settings WHERE name = 'discarded-message:' || json_array(?, ?)")
      .run(session, id);
  }

  hasLeft(session: string, item: string): boolean {
    return (
      this.db
        .prepare(`SELECT 1 FROM left_items WHERE session_id = ?1 AND id = ?2
          UNION ALL SELECT 1 FROM settings WHERE name = 'discarded-message:' || json_array(?1, ?2)
          LIMIT 1`)
        .get(session, item) !== undefined
    );
  }

  wentBack(session: string): WentBack | undefined {
    return json(
      this.db.prepare("SELECT went_back FROM sessions WHERE id = ?").get(session)?.went_back,
    );
  }

  setWentBack(session: string, wentBack: WentBack | undefined): void {
    this.db
      .prepare("UPDATE sessions SET went_back = ? WHERE id = ?")
      .run(wentBack ? JSON.stringify(wentBack) : null, session);
  }

  recoverCopies() {
    const copies = this.db
      .prepare(`SELECT id, agent, copied_from,
        coalesce(json_extract(copy_of, '$.reference'),
          json_extract(went_back, '$.session.copyOf.reference')) AS reference
      FROM sessions WHERE copied_from IS NOT NULL AND
        ((copy_of IS NOT NULL AND json_extract(copy_of, '$.upTo') IS NULL) OR
         (json_extract(went_back, '$.session.copyOf.reference') IS NOT NULL AND
          json_extract(went_back, '$.session.copyOf.upTo') IS NULL))`)
      .all();
    const next = this.db.prepare(`WITH RECURSIVE ancestors(id) AS (
        SELECT ? UNION SELECT s.copied_from FROM sessions s JOIN ancestors a ON s.id = a.id
        WHERE s.copied_from IS NOT NULL)
      SELECT json_extract(point, '$.before') AS boundary FROM turn_points
      WHERE session_id IN ancestors AND agent_reference = ? AND untaken = 0
        AND json_type(point, '$.before') = 'text'
        AND turn > (SELECT max(turn) FROM turn_points WHERE session_id = ? AND left_at IS NOT 0)
      ORDER BY turn LIMIT 1`);
    for (const { id, agent, copied_from, reference } of copies) {
      const boundary = next.get(copied_from, reference, id)?.boundary;
      if (typeof boundary === "string")
        this.limitCopies(String(agent), String(reference), boundary, String(id));
    }
  }

  limitCopies(agent: string, reference: string, before: string, session?: string) {
    const copyOf = { reference, upTo: { before } };
    const rows = this.db
      .prepare(`UPDATE sessions SET copy_of = ?
        WHERE agent = ? AND (? IS NULL OR id = ?) AND copy_of IS NOT NULL AND json_extract(copy_of, '$.reference') = ?
          AND json_extract(copy_of, '$.upTo') IS NULL RETURNING id`)
      .all(JSON.stringify(copyOf), agent, session ?? null, session ?? null, reference);
    const undo = this.db
      .prepare(`UPDATE sessions SET went_back = json_set(went_back, '$.session.copyOf', json(?))
        WHERE agent = ? AND (? IS NULL OR id = ?) AND went_back IS NOT NULL
          AND json_extract(went_back, '$.session.copyOf.reference') = ?
          AND json_extract(went_back, '$.session.copyOf.upTo') IS NULL RETURNING id, went_back`)
      .all(JSON.stringify(copyOf), agent, session ?? null, session ?? null, reference);
    return [
      ...rows.map((row) => ({ id: String(row.id), copyOf })),
      ...undo.map((row) => ({ id: String(row.id), wentBack: json<WentBack>(row.went_back) })),
    ];
  }

  /** Points the session at another conversation. Every client then loads its timeline anew. */
  setHead(
    { id, seq, reference, copyOf, pendingHandover, context, plan }: SessionRecord,
    cut = true,
  ): void {
    prepareRetainUsageReference(this.db).run(id);
    this.db
      .prepare(`UPDATE sessions SET agent_reference = ?, copy_of = ?, pending_handover = ?,
        context_used = ?, context_limit = ?, plan = ?, cut_at = CASE WHEN ? THEN ? ELSE cut_at END
        WHERE id = ?`)
      .run(
        reference ?? null,
        copyOf ? JSON.stringify(copyOf) : null,
        pendingHandover ?? null,
        context?.used ?? null,
        context?.limit ?? null,
        plan ? JSON.stringify(plan) : null,
        cut ? 1 : 0,
        seq,
        id,
      );
  }

  /** How the last turn that is still in the conversation ended. */
  restingState(session: string): SessionState {
    const row = this.db
      .prepare(`SELECT json_extract(body, '$.kind') AS kind, json_extract(body, '$.outcome') AS outcome
        FROM timeline_items WHERE session_id = ?
          AND (json_extract(body, '$.kind') IN ('user', 'turn-end', 'compaction', 'agent-switch')
            OR json_extract(body, '$.startsTurn'))
        ORDER BY seq DESC LIMIT 1`)
      .get(session);
    if (!row) return "idle";
    if (row.kind !== "turn-end") return "done";
    return row.outcome === "failed" ? "error" : "stopped";
  }

  /** Copies the conversation before a `seq`, with its points, to a session that has nothing yet. */
  copy(from: string, to: string, before: number): void {
    this.db
      .prepare(`INSERT INTO timeline_items (${itemColumns})
        SELECT ?, seq, id, rev, open, body, NULL FROM timeline_items
        WHERE session_id = ? AND seq < ?`)
      .run(to, from, before);
    this.db
      .prepare(`UPDATE timeline_items SET open = 0, body = json_set(body, '$.status', 'stopped')
        WHERE session_id = ? AND open = 1 AND json_extract(body, '$.kind') = 'subagent'`)
      .run(to);
    this.db
      .prepare(`INSERT INTO turn_points (session_id, turn, at, agent_reference, point, untaken,
          shared, folder, files_before, files_after)
        SELECT ?, turn, at, agent_reference, point, untaken, shared, folder, files_before, files_after
        FROM turn_points WHERE session_id = ? AND turn < ? AND left_at IS NULL`)
      .run(to, from, before);
    this.db
      .prepare(`INSERT INTO turn_reviews SELECT ?1, turn, review FROM turn_reviews
        WHERE session_id=?2 AND turn IN (SELECT turn FROM turn_points WHERE session_id=?1)`)
      .run(to, from);
    this.db
      .prepare(`UPDATE sessions SET (worktree_id, usage_so_far, earlier_agents) =
          (SELECT worktree_id, usage_so_far, earlier_agents FROM sessions WHERE id = ?1),
          copied_from = ?1 WHERE id = ?2`)
      .run(from, to);
  }
}

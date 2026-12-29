import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { z } from "zod";
import {
  errorCode,
  scheduleSchema,
  scheduleRunSchema,
  type Schedule,
  type ScheduleRun,
  type ParsedParams,
} from "@whaleshark/protocol";
import { MethodError } from "../method-error.ts";
import { stdoutLimit } from "./check.ts";

export function newId() {
  return randomBytes(16).toString("base64url");
}

type Row = Record<string, SQLOutputValue>;

const heldReport = z.object({
  kind: z.literal("work"),
  checkMs: scheduleRunSchema.shape.checkMs.unwrap(),
  output: z.string().refine((text) => Buffer.byteLength(text) <= stdoutLimit),
  outputCut: z.boolean(),
});
export type HeldReport = z.output<typeof heldReport>;
const heldSchedule = scheduleSchema.extend({ report: heldReport.optional() });

export function scriptCheck(script: string | null | undefined) {
  return script == null
    ? null
    : { script, approved: true, sha256: createHash("sha256").update(script).digest("hex") };
}

function readSchedule(row: Row) {
  return scheduleSchema.parse({
    ...JSON.parse(String(row.definition)),
    id: row.id,
    check: scriptCheck(row.script as string | null),
    enabled: !!row.enabled,
    nextDueAt: row.next_due_at,
    updatedAt: row.updated_at,
    disabledReason: row.disabled_reason,
  });
}

function readRun(row: Row) {
  return scheduleRunSchema.parse({
    ...row,
    ...JSON.parse(String(row.check_result ?? "{}")),
    manual: !!row.manual,
    dueAt: row.due_at,
    startedAt: row.started_at,
    endedAt: row.ended_at,
  });
}

const historyLimit = 200;
const eligible = `enabled=1 AND next_due_at IS NOT NULL AND
  (SELECT count(*) FROM schedule_runs WHERE schedule=schedules.id AND ended_at IS NULL) < ${historyLimit}`;

/** The stored mark of an automation that turns on again when the session that made it is brought back. */
export const archivedReason =
  "its session is archived. It turns on again when the session is brought back";

export class ScheduleStore {
  #db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  has(id: string) {
    return !!this.#db.prepare("SELECT 1 FROM schedules WHERE id=?").get(id);
  }

  sessionProject(id: string) {
    return this.#db.prepare("SELECT project_id FROM sessions WHERE id=?").get(id)?.project_id;
  }

  hasSession(id: string) {
    return !!this.#db.prepare("SELECT 1 FROM sessions WHERE id=?").get(id);
  }

  ids() {
    return this.#db
      .prepare("SELECT id FROM schedules")
      .all()
      .map((row) => String(row.id));
  }

  find(id: string) {
    const row = this.#db.prepare("SELECT * FROM schedules WHERE id=?").get(id);
    return row && readSchedule(row);
  }

  get(id: string) {
    const schedule = this.find(id);
    if (!schedule) throw new MethodError(errorCode.notFound, "No such automation");
    return schedule;
  }

  checkRoom(creator: Schedule["createdBy"]) {
    const counts = this.#db
      .prepare(
        "SELECT count(*) AS total,count(creator) AS agents,count(*) FILTER (WHERE creator=?) AS own FROM schedules",
      )
      .get(creator.kind === "agent" ? creator.session : null)!;
    if (Number(counts.total) >= 100)
      throw new MethodError(errorCode.limitReached, "This connection already has 100 automations");
    if (creator.kind === "person") return;
    if (Number(counts.agents) >= 20)
      throw new MethodError(errorCode.limitReached, "Agents have already made 20 automations");
    if (Number(counts.own) >= 5)
      throw new MethodError(errorCode.limitReached, "This session already has 5 automations");
  }

  save({ id, enabled, nextDueAt, updatedAt, disabledReason, check, ...definition }: Schedule) {
    const { createdBy } = definition;
    this.#db
      .prepare(`INSERT INTO schedules(id,definition,creator,enabled,next_due_at,updated_at,disabled_reason,script)
      VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET definition=excluded.definition,
      enabled=excluded.enabled,next_due_at=excluded.next_due_at,updated_at=excluded.updated_at,
      disabled_reason=excluded.disabled_reason,script=excluded.script`)
      .run(
        id,
        JSON.stringify(definition),
        createdBy.kind === "agent" ? createdBy.session : null,
        Number(enabled),
        nextDueAt,
        updatedAt,
        disabledReason,
        check?.script ?? null,
      );
  }

  remove(id: string) {
    this.#db
      .prepare(
        "DELETE FROM worktree_move_deliveries WHERE run IN (SELECT id FROM schedule_runs WHERE schedule=?)",
      )
      .run(id);
    if (!this.#db.prepare("DELETE FROM schedules WHERE id=?").run(id).changes)
      throw new MethodError(errorCode.notFound, "No such automation");
  }

  archive(session: string, now: number) {
    return this.#db
      .prepare(`UPDATE schedules SET enabled=0,next_due_at=NULL,updated_at=max(?,updated_at+1),
      disabled_reason=? WHERE creator=? AND enabled=1 AND next_due_at IS NOT NULL RETURNING id`)
      .all(now, archivedReason, session)
      .map((row) => String(row.id));
  }

  offByArchiving(session: string) {
    return this.#db
      .prepare("SELECT * FROM schedules WHERE creator=? AND enabled=0 AND disabled_reason=?")
      .all(session, archivedReason)
      .map(readSchedule);
  }

  earliest() {
    const row = this.#db
      .prepare(`SELECT next_due_at FROM schedules WHERE ${eligible} ORDER BY next_due_at LIMIT 1`)
      .get();
    return row && Number(row.next_due_at);
  }

  due(now: number) {
    return this.#db
      .prepare(
        `SELECT id,next_due_at FROM schedules WHERE ${eligible} AND next_due_at<=? ORDER BY next_due_at,id`,
      )
      .all(now);
  }

  forgetMissed(id: string, after: number) {
    const missed = this.#db
      .prepare(`DELETE FROM schedule_runs
      WHERE schedule=? AND manual=0 AND outcome='missed' AND due_at>? RETURNING due_at`)
      .all(id, after);
    for (const { due_at } of missed)
      this.#db
        .prepare("DELETE FROM schedule_claims WHERE schedule=? AND due_at=?")
        .run(id, due_at!);
  }

  later(now: number) {
    return this.#db
      .prepare("SELECT * FROM schedules WHERE enabled=1 AND next_due_at>?")
      .all(now)
      .map(readSchedule);
  }

  advance(id: string, next: number | null) {
    this.#db.prepare("UPDATE schedules SET next_due_at=? WHERE id=?").run(next, id);
  }

  busy(id: string) {
    return !!this.#db
      .prepare("SELECT 1 FROM schedule_runs WHERE schedule=? AND ended_at IS NULL")
      .get(id);
  }

  recentManual(id: string, now: number) {
    return !!this.#db
      .prepare("SELECT 1 FROM schedule_runs WHERE schedule=? AND manual=1 AND started_at>?")
      .get(id, now - 60_000);
  }

  insert(run: ScheduleRun) {
    if (!run.manual) {
      const claim = this.#db
        .prepare("INSERT INTO schedule_claims(schedule,due_at) VALUES(?,?) ON CONFLICT DO NOTHING")
        .run(run.schedule, run.dueAt);
      if (!claim.changes) return false;
    }
    this.#db
      .prepare(`INSERT INTO schedule_runs(id,schedule,due_at,started_at,ended_at,outcome,reason,manual)
      VALUES(?,?,?,?,?,?,?,?)`)
      .run(
        run.id,
        run.schedule,
        run.dueAt,
        run.startedAt,
        run.endedAt,
        run.outcome,
        run.reason,
        Number(run.manual),
      );
    this.prune(run.schedule);
    return true;
  }

  holdForMove(id: string, schedule: Schedule, report?: HeldReport) {
    this.#db
      .prepare(
        "INSERT INTO worktree_move_deliveries(run,definition) VALUES(?,?) ON CONFLICT(run) DO UPDATE SET definition=excluded.definition",
      )
      .run(id, JSON.stringify({ ...schedule, report }));
  }

  heldForMoves() {
    return this.#db
      .prepare(`SELECT schedule_runs.*,definition FROM worktree_move_deliveries
      JOIN schedule_runs ON schedule_runs.id=worktree_move_deliveries.run ORDER BY sequence`)
      .all()
      .map((row) => {
        const { report, ...schedule } = heldSchedule.parse(JSON.parse(String(row.definition)));
        return { run: readRun(row), schedule, report };
      });
  }

  releaseMove(id: string) {
    this.#db.prepare("DELETE FROM worktree_move_deliveries WHERE run=?").run(id);
  }

  created(id: string, session: string) {
    this.releaseMove(id);
    this.#db.prepare("UPDATE schedule_runs SET session=? WHERE id=?").run(session, id);
  }

  finish(run: ScheduleRun) {
    this.releaseMove(run.id);
    const { stage, checkMs, checkExit, output, outputCut } = run;
    const result =
      checkMs === undefined
        ? null
        : JSON.stringify({ stage, checkMs, checkExit, output, outputCut });
    this.#db
      .prepare(
        "UPDATE schedule_runs SET ended_at=?,outcome=?,session=?,reason=?,check_result=? WHERE id=?",
      )
      .run(run.endedAt, run.outcome, run.session, run.reason, result, run.id);
    this.prune(run.schedule);
  }

  prune(id: string) {
    this.#db
      .prepare(`DELETE FROM schedule_runs WHERE sequence IN
      (SELECT sequence FROM schedule_runs WHERE schedule=? ORDER BY ended_at IS NULL DESC,sequence DESC LIMIT -1 OFFSET ${historyLimit})
      AND ended_at IS NOT NULL`)
      .run(id);
  }

  interrupt(now: number) {
    return this.#db
      .prepare(`UPDATE schedule_runs SET ended_at=?,outcome='interrupted',reason='the server stopped during the run'
      WHERE ended_at IS NULL AND id NOT IN (SELECT run FROM worktree_move_deliveries) RETURNING *`)
      .all(now)
      .map(readRun);
  }

  latestTimed(id: string) {
    const row = this.#db
      .prepare(
        "SELECT * FROM schedule_runs WHERE schedule=? AND manual=0 ORDER BY sequence DESC LIMIT 1",
      )
      .get(id);
    return row && readRun(row);
  }

  latest(id: string) {
    const row = this.#db
      .prepare(
        "SELECT outcome,started_at FROM schedule_runs WHERE schedule=? ORDER BY sequence DESC LIMIT 1",
      )
      .get(id);
    return row
      ? { outcome: row.outcome as ScheduleRun["outcome"], at: Number(row.started_at) }
      : null;
  }

  runs({ id, before, limit = 50 }: ParsedParams<"schedules.runs">) {
    this.get(id);
    const cursor =
      before === undefined
        ? undefined
        : this.#db
            .prepare("SELECT sequence FROM schedule_runs WHERE schedule=? AND id=?")
            .get(id, before);
    if (before !== undefined && !cursor) throw new MethodError(errorCode.notFound, "No such run");
    const rows = this.#db
      .prepare(
        "SELECT * FROM schedule_runs WHERE schedule=? AND sequence<? ORDER BY sequence DESC LIMIT ?",
      )
      .all(id, cursor?.sequence ?? Number.MAX_SAFE_INTEGER, limit + 1);
    return { runs: rows.slice(0, limit).map(readRun), more: rows.length > limit };
  }
}

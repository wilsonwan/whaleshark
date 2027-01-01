import type { NativeHistory } from "./native.ts";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { maxModelIdLength, modelIdSchema } from "@whaleshark/protocol";
import type { UsageEvent, Usage, UsageSoFar } from "../adapter.ts";
import { inTransaction, type SessionRecord } from "../session-store.ts";
import type { SessionClock } from "../timeline.ts";

const day = 86_400_000;
const maxRows = 500_000;

type Session = Pick<SessionRecord, "id" | "project" | "agent">;

export interface UsageTurn {
  seq: number;
  at: number | null;
  fast?: boolean;
  pending?: UsageEvent[];
}

function count(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function add(a: bigint | null, b: bigint | null): bigint | null {
  return a === null ? b : a + (b ?? 0n);
}

type Row = Record<string, SQLOutputValue>;

function read(row: Row): Usage<bigint> {
  return {
    input: BigInt(String(row.input)),
    output: BigInt(String(row.output)),
    cacheRead: BigInt(String(row.cache_read)),
    cacheWrite: BigInt(String(row.cache_write)),
    reasoning: row.reasoning === null ? null : BigInt(String(row.reasoning)),
    cost: row.cost_micros === null ? null : BigInt(String(row.cost_micros)),
  };
}

// SQLite INTEGER is signed 64-bit. STRICT ANY preserves larger sums as exact decimal text.
function stored(value: bigint | null) {
  return value !== null && value > 0x7fff_ffff_ffff_ffffn ? value.toString() : value;
}

export class UsageHistory {
  readonly db: DatabaseSync;
  revision = 0;
  native?: NativeHistory;
  #clock: SessionClock;
  #fail: (error: unknown) => void;
  #timer?: unknown;
  #rows = 0;
  #trustedTime: number;
  #next?: NodeJS.Immediate;

  constructor(db: DatabaseSync, clock: SessionClock, fail: (error: unknown) => void) {
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS cli_usage (
      agent TEXT NOT NULL, agent_reference TEXT NOT NULL, created INTEGER NOT NULL,
      PRIMARY KEY(agent,agent_reference)
    ) STRICT, WITHOUT ROWID`);
    if (!db.prepare("SELECT 1 FROM pragma_table_info('usage') WHERE name='fast'").get())
      db.exec("ALTER TABLE usage ADD COLUMN fast INTEGER");
    this.#clock = clock;
    this.#fail = fail;
    this.#trustedTime = Number(
      db.prepare("SELECT value FROM settings WHERE name = 'usage-cleanup-time'").get()?.value ??
        db.prepare("SELECT max(at) AS latest FROM usage").get()?.latest ??
        clock.now(),
    );
  }

  imported(agent: string, reference: string) {
    return !!this.db
      .prepare("SELECT 1 FROM cli_usage WHERE agent=? AND agent_reference=?")
      .get(agent, reference);
  }

  takeOver(agent: string, reference: string, created: number) {
    this.db
      .prepare("INSERT OR REPLACE INTO cli_usage VALUES (?,?,?)")
      .run(agent, reference, created);
  }

  #saveTime(): void {
    this.db
      .prepare("INSERT OR REPLACE INTO settings (name,value) VALUES ('usage-cleanup-time',?)")
      .run(String(this.#trustedTime));
  }

  start(): void {
    this.stop();
    this.#rows = Number(this.db.prepare("SELECT count(*) AS n FROM usage").get()?.n);
    const now = this.#clock.now();
    const pending = this.db
      .prepare("SELECT value FROM settings WHERE name = 'usage-cleanup-pending'")
      .get()?.value;
    const [observed = now, previous = this.#trustedTime] =
      typeof pending === "string" ? pending.split(",").map(Number) : [];
    const elapsed = now - observed;
    const repeated = Math.abs(elapsed - (observed - previous)) <= day;
    const trusted =
      now <= this.#trustedTime + 2 * day || (elapsed >= day && (elapsed <= 2 * day || repeated));
    if (trusted) {
      this.#trustedTime = now;
      if (pending !== undefined)
        this.db.prepare("DELETE FROM settings WHERE name = 'usage-cleanup-pending'").run();
    }
    if (this.#rows) {
      this.#saveTime();
      if (!trusted && (pending === undefined || elapsed < 0 || elapsed > 2 * day))
        this.db
          .prepare(
            "INSERT OR REPLACE INTO settings (name,value) VALUES ('usage-cleanup-pending',?)",
          )
          .run(elapsed > 2 * day ? `${now},${observed}` : String(now));
    }
    this.#trim(trusted ? now - 400 * day : undefined);
    this.#timer = this.#clock.setTimeout(() => {
      try {
        this.start();
      } catch (error) {
        this.#fail(error);
      }
    }, day);
  }

  stop(): void {
    this.#clock.clearTimeout(this.#timer);
    clearImmediate(this.#next);
    this.#next = undefined;
  }

  #trim(before?: number, toLimit = false): void {
    if (this.#next) return;
    const reduce = (toLimit || this.#rows > maxRows) && this.#rows > 450_000;
    const until = reduce ? 0x7fff_ffff_ffff_ffffn : before;
    if (until === undefined) return;
    const batch = 1000;
    const limit = reduce ? Math.min(this.#rows - 450_000, batch) : batch;
    const deleted = this.db
      .prepare(`DELETE FROM usage WHERE id IN (
      SELECT id FROM usage WHERE at < ? ORDER BY at, id LIMIT ?
    )`)
      .run(until, limit);
    this.#rows -= Number(deleted.changes);
    if (deleted.changes) this.revision++;
    if (deleted.changes !== limit) return;
    this.#next = setImmediate(() => {
      this.#next = undefined;
      try {
        this.#trim(before, reduce);
      } catch (error) {
        this.#fail(error);
      }
    });
  }

  settle(session: string, now: number): boolean {
    const updated = this.db
      .prepare("UPDATE usage SET at = ? WHERE session_id = ? AND at IS NULL")
      .run(now, session);
    if (updated.changes) this.revision++;
    return !!updated.changes;
  }

  soFar(session: string): UsageSoFar | undefined {
    const stored = this.db
      .prepare("SELECT usage_so_far FROM sessions WHERE id=?")
      .get(session)?.usage_so_far;
    return typeof stored === "string" ? (JSON.parse(stored) as UsageSoFar) : undefined;
  }

  record(session: Session, turn: UsageTurn, event: UsageEvent): string | undefined {
    if (
      ![event.input, event.output, event.cacheRead, event.cacheWrite].every(count) ||
      (event.reasoning !== null && (!count(event.reasoning) || event.reasoning > event.output)) ||
      (event.cost !== null && (!count(event.cost) || event.cost > 1_000_000_000_000))
    ) {
      turn.pending = undefined;
      return "invalid usage figures";
    }
    const id =
      typeof event.model === "string" ? event.model.slice(0, maxModelIdLength) : event.model;
    const model = modelIdSchema.safeParse(id).success ? id : null;
    const reason = model === null && event.model !== null ? "an invalid usage model" : undefined;
    const checked = { ...event, model };
    if (event.more) {
      (turn.pending ??= []).push(checked);
      return reason;
    }
    const events = turn.pending ?? [];
    turn.pending = undefined;
    if (!event.totalsOnly) events.push(checked);
    const write = () => {
      let inserted = 0;
      for (const row of events) if (this.#write(session, turn, row)) inserted++;
      if (event.totals)
        this.db
          .prepare("UPDATE sessions SET usage_so_far=? WHERE id=?")
          .run(JSON.stringify(event.totals), session.id);
      return inserted;
    };
    const countAdded = event.totals ? inTransaction(this.db, write) : write();
    if (countAdded && !this.#rows) this.#saveTime();
    this.#rows += countAdded;
    if (turn.at !== null && events.length) this.revision++;
    if (countAdded) this.#trim();
    return reason;
  }

  #write(session: Session, turn: UsageTurn, event: UsageEvent): boolean {
    let model = event.model;
    const query = this.db.prepare(
      "SELECT * FROM usage WHERE session_id = ? AND turn_seq = ? ORDER BY id",
    );
    query.setReadBigInts(true);
    const rows = query.all(session.id, turn.seq);
    let row = rows.find((entry) => entry.model === model);
    if (!row && rows.length >= 32) {
      model = null;
      row = rows.find((entry) => entry.model === null) ?? rows.at(-1);
    }
    const previous = row && read(row);
    const values = [
      model,
      stored(BigInt(event.input) + (previous?.input ?? 0n)),
      stored(BigInt(event.output) + (previous?.output ?? 0n)),
      stored(BigInt(event.cacheRead) + (previous?.cacheRead ?? 0n)),
      stored(BigInt(event.cacheWrite) + (previous?.cacheWrite ?? 0n)),
      stored(
        add(event.reasoning === null ? null : BigInt(event.reasoning), previous?.reasoning ?? null),
      ),
      stored(add(event.cost === null ? null : BigInt(event.cost), previous?.cost ?? null)),
    ];
    if (row) {
      this.db
        .prepare(`UPDATE usage SET model=?, input=?, output=?, cache_read=?, cache_write=?,
        reasoning=?, cost_micros=? WHERE id=?`)
        .run(...values, row.id);
    } else {
      this.db
        .prepare(`INSERT INTO usage (session_id,project_id,agent,turn_seq,at,model,input,output,
        cache_read,cache_write,reasoning,cost_micros,fast) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(
          session.id,
          session.project,
          session.agent,
          turn.seq,
          turn.at,
          ...values,
          turn.fast === undefined ? null : Number(turn.fast),
        );
    }
    return !row;
  }
}

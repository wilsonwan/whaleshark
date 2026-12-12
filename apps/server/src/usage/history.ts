import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { maxModelIdLength, modelIdSchema } from "@whaleshark/protocol";
import type { AdapterEvent, Usage, UsageSoFar } from "../adapter.ts";
import type { SessionRecord } from "../session-store.ts";
import type { SessionClock } from "../timeline.ts";

const day = 86_400_000;
const maxRows = 500_000;

type Event = Extract<AdapterEvent, { type: "usage" }>;

function count(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function add(a: bigint | null, b: bigint | null): bigint | null {
  return a === null ? b : a + (b ?? 0n);
}

type Row = Record<string, SQLOutputValue>;

function read(row: Row, previous?: Usage<bigint>): Usage<bigint> {
  return {
    input: BigInt(String(row.input)) + (previous?.input ?? 0n),
    output: BigInt(String(row.output)) + (previous?.output ?? 0n),
    cacheRead: BigInt(String(row.cache_read)) + (previous?.cacheRead ?? 0n),
    cacheWrite: BigInt(String(row.cache_write)) + (previous?.cacheWrite ?? 0n),
    reasoning: add(
      row.reasoning === null ? null : BigInt(String(row.reasoning)),
      previous?.reasoning ?? null,
    ),
    cost: add(
      row.cost_micros === null ? null : BigInt(String(row.cost_micros)),
      previous?.cost ?? null,
    ),
  };
}

// SQLite INTEGER is signed 64-bit. STRICT ANY preserves larger sums as exact decimal text.
function stored(value: bigint | null) {
  return value !== null && value > 0x7fff_ffff_ffff_ffffn ? value.toString() : value;
}

export class UsageHistory {
  readonly db: DatabaseSync;
  revision = 0;
  #clock: SessionClock;
  #fail: (error: unknown) => void;
  #timer?: unknown;
  #rows = 0;

  constructor(db: DatabaseSync, clock: SessionClock, fail: (error: unknown) => void) {
    this.db = db;
    this.#clock = clock;
    this.#fail = fail;
  }

  start(): void {
    this.revision++;
    this.db.prepare("DELETE FROM usage WHERE at < ?").run(this.#clock.now() - 400 * day);
    this.#rows = Number(this.db.prepare("SELECT count(*) AS n FROM usage").get()?.n);
    this.#trim();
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
  }

  #trim(): void {
    if (this.#rows <= maxRows) return;
    this.revision++;
    const deleted = this.db
      .prepare(`DELETE FROM usage WHERE id IN (
      SELECT id FROM usage WHERE at IS NOT NULL ORDER BY at, id LIMIT ?
    )`)
      .run(this.#rows - 450_000);
    this.#rows -= Number(deleted.changes);
  }

  settle(session: string, now: number): void {
    const updated = this.db
      .prepare("UPDATE usage SET at = ? WHERE session_id = ? AND at IS NULL")
      .run(now, session);
    if (updated.changes) this.revision++;
  }

  soFar(session: string): UsageSoFar {
    const query = this.db.prepare(
      "SELECT model,input,output,cache_read,cache_write,reasoning,cost_micros FROM usage WHERE session_id = ? AND model IS NOT NULL",
    );
    query.setReadBigInts(true);
    const result: UsageSoFar = { models: new Map(), cost: 0n };
    for (const row of query.iterate(session)) {
      const model = String(row.model);
      result.models.set(model, read(row, result.models.get(model)));
      if (row.cost_micros !== null) result.cost += BigInt(String(row.cost_micros));
    }
    return result;
  }

  record(
    session: Pick<SessionRecord, "id" | "project" | "agent">,
    turn: { seq: number; at: number | null },
    event: Event,
  ): string | undefined {
    if (
      ![event.input, event.output, event.cacheRead, event.cacheWrite].every(count) ||
      (event.reasoning !== null && (!count(event.reasoning) || event.reasoning > event.output)) ||
      (event.cost !== null && (!count(event.cost) || event.cost > 1_000_000_000_000))
    ) {
      return "invalid usage figures";
    }
    const id =
      typeof event.model === "string" ? event.model.slice(0, maxModelIdLength) : event.model;
    let model = modelIdSchema.safeParse(id).success ? id : null;
    const reason = model === null && event.model !== null ? "an invalid usage model" : undefined;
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
        cache_read,cache_write,reasoning,cost_micros) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(session.id, session.project, session.agent, turn.seq, turn.at, ...values);
      this.#rows++;
      this.#trim();
    }
    if (turn.at !== null) this.revision++;
    return reason;
  }
}

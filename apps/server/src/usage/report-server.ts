import type { DatabaseSync, StatementSync } from "node:sqlite";
import { usageFields, type UsageRow } from "./figures.ts";
import { Block, blockBudget, countOf, quarter, Share, startOf } from "./report-sums.ts";

class Turns {
  #at?: bigint;
  #sessions = new Map<string, { seq: bigint; seen: Share[] }>();

  record(row: UsageRow, share: Share, previous: StatementSync, block: Block) {
    const [at, id, session, seq] = row;
    if (at !== this.#at) {
      this.#at = at;
      this.#sessions.clear();
    }
    let cursor = this.#sessions.get(session);
    if (!cursor && this.#sessions.size < 10_000) {
      cursor = { seq, seen: [] };
      this.#sessions.set(session, cursor);
    }
    if (cursor && seq > cursor.seq) {
      cursor.seq = seq;
      cursor.seen.length = 0;
    }
    const seen = cursor?.seq === seq ? cursor.seen : undefined;
    const others = seen ?? previous.all(session, seq, at, id);
    if (!others.length) share.countTurn();
    else {
      let agent = false,
        project = false,
        both = false;
      const earlier: string[] = [];
      for (const other of others) {
        const sameAgent = other.agent === share.agent;
        const sameProject = other.project === share.project;
        if (sameAgent && typeof other.model === "string") earlier.push(other.model);
        both ||= sameAgent && sameProject;
        agent ||= sameAgent;
        project ||= sameProject;
      }
      if (share.model && earlier.length) block.bytes += share.countOverlap(earlier);
      if (!agent) share.byAgent++;
      if (!project) share.byProject++;
      if (!both) share.byBoth++;
    }
    seen?.push(share);
  }
}

interface Stored {
  first: number;
  shares: Share[];
  bytes: number;
  last: number;
}

const empty: Stored = { shares: [], first: Infinity, last: -Infinity, bytes: 64 };

export function ownsHistory(row: "s" | "old" | "new") {
  return `${row}.agent_reference IS NOT NULL AND (
    EXISTS (SELECT 1 FROM usage u WHERE u.session_id=${row}.id AND u.agent=${row}.agent)
    OR EXISTS (SELECT 1 FROM cli_usage c WHERE c.agent=${row}.agent AND c.agent_reference=${row}.agent_reference))`;
}

export class StoredUsage {
  #version = 0;
  #ownership = 0;
  #projects = 0;
  #slots = new Map<number, Stored>();
  #bytes = 0;
  #budget: number;
  #query: StatementSync;
  #earlier: StatementSync;
  #dataVersion?: number;
  #changes: StatementSync;
  #bounds: StatementSync;

  constructor(db: DatabaseSync, budget = blockBudget) {
    this.#budget = budget;
    if (!db.isTransaction) this.#watch(db);
    this.#changes = db.prepare("PRAGMA data_version");
    this.#bounds = db.prepare(`SELECT
      (SELECT at FROM usage WHERE at IS NOT NULL ORDER BY at LIMIT 1) AS first,
      (SELECT at FROM usage WHERE at IS NOT NULL ORDER BY at DESC LIMIT 1) AS last`);
    this.#earlier =
      db.prepare(`SELECT agent,project_id AS project,model FROM usage INDEXED BY usage_turn
      WHERE session_id=? AND turn_seq=? AND at=? AND id<?`);
    this.#query = db.prepare(`SELECT ${usageFields} FROM usage WHERE at = ? AND id > ?
      UNION ALL SELECT ${usageFields} FROM usage WHERE at > ? AND at < ?
      ORDER BY at,id LIMIT ?`);
    this.#query.setReturnArrays(true);
    this.#query.setReadBigInts(true);
  }

  #watch(db: DatabaseSync) {
    db.function("usage_changed", (at) => {
      this.#version++;
      if (at !== null) {
        const start = startOf(Number(at));
        const slot = this.#slots.get(start);
        if (slot) this.#bytes -= slot.bytes;
        this.#slots.delete(start);
      }
      return null;
    });
    db.exec(`CREATE TEMP TRIGGER usage_inserted AFTER INSERT ON usage
        BEGIN SELECT usage_changed(new.at); END;
      CREATE TEMP TRIGGER usage_updated AFTER UPDATE ON usage
        BEGIN SELECT usage_changed(old.at), usage_changed(new.at); END;
      CREATE TEMP TRIGGER usage_deleted AFTER DELETE ON usage
        BEGIN SELECT usage_changed(old.at); END;`);
    db.function("usage_links_changed", (table) => {
      if (table === "projects") this.#projects++;
      else this.#ownership++;
      return null;
    });
    for (const [table, fields] of Object.entries({
      projects: ["id", "path", "removed_at"],
      sessions: ["id", "agent", "agent_reference"],
      removed_sessions: ["agent", "agent_reference"],
      cli_usage: ["agent", "agent_reference", "created"],
      side_chat_copies: ["agent", "agent_reference"],
    })) {
      const changed = fields.map((field) => `old.${field} IS NOT new.${field}`).join(" OR ");
      const notify = `BEGIN SELECT usage_links_changed('${table}'); END;`;
      const session = table === "sessions" || table === "removed_sessions";
      const linked = (row: "s" | "old" | "new") => {
        if (table === "sessions") return ownsHistory(row);
        return session ? `${row}.agent_reference IS NOT NULL` : "1";
      };
      const insert = session
        ? `BEFORE INSERT ON ${table} WHEN ${linked("new")} OR EXISTS
            (SELECT 1 FROM ${table} s WHERE s.id=new.id AND ${linked("s")})`
        : `AFTER INSERT ON ${table}`;
      db.exec(`CREATE TEMP TRIGGER usage_${table}_inserted ${insert} ${notify}
        CREATE TEMP TRIGGER usage_${table}_deleted AFTER DELETE ON ${table}
          WHEN ${linked("old")} ${notify}
        CREATE TEMP TRIGGER usage_${table}_updated AFTER UPDATE OF ${fields.join(",")} ON ${table}
          WHEN (${changed}) AND (${linked("old")} OR ${linked("new")}) ${notify}`);
    }
  }

  revision(native: boolean, projects: boolean) {
    const { data_version } = this.#changes.get()!;
    if (this.#dataVersion !== Number(data_version)) {
      this.#dataVersion = Number(data_version);
      this.#slots.clear();
      this.#bytes = 0;
      this.#version++;
    }
    return (
      this.#version + (native ? this.#ownership : 0) + (native && projects ? this.#projects : 0)
    );
  }

  async read(
    since: number,
    until: number,
    buckets: number[] | undefined,
    include: (share: Share) => void,
    step: number,
    pause: () => Promise<void>,
    save: boolean,
  ) {
    const { first, last } = this.#bounds.get()!;
    if (first === null || Number(first) >= until || Number(last) < since) return;
    const earliest = startOf(Number(first));
    const latest = startOf(Number(last)) + quarter;
    const version = this.#version;
    let visited = 0;
    const scan = async (from: number, end: number) => {
      let at = BigInt(from),
        id = 0n;
      const turns = new Turns();
      let start = startOf(from);
      let block = new Block();
      let last = from;
      const finish = () => {
        for (const part of block.shares) include(part);
        if (
          save &&
          version === this.#version &&
          start >= from &&
          start + quarter <= end &&
          !this.#slots.has(start) &&
          this.#bytes + block.bytes <= this.#budget
        ) {
          const slot = block.shares.length
            ? { shares: block.shares, first: block.shares[0]!.at, last, bytes: block.bytes }
            : empty;
          this.#bytes += slot.bytes;
          this.#slots.set(start, slot);
        }
      };
      for (;;) {
        const rows = this.#query.all(at, id, at, end, step) as unknown as UsageRow[];
        for (const row of rows) {
          [at, id] = row;
          const time = Number(at);
          while (time >= start + quarter) {
            finish();
            start += quarter;
            block = new Block();
          }
          last = time;
          const [, , session, , project, agent, model, input, output, read, write, cost, fast] =
            row;
          const part = block.group(time, agent, model, session, project);
          turns.record(row, part, this.#earlier, block);
          if (fast === 1n && !part.fast) block.bytes += 192;
          part.add(
            countOf(input),
            countOf(output),
            countOf(read),
            countOf(write),
            cost === null ? null : countOf(cost),
            fast === 1n,
          );
          if (this.#bytes + block.bytes > this.#budget) {
            for (const part of block.shares) include(part);
            block = new Block();
            save = false;
          }
        }
        visited += rows.length;
        if (visited >= step) {
          await pause();
          visited = 0;
        }
        if (rows.length < step) break;
      }
      while (start < end) {
        finish();
        start += quarter;
        block = new Block();
      }
    };

    for (const [i, boundary] of (buckets ?? [since]).entries()) {
      const from = Math.max(boundary, earliest);
      const end = Math.min(buckets?.[i + 1] ?? until, latest);
      if (from >= end) continue;
      let missing: number | undefined;
      for (let start = startOf(from); start < end; start += quarter) {
        const slot = this.#slots.get(start);
        const overlaps = slot && slot.last >= from && slot.first < end;
        if (!slot || (overlaps && (slot.first < from || slot.last >= end))) {
          missing ??= Math.max(from, start);
          continue;
        }
        if (missing !== undefined) {
          await scan(missing, start);
          missing = undefined;
        }
        if (overlaps) {
          for (const part of slot.shares) include(part);
          visited += slot.shares.length;
          if (visited >= step) {
            await pause();
            visited = 0;
          }
        }
      }
      if (missing !== undefined) await scan(missing, end);
    }
  }
}

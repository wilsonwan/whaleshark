import { createHash } from "node:crypto";
import { basename } from "node:path";
import { NativeHistory } from "./native.ts";
import type { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";
import { errorCode, type ParsedParams, type PriceRow, type Result } from "@whaleshark/protocol";
import { MethodError } from "../method-error.ts";
import type { UsageHistory } from "./history.ts";
import { prices, pricesAsOf, type Rates } from "./prices.ts";

type Report = Result<"usage.report">;
type Params = ParsedParams<"usage.report">;
type Priced = Report["totals"]["priced"];

function exact(n: bigint) {
  return n <= Number.MAX_SAFE_INTEGER ? Number(n) : n.toString();
}

class Tokens {
  input = 0n;
  output = 0n;
  cacheRead = 0n;
  cacheWrite = 0n;

  get size() {
    return this.input + this.output + this.cacheRead + this.cacheWrite;
  }

  add(input: bigint, output: bigint, cacheRead: bigint, cacheWrite: bigint) {
    this.input += input;
    this.output += output;
    this.cacheRead += cacheRead;
    this.cacheWrite += cacheWrite;
  }
}

export class Figures extends Tokens {
  turns = 0;
  reported = 0n;
  unpriced = 0n;
  savedPerMillion = 0n;
  estimates?: Map<string, { tokens: Tokens; rates: Rates }>;
  priced?: Priced;

  record(
    key: string,
    input: bigint,
    output: bigint,
    read: bigint,
    write: bigint,
    cost: bigint | null,
    rates: Rates | undefined,
  ) {
    this.add(input, output, read, write);
    if (rates && rates.input > rates.cacheRead)
      this.savedPerMillion += read * (rates.input - rates.cacheRead);
    const kind = cost !== null ? "reported" : rates ? "estimated" : "unpriced";
    this.priced = this.priced && this.priced !== kind ? "mixed" : kind;
    if (cost !== null) this.reported += cost;
    else if (rates) this.#estimate(key, rates).add(input, output, read, write);
    else this.unpriced += input + output + read + write;
  }

  /** Counts what the other counted too, as if every row had been recorded here. */
  include(other: Figures) {
    this.add(other.input, other.output, other.cacheRead, other.cacheWrite);
    this.turns += other.turns;
    this.reported += other.reported;
    this.unpriced += other.unpriced;
    this.savedPerMillion += other.savedPerMillion;
    if (other.priced)
      this.priced = this.priced && this.priced !== other.priced ? "mixed" : other.priced;
    for (const [key, { tokens, rates }] of other.estimates ?? [])
      this.#estimate(key, rates).add(
        tokens.input,
        tokens.output,
        tokens.cacheRead,
        tokens.cacheWrite,
      );
  }

  #estimate(key: string, rates: Rates): Tokens {
    this.estimates ??= new Map();
    let estimate = this.estimates.get(key);
    if (!estimate) {
      estimate = { tokens: new Tokens(), rates };
      this.estimates.set(key, estimate);
    }
    return estimate.tokens;
  }

  result(): Report["totals"] {
    let estimated = 0n;
    for (const { tokens, rates } of this.estimates?.values() ?? []) {
      const product =
        tokens.input * rates.input +
        tokens.output * rates.output +
        tokens.cacheRead * rates.cacheRead +
        tokens.cacheWrite * rates.cacheWrite;
      estimated += (product + 500_000n) / 1_000_000n;
    }
    const requests = this.input + this.cacheRead;
    return {
      input: exact(this.input),
      output: exact(this.output),
      cacheRead: exact(this.cacheRead),
      cacheWrite: exact(this.cacheWrite),
      turns: this.turns,
      reportedCostMicros: exact(this.reported),
      estimatedCostMicros: exact(estimated),
      unpricedTokens: exact(this.unpriced),
      cacheSavingsMicros: exact((this.savedPerMillion + 500_000n) / 1_000_000n),
      cacheHitRate: requests ? Number(this.cacheRead) / Number(requests) : null,
      priced: this.priced ?? "unpriced",
    };
  }
}

interface Group {
  key: string;
  agent: string;
  model: string | null;
  figures: Figures;
  label?: string;
}

function page(db: DatabaseSync, by: Params["by"], groups: Group[]): Report["rows"] {
  const project = db.prepare("SELECT name, removed_at FROM projects WHERE id = ?");
  const session = db.prepare(
    "SELECT title FROM sessions WHERE id = ?1 UNION ALL SELECT title FROM removed_sessions WHERE id = ?1",
  );
  return groups.map(({ key, agent, model, figures, label }) => {
    const values = figures.result();
    switch (by) {
      case "model":
        return { ...values, agent, model };
      case "project": {
        const row = label === undefined ? project.get(key) : undefined;
        return {
          ...values,
          project: key,
          name: label ?? String(row?.name),
          ...(row?.removed_at != null && { removed: true as const }),
        };
      }
      case "session":
        return { ...values, session: key, agent, title: label ?? String(session.get(key)?.title) };
    }
  });
}

export const usageFields =
  "at,id,session_id,turn_seq,project_id,agent,model,input,output,cache_read,cache_write,cost_micros";

/** The values of `usageFields`, read as arrays with big integers. */
export type UsageRow = [
  bigint,
  bigint,
  string,
  bigint,
  string,
  string,
  string | null,
  bigint | string,
  bigint | string,
  bigint | string,
  bigint | string,
  bigint | string | null,
];

export const modelKeyOf = (agent: string, model: string | null) => agent + ":" + (model ?? "");

/** Adds the tokens and the cost of a row, but not its turn. */
export function recordRow(row: UsageRow, price: ReturnType<typeof prices>, targets: Figures[]) {
  const [, , , , , agent, model, input, output, read, write, cost] = row;
  const rates = model !== null ? price(agent, model) : undefined;
  for (const figures of targets) {
    figures.record(
      modelKeyOf(agent, model),
      BigInt(input),
      BigInt(output),
      BigInt(read),
      BigInt(write),
      cost === null ? null : BigInt(cost),
      rates,
    );
  }
}

export async function usageReport(
  history: UsageHistory,
  params: Params,
  overrides: PriceRow[] = [],
  step = 10_000,
  now = () => performance.now(),
): Promise<Report> {
  const { db } = history;
  function check() {
    if (now() >= deadline)
      throw new MethodError(
        errorCode.timedOut,
        "The usage report didn’t finish within 5 seconds. Try a shorter period.",
      );
  }
  const { since, until, agent, project, by, offset } = params;
  if (project && !db.prepare("SELECT 1 FROM projects WHERE id = ?").get(project)) {
    throw new MethodError(errorCode.notFound, "There is no such folder.");
  }
  const native =
    params.scope === "all" ? await (history.native ??= new NativeHistory()).snapshot() : undefined;
  const deadline = now() + 5000;
  let revision = history.revision;
  const price = prices(overrides);
  let totals = new Figures();
  const groups = new Map<string, Group>();
  const sessions = new Set<string>();
  const series = new Map<string, Figures[]>();
  const buckets = offset === 0 ? params.buckets : undefined;
  let bucket = 0;
  const query = db.prepare(`SELECT ${usageFields} FROM usage WHERE at = ? AND id > ?
    UNION ALL SELECT ${usageFields} FROM usage WHERE at > ? AND at < ?
    ORDER BY at,id LIMIT ?`);
  query.setReturnArrays(true);
  query.setReadBigInts(true);
  let at = BigInt(since);
  let id = 0n;
  const turnsAtTime = new Set<string>();
  function record(row: UsageRow, label?: string) {
    if (row[0] !== at) turnsAtTime.clear();
    [at, id] = row;
    const [, , session, seq, projectId, agentId, model] = row;
    if ((agent && agent !== agentId) || (project && project !== projectId)) return;
    const modelKey = modelKeyOf(agentId, model);
    sessions.add(session);
    const key = by === "session" ? session : by === "project" ? projectId : modelKey;
    const groupId = by === "session" ? agentId + ":" + session : key;
    let group = groups.get(groupId);
    if (!group) {
      group = { key, agent: agentId, model, figures: new Figures(), label };
      groups.set(groupId, group);
    }
    const turn = session + ":" + seq;
    const first = !turnsAtTime.has(turn);
    if (first) {
      turnsAtTime.add(turn);
      totals.turns++;
    }
    if (first || by === "model") group.figures.turns++;
    const targets = [totals, group.figures];
    if (buckets) {
      while (bucket + 1 < buckets.length && at >= BigInt(buckets[bucket + 1]!)) bucket++;
      let line = series.get(agentId);
      if (!line && series.size < 64) {
        line = buckets.map(() => new Figures());
        series.set(agentId, line);
      }
      if (line) targets.push(line[bucket]!);
    }
    recordRow(row, price, targets);
  }
  for (;;) {
    const rows = query.all(at, id, at, until, step) as unknown as UsageRow[];
    for (const row of rows) {
      record(row);
    }
    check();
    if (rows.length < step) break;
    await setImmediate();
    check();
    if (history.revision !== revision) {
      revision = history.revision;
      at = BigInt(since);
      id = 0n;
      totals = new Figures();
      groups.clear();
      sessions.clear();
      series.clear();
      bucket = 0;
      turnsAtTime.clear();
    }
  }
  if (native?.rows.length) {
    const owned = new Map(
      db
        .prepare(
          `SELECT agent,agent_reference,coalesce(cli_usage.created,0) AS created FROM (
          SELECT s.agent,s.agent_reference FROM sessions s JOIN usage u ON s.id=u.session_id AND s.agent=u.agent WHERE s.agent_reference IS NOT NULL
          UNION ALL SELECT s.agent,s.agent_reference FROM sessions s JOIN cli_usage USING(agent,agent_reference)
          UNION ALL SELECT agent,agent_reference FROM removed_sessions WHERE agent_reference IS NOT NULL
          UNION ALL SELECT agent,agent_reference FROM side_chat_copies) refs LEFT JOIN cli_usage USING(agent,agent_reference) GROUP BY agent,agent_reference`,
        )
        .all()
        .map((r) => [r.agent + ":" + r.agent_reference, Number(r.created)] as const),
    );
    const projects = new Map(
      db
        .prepare("SELECT id,path FROM projects WHERE removed_at IS NULL")
        .all()
        .map((r) => [String(r.path), String(r.id)]),
    );
    const ids = new Map<string, string>();
    function external(value: string) {
      let key = ids.get(value);
      if (!key) {
        key = "native-" + createHash("sha256").update(value).digest("hex").slice(0, 24);
        ids.set(value, key);
      }
      return key;
    }
    bucket = 0;
    turnsAtTime.clear();
    let seq = 0n;
    const shutdowns = new Map<string, number>();
    for (const row of native.rows)
      if (row.agent === "copilot" && row.at < (owned.get("copilot:" + row.session) ?? Infinity))
        shutdowns.set(row.session + ":" + row.model, row.at);
    for (const row of native.rows) {
      if (row.agent === "copilot" && shutdowns.get(row.session + ":" + row.model) !== row.at)
        continue;
      if (row.at < since || row.at >= until || (agent && agent !== row.agent)) continue;
      const reference = row.agent + ":" + row.session;
      if (row.at >= (owned.get(reference) ?? Infinity)) continue;
      const session = external(reference),
        known = projects.get(row.cwd);
      const projectId = known ?? external("project:" + row.cwd);
      const name =
        basename(row.cwd)
          .replace(/\p{Cc}/gu, "")
          .trim()
          .slice(0, 90) || "Other";
      const label =
        by === "project" && !known
          ? name
          : by === "session"
            ? name + " · " + session.slice(-6)
            : undefined;
      record(
        [
          BigInt(row.at),
          0n,
          session,
          ++seq,
          projectId,
          row.agent,
          row.model,
          BigInt(row.input),
          BigInt(row.output),
          BigInt(row.read),
          BigInt(row.write),
          row.cost === null ? null : BigInt(row.cost),
        ],
        label,
      );
      if (seq % 10000n === 0n) {
        await setImmediate();
        check();
      }
    }
  }
  const sorted = [...groups.values()].sort((a, b) => {
    const difference = b.figures.size - a.figures.size;
    return difference > 0n ? 1 : difference < 0n ? -1 : 0;
  });
  const end = offset + 200;
  const result = {
    ...(native?.scanning && { scanning: true }),
    totals: totals.result(),
    sessions: sessions.size,
    ...(buckets && {
      trend: Array.from(series, ([agent, line]) => ({
        agent,
        values: line.map((item): [number | string, number | string] => {
          const figures = item.result();
          return [exact(item.size), exact(item.reported + BigInt(figures.estimatedCostMicros))];
        }),
      })),
    }),
    rows: page(db, by, sorted.slice(offset, end)),
    next: sorted.length > end && end <= 100_000 ? end : null,
    pricesAsOf,
    overridden: overrides.length,
  };
  check();
  return result;
}

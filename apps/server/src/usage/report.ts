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

class Figures extends Tokens {
  turns = 0;
  reported = 0n;
  unpriced = 0n;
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
    const kind = cost !== null ? "reported" : rates ? "estimated" : "unpriced";
    this.priced = this.priced && this.priced !== kind ? "mixed" : kind;
    if (cost !== null) this.reported += cost;
    else if (rates) {
      this.estimates ??= new Map();
      let estimate = this.estimates.get(key);
      if (!estimate) {
        estimate = { tokens: new Tokens(), rates };
        this.estimates.set(key, estimate);
      }
      estimate.tokens.add(input, output, read, write);
    } else this.unpriced += input + output + read + write;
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
}

function page(db: DatabaseSync, by: Params["by"], groups: Group[]): Report["rows"] {
  const project = db.prepare("SELECT name FROM projects WHERE id = ?");
  const session = db.prepare("SELECT title FROM sessions WHERE id = ?");
  return groups.map(({ key, agent, model, figures }) => {
    const values = figures.result();
    switch (by) {
      case "model":
        return { ...values, agent, model };
      case "project":
        return { ...values, project: key, name: String(project.get(key)?.name) };
      case "session":
        return { ...values, session: key, agent, title: String(session.get(key)?.title) };
    }
  });
}

type UsageRow = [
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

export async function usageReport(
  history: UsageHistory,
  params: Params,
  overrides: PriceRow[] = [],
  step = 10_000,
  now = () => performance.now(),
): Promise<Report> {
  const deadline = now() + 5000;
  const { db } = history;
  let revision = history.revision;
  function check() {
    if (now() >= deadline)
      throw new MethodError(errorCode.timedOut, "The usage report took 5 seconds.");
  }
  const { since, until, agent, project, by, offset } = params;
  if (project && !db.prepare("SELECT 1 FROM projects WHERE id = ?").get(project)) {
    throw new MethodError(errorCode.notFound, "There is no such project.");
  }
  const price = prices(overrides);
  let totals = new Figures();
  const groups = new Map<string, Group>();
  const series = new Map<string, Figures[]>();
  const buckets = offset === 0 ? params.buckets : undefined;
  let bucket = 0;
  const fields =
    "at,id,session_id,turn_seq,project_id,agent,model,input,output,cache_read,cache_write,cost_micros";
  const query = db.prepare(`SELECT ${fields} FROM usage WHERE at = ? AND id > ?
    UNION ALL SELECT ${fields} FROM usage WHERE at > ? AND at < ?
    ORDER BY at,id LIMIT ?`);
  query.setReturnArrays(true);
  query.setReadBigInts(true);
  let at = BigInt(since);
  let id = 0n;
  const turnsAtTime = new Set<string>();
  for (;;) {
    const rows = query.all(at, id, at, until, step) as unknown as UsageRow[];
    for (const row of rows) {
      if (row[0] !== at) turnsAtTime.clear();
      [at, id] = row;
      const [, , session, seq, projectId, agentId, model, input, output, read, write, cost] = row;
      if ((agent && agent !== agentId) || (project && project !== projectId)) continue;
      const modelKey = agentId + ":" + (model ?? "");
      const key = by === "session" ? session : by === "project" ? projectId : modelKey;
      const groupId = by === "session" ? agentId + ":" + session : key;
      let group = groups.get(groupId);
      if (!group) {
        group = { key, agent: agentId, model, figures: new Figures() };
        groups.set(groupId, group);
      }
      const turn = session + ":" + seq;
      const first = !turnsAtTime.has(turn);
      if (first) {
        turnsAtTime.add(turn);
        totals.turns++;
      }
      if (first || by === "model") group.figures.turns++;
      const rates = cost === null && model !== null ? price(agentId, model) : undefined;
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
      for (const figures of targets) {
        figures.record(
          modelKey,
          BigInt(input),
          BigInt(output),
          BigInt(read),
          BigInt(write),
          cost === null ? null : BigInt(cost),
          rates,
        );
      }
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
      series.clear();
      bucket = 0;
      turnsAtTime.clear();
    }
  }
  const sorted = [...groups.values()].sort((a, b) => {
    const difference = b.figures.size - a.figures.size;
    return difference > 0n ? 1 : difference < 0n ? -1 : 0;
  });
  const end = offset + 200;
  const result = {
    totals: totals.result(),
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

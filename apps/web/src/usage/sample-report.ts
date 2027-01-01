import { resolveModels, type ModelAlias, type PriceRow } from "@whaleshark/protocol";
import { type SessionSource, type SourceState, ok } from "../sessions";
import { counts, tokens, type Figures, type Row } from "./report";

function empty(): Figures {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    turns: 0,
    reportedCostMicros: 0,
    estimatedCostMicros: 0,
    unpricedTokens: 0,
    cacheSavingsMicros: 0,
    cacheHitRate: null,
    priced: "unpriced",
  };
}

export function sampleReport(
  sample: Pick<SourceState, "projects" | "sessions">,
  prices: () => PriceRow[],
  aliases: () => ModelAlias[] = () => [],
): SessionSource["usageReport"] {
  const now = new Date();
  const turns = sample.sessions.slice(0, 21).map((session, index, sessions) => {
    const day = new Date(now);
    day.setDate(day.getDate() - Math.floor((index * 7) / sessions.length));
    const kind = index % 3;
    return {
      session,
      at: day.getTime(),
      agent: ["sample-ready", "sample-careful", "sample-unknown"][kind]!,
      model: ["Atlas", "Reef", "Deep"][kind]!,
      kind,
    };
  });
  return async ({ since, until, project, agent: filterAgent, buckets, by, offset = 0 }) => {
    const overrides = prices();
    const resolve = resolveModels(aliases());
    const totals = empty();
    const groups = new Map<string, Row>();
    const sessions = new Set<string>();
    const trend = new Map<string, [number, number][]>();
    const estimates = new Map<Figures, Map<string, bigint>>();
    for (const turn of turns) {
      const { session, at, agent, kind } = turn;
      const model = resolve(agent, turn.model)!;
      if (
        (filterAgent && agent !== filterAgent) ||
        at < since ||
        at >= until ||
        (project !== undefined && project !== session.project)
      )
        continue;
      sessions.add(session.id);
      const key =
        by === "model" ? agent + ":" + model : by === "project" ? session.project : session.id;
      const identity =
        by === "model"
          ? { agent, model }
          : by === "project"
            ? { project: key, name: sample.projects.find((p) => p.id === key)?.name ?? key }
            : { session: key, title: session.title, agent };
      const row: Row = groups.get(key) ?? { ...empty(), ...identity };
      groups.set(key, row);
      const matches = overrides.filter((p) => p.model.toLowerCase() === model.toLowerCase());
      const price =
        matches.find((p) => p.agent === agent) ??
        matches.find((p) => p.agent === null) ??
        (kind === 1 ? { input: 3, output: 12, cacheRead: 0.3, cacheWrite: 4 } : null);
      if (kind !== 0 && price && "agent" in price && "model" in row) row.customPrice = true;
      const usage = { input: 80000, output: 12000, cacheRead: 40000, cacheWrite: 2000 };
      const priced = kind === 0 ? "reported" : price ? "estimated" : "unpriced";
      if (buckets?.length) {
        const line = trend.get(agent) ?? buckets.map((): [number, number] => [0, 0]);
        const point = line[buckets.findLastIndex((start) => start <= at)];
        if (point) {
          point[0] += Number(tokens({ ...empty(), ...usage }));
          point[1] +=
            kind === 0
              ? 570000
              : price
                ? Math.round(counts.reduce((sum, k) => sum + usage[k] * price[k], 0))
                : 0;
        }
        trend.set(agent, line);
      }
      for (const target of [totals, row]) {
        for (const field of counts) target[field] = Number(target[field]) + usage[field];
        target.cacheHitRate = 1 / 3;
        if (price && price.input > price.cacheRead)
          target.cacheSavingsMicros =
            Number(target.cacheSavingsMicros) +
            Math.round(usage.cacheRead * (price.input - price.cacheRead));
        if (kind === 0) target.reportedCostMicros = Number(target.reportedCostMicros) + 570000;
        else if (price) {
          const products = estimates.get(target) ?? new Map<string, bigint>();
          const pair = JSON.stringify([agent, model]);
          const product = counts.reduce(
            (sum, k) => sum + BigInt(usage[k]) * BigInt(price[k].toFixed(6).replace(".", "")),
            0n,
          );
          products.set(pair, (products.get(pair) ?? 0n) + product);
          estimates.set(target, products);
        } else
          target.unpricedTokens =
            Number(target.unpricedTokens) + Number(tokens({ ...empty(), ...usage }));
        target.priced = target.turns && target.priced !== priced ? "mixed" : priced;
        target.turns++;
      }
    }
    for (const [target, products] of estimates) {
      let micros = 0n;
      for (const product of products.values()) micros += (product + 500000n) / 1000000n;
      target.estimatedCostMicros = Number(micros);
    }
    const rows = [...groups.values()].sort((a, b) => Number(tokens(b) - tokens(a)));
    return ok({
      rows: rows.slice(offset, offset + 200),
      totals,
      sessions: sessions.size,
      ...(buckets && { trend: Array.from(trend, ([agent, values]) => ({ agent, values })) }),
      next: null,
      pricesAsOf: "2026-10-01",
      overridden: overrides.length,
    });
  };
}

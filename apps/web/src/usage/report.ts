import type { Params, Result } from "@whaleshark/protocol";

export type Query = Params<"usage.report">;
export type Report = Result<"usage.report">;
export type Figures = Report["totals"];
export type Row = Report["rows"][number];
export const counts = ["input", "output", "cacheRead", "cacheWrite"] as const;
const amounts = [...counts, "reportedCostMicros", "estimatedCostMicros", "unpricedTokens"] as const;
const bounded = [...amounts, "cacheSavingsMicros"] as const;

export function interval(days: number, now = Date.now()) {
  const first = new Date(now);
  first.setDate(first.getDate() - days + 1);
  return { since: first.setHours(0, 0, 0, 0), until: now + 1 };
}

export function readable(report: Report, by: Query["by"]) {
  return (
    report.rows.every((row) => by in row) &&
    [report.totals, ...report.rows].every(
      (row) =>
        Object.values(row.speed ?? {}).every((v) => typeof v !== "string" || v.length <= 64) &&
        bounded.every((key) => {
          const value = row[key];
          return typeof value !== "string" || value.length <= 64;
        }),
    )
  );
}

export function tokens(row: Pick<Figures, (typeof counts)[number]>) {
  return counts.reduce((total, key) => total + BigInt(row[key]), 0n);
}

export function dollars(micros: bigint) {
  if (micros > 0n && micros < 10000n) return "< $0.01";
  const cents = (micros + 5000n) / 10000n;
  return (
    "$" + (cents / 100n).toLocaleString("en-GB") + "." + (cents % 100n).toString().padStart(2, "0")
  );
}

export function cost(row: Figures) {
  if (row.priced === "unpriced") return "Unpriced";
  const reported = BigInt(row.reportedCostMicros),
    estimated = BigInt(row.estimatedCostMicros);
  const total = dollars(reported + estimated);
  if (row.priced === "mixed")
    return `Mixed ${total} (Reported ${dollars(reported)}, Est. ${dollars(estimated)})`;
  return (row.priced === "reported" ? "Reported " : "Est. ") + total;
}

const standardOnly = new WeakSet<Figures>();

export function knownSpeeds(report: Report) {
  for (const row of [report.totals, ...report.rows]) if (!row.speed) standardOnly.add(row);
}

export function combine(rows: Figures[]) {
  const first = rows[0]!;
  if (rows.length === 1) return first;
  const total = { ...first, turns: rows.reduce((sum, row) => sum + row.turns, 0) };
  for (const key of amounts)
    total[key] = rows.reduce((sum, row) => sum + BigInt(row[key]), 0n).toString();
  const active = rows.filter((row) => row.turns > 0);
  const priced = active[0]?.priced ?? "unpriced";
  total.priced = active.every((row) => row.priced === priced) ? priced : "mixed";
  if (rows.every((row) => row.cacheSavingsMicros !== undefined))
    total.cacheSavingsMicros = rows
      .reduce((sum, row) => sum + BigInt(row.cacheSavingsMicros ?? 0), 0n)
      .toString();
  else delete total.cacheSavingsMicros;
  if (rows.some((row) => row.speed)) {
    const extra = rows.flatMap((row) =>
      row.speed?.extraCostMicros == null ? [] : [BigInt(row.speed.extraCostMicros)],
    );
    total.speed = {
      standardCostMicros: rows
        .reduce(
          (sum, row) =>
            sum +
            (row.speed
              ? BigInt(row.speed.standardCostMicros)
              : BigInt(row.reportedCostMicros) + BigInt(row.estimatedCostMicros)),
          0n,
        )
        .toString(),
      fastCostMicros: rows
        .reduce((sum, row) => sum + BigInt(row.speed?.fastCostMicros ?? 0), 0n)
        .toString(),
      extraCostMicros: extra.length ? extra.reduce((a, b) => a + b).toString() : null,
      partial: active.some((row) => row.speed?.partial ?? !standardOnly.has(row)),
    };
  }
  const read = BigInt(total.cacheRead);
  const denominator = read + BigInt(total.input);
  total.cacheHitRate =
    denominator === 0n ? null : Number((read * 10000n + denominator / 2n) / denominator) / 10000;
  return total;
}

/** A project's name in the usage breakdown, marked when the project was removed. */
export function projectLabel(row: { name: string; removed?: true }): string {
  return row.removed ? `${row.name} (removed)` : row.name;
}

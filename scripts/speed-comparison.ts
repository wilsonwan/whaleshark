import { took } from "../packages/protocol/src/index.ts";

/** The times of one run of the scenario, in milliseconds, by what was timed. */
export type Times = Readonly<Record<string, number>>;

/** One run of each version, right after each other. */
export interface Pair {
  before: Times;
  now: Times;
}

/** How often chance alone may make one or more of the times of a comparison look different. */
export const mostChance = 0.05;

export function median(values: readonly number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/**
 * How likely chance alone makes pairs differ at least this much to one side or the other: the
 * exact Wilcoxon signed-rank test. Equal pairs are left out, and ties share their rank.
 */
export function chanceOf(differences: readonly number[]): number {
  const sizes = differences
    .filter((difference) => difference !== 0)
    .toSorted((a, b) => Math.abs(a) - Math.abs(b));
  const doubledRanks = sizes.map((size) => {
    const first = sizes.findIndex((other) => Math.abs(other) === Math.abs(size));
    const last = sizes.findLastIndex((other) => Math.abs(other) === Math.abs(size));
    return first + last + 2;
  });
  let ways = new Map([[0, 1]]);
  for (const rank of doubledRanks) {
    const next = new Map(ways);
    for (const [sum, count] of ways) next.set(sum + rank, (next.get(sum + rank) ?? 0) + count);
    ways = next;
  }
  const total = doubledRanks.reduce((sum, rank) => sum + rank, 0);
  const above = doubledRanks.reduce((sum, rank, index) => sum + (sizes[index]! > 0 ? rank : 0), 0);
  const extreme = Math.min(above, total - above);
  let asExtreme = 0;
  for (const [sum, count] of ways) if (sum <= extreme) asExtreme += count;
  return Math.min(1, (2 * asExtreme) / 2 ** sizes.length);
}

/** Holm's correction, for several questions asked at once. */
export function corrected(chances: readonly number[]): number[] {
  const result = chances.map(() => 1);
  let highest = 0;
  const order = chances.map((_, index) => index).sort((a, b) => chances[a]! - chances[b]!);
  for (const [place, index] of order.entries()) {
    highest = Math.max(highest, Math.min(1, chances[index]! * (chances.length - place)));
    result[index] = highest;
  }
  return result;
}

/** The fewest pairs with which a difference in one of `times` can be told from chance. */
export function fewestPairs(times: number): number {
  return Math.ceil(Math.log2((2 * times) / mostChance));
}

export interface Difference {
  name: string;
  before: number;
  now: number;
  /** The middle of the pairs' ratios: 1.1 is a tenth longer than before. */
  ratio: number;
  verdict: "slower" | "faster" | "same" | "too few";
}

export function compare(pairs: readonly Pair[]): Difference[] {
  const [first] = pairs;
  if (!first) return [];
  const names = Object.keys(first.now).filter((name) =>
    pairs.every(({ before, now }) => name in before && name in now),
  );
  const isEnough = pairs.length >= fewestPairs(names.length);
  const chances = corrected(
    names.map((name) =>
      chanceOf(pairs.map(({ before, now }) => Math.log(now[name]! / before[name]!))),
    ),
  );
  return names.map((name, index) => {
    const ratio = median(pairs.map(({ before, now }) => now[name]! / before[name]!));
    const isDifferent = chances[index]! <= mostChance && ratio !== 1;
    return {
      name,
      before: median(pairs.map(({ before }) => before[name]!)),
      now: median(pairs.map(({ now }) => now[name]!)),
      ratio,
      verdict: !isEnough ? "too few" : !isDifferent ? "same" : ratio > 1 ? "slower" : "faster",
    };
  });
}

export function lined(rows: readonly (readonly string[])[]): string[] {
  const widths = rows[0]!.map((_, column) => Math.max(...rows.map((row) => row[column]!.length)));
  return rows.map((row) =>
    row
      .map((cell, column) =>
        column === 0 ? cell.padEnd(widths[0]!) : cell.padStart(widths[column]!),
      )
      .join("  "),
  );
}

const precise = (ms: number) => (ms < 100 ? `${ms.toFixed(1)} ms` : took(ms));

export const runs = (count: number) => (count === 1 ? "1 run" : `${count} runs`);

const change = (ratio: number) => {
  const percent = Math.round((ratio - 1) * 100);
  return `${percent > 0 ? "+" : ""}${percent}%`;
};

const verdicts: Record<Difference["verdict"], string> = {
  slower: "SLOWER",
  faster: "FASTER",
  same: "no clear difference",
  "too few": "too few repeats to tell",
};

export function comparisonText(pairs: readonly Pair[], before: string): string {
  const differences = compare(pairs);
  const clear = differences.filter(({ verdict }) => verdict === "slower" || verdict === "faster");
  const isEnough = pairs.length >= fewestPairs(differences.length);
  return [
    ...lined([
      ["", before, "this checkout", "change", ""],
      ...differences.map(({ name, before, now, ratio, verdict }) => [
        name,
        precise(before),
        precise(now),
        change(ratio),
        verdicts[verdict],
      ]),
    ]),
    "",
    `The middle of ${runs(pairs.length)} of each version, taken in turns.`,
    !isEnough
      ? `Telling a difference from chance takes --repeats ${fewestPairs(differences.length)} or more.`
      : clear.length > 0
        ? "SLOWER and FASTER are larger than chance. How much is in the column before them."
        : "No difference is larger than chance.",
    ...(isEnough ? ["A small one can hide in an unclear line. More --repeats show it."] : []),
  ].join("\n");
}

export function timesText(all: readonly Times[]): string {
  const names = Object.keys(all[0] ?? {});
  return [
    ...lined([
      ["", "usually", "fastest", "slowest"],
      ...names.map((name) => {
        const values = all.map((times) => times[name]!);
        return [
          name,
          precise(median(values)),
          precise(Math.min(...values)),
          precise(Math.max(...values)),
        ];
      }),
    ]),
    "",
    `From ${runs(all.length)} of this checkout.`,
  ].join("\n");
}

import { z } from "zod";
import type { AdapterOpenOptions, UsageEvent, UsageSoFar } from "./adapter.ts";
import { dollarMicros } from "./claude-code-usage.ts";
import type { Fields } from "./pi-rpc.ts";

const count = z.int().nonnegative();
const stats = z.object({
  tokens: z.object({ input: count, output: count, cacheRead: count, cacheWrite: count }),
  cost: z.number().nonnegative().optional(),
});
const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: null };
const maxCost = 1_000_000_000_000n;

type PiTotals = UsageSoFar & { pendingModel?: string | null };

function combined(previous: string | null | undefined, model: string | null) {
  return previous === undefined || previous === model ? model : null;
}

export class PiUsage {
  #saved: PiTotals;
  #previous: UsageSoFar["models"][number];
  #model?: string | null;
  #rows: UsageEvent[] = [];
  #changed = false;
  #unknown = false;

  constructor(previous?: PiTotals) {
    this.#previous = previous?.models.find((row) => row.key === "session") ?? {
      ...zero,
      key: "session",
      cost: "0",
    };
    this.#saved = previous ?? { models: [this.#previous], cost: "0" };
    this.#model = previous?.pendingModel;
  }

  /** Starts from the totals Pi gives for an existing conversation before its first prompt. */
  inherit(data: unknown): boolean {
    const parsed = stats.safeParse(data);
    this.#unknown = !parsed.success;
    if (!parsed.success) return false;
    const cost = parsed.data.cost === undefined ? null : String(parsed.data.cost);
    this.#previous = { key: "session", ...parsed.data.tokens, reasoning: null, cost };
    this.#saved = { models: [this.#previous], cost: cost ?? "0" };
    this.#model = undefined;
    return true;
  }

  saveBaseline(report: AdapterOpenOptions["report"]) {
    report({
      type: "usage",
      model: null,
      ...zero,
      cost: null,
      totalsOnly: true,
      totals: this.#saved,
    });
  }

  started(model: string | null, report: AdapterOpenOptions["report"]) {
    if (this.#unknown) return;
    const pendingModel = combined(this.#saved.pendingModel, model);
    if (pendingModel === this.#saved.pendingModel) return;
    this.#saved = { ...this.#saved, pendingModel };
    this.saveBaseline(report);
  }

  requested(model: string | null) {
    this.#model = combined(this.#model, model);
  }

  read(data: Fields, drop: AdapterOpenOptions["drop"]) {
    if (data.tokens === undefined && data.cost === undefined && "contextUsage" in data) return;
    const parsed = stats.safeParse(data);
    if (!parsed.success) return drop("invalid Pi usage");
    if (this.#unknown) {
      this.#changed = this.inherit(data);
      return;
    }
    const { tokens, cost } = parsed.data;
    const before = this.#previous;
    const input = tokens.input - before.input;
    const output = tokens.output - before.output;
    const cacheRead = tokens.cacheRead - before.cacheRead;
    const cacheWrite = tokens.cacheWrite - before.cacheWrite;
    if (input < 0 || output < 0 || cacheRead < 0 || cacheWrite < 0)
      return drop("Pi token totals went backwards");

    const previousCost = before.cost === null ? null : Number(before.cost);
    if (previousCost && !cost && !Object.values(tokens).some(Boolean))
      return drop("Pi reset its usage totals");
    const micros =
      cost === undefined || previousCost === null || cost < previousCost
        ? null
        : dollarMicros(cost) - dollarMicros(previousCost);
    if (micros !== null && micros > maxCost) return drop("Pi cost outside the allowed range");
    if (input || output || cacheRead || cacheWrite || micros) {
      let model = this.#model ?? null;
      let row = this.#rows.find((entry) => entry.model === model);
      if (!row && this.#rows.length === 32) {
        model = null;
        row = this.#rows.find((entry) => entry.model === null) ?? this.#rows.at(-1);
      }
      const sum = micros === null || row?.cost === null ? null : micros + BigInt(row?.cost ?? 0);
      if (sum !== null && sum > maxCost) return drop("Pi cost outside the allowed range");
      if (!row) {
        row = { type: "usage", model, ...zero, cost: null };
        this.#rows.push(row);
      }
      row.model = model;
      row.input += input;
      row.output += output;
      row.cacheRead += cacheRead;
      row.cacheWrite += cacheWrite;
      row.cost = sum === null ? null : Number(sum);
      this.#changed = true;
    }
    const dollars = cost === undefined ? null : String(cost);
    if (dollars !== before.cost) this.#changed = true;
    this.#previous = { key: "session", ...tokens, reasoning: null, cost: dollars };
    this.#model = undefined;
  }

  finish(report: AdapterOpenOptions["report"], unfinished?: string | null) {
    if (this.#unknown) return;
    if (unfinished !== undefined) this.requested(unfinished);
    if (!this.#changed && this.#saved.pendingModel === this.#model) return;
    this.#saved = { models: [this.#previous], cost: this.#previous.cost ?? "0" };
    if (this.#model !== undefined) this.#saved.pendingModel = this.#model;
    if (!this.#rows.length) this.saveBaseline(report);
    for (const [index, row] of this.#rows.entries())
      report(
        index + 1 === this.#rows.length ? { ...row, totals: this.#saved } : { ...row, more: true },
      );
    this.#rows = [];
    this.#changed = false;
  }
}

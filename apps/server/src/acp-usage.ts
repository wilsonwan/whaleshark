import { hash } from "node:crypto";
import { modelIdSchema } from "@whaleshark/protocol";
import type { AdapterOpenOptions, Usage, UsageEvent, UsageSoFar } from "./adapter.ts";
import type { AcpHooks } from "./acp-hooks.ts";
import { dollarMicros } from "./claude-code-usage.ts";
import { isObject } from "./acp-updates.ts";

const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: null };
const maxCost = 1_000_000_000_000n;
const keyFor = (id: string) => hash("sha256", id, "hex");

export class AcpUsage {
  readonly #key: string;
  readonly #report: AdapterOpenOptions["report"];
  readonly #drop: AdapterOpenOptions["drop"];
  readonly #promptUsage: AcpHooks["promptUsage"];
  #snapshot?: Omit<Usage<number>, "cost">;
  #highestCost?: number;
  #hasBaseline: boolean;
  #currencyDropped = false;
  #turn?: {
    model: string | null;
    measured: boolean;
    mixed: boolean;
    latest?: number;
    result?: unknown;
    rows: Map<string | null, number>;
  };

  constructor(
    id: string,
    open: Pick<AdapterOpenOptions, "reference" | "usageSoFar" | "report" | "drop">,
    promptUsage?: AcpHooks["promptUsage"],
  ) {
    this.#promptUsage = promptUsage;
    this.#key = keyFor(id);
    this.#report = open.report;
    this.#drop = open.drop;
    this.#hasBaseline = open.reference === undefined;
    if (open.reference !== id) return;
    const saved = open.usageSoFar;
    const row = saved?.models.find((entry) => entry.key === this.#key);
    if (!row || !saved) return;
    const high = Number(saved.cost);
    if (!Number.isFinite(high) || high < 0 || String(high) !== saved.cost) return;
    if (promptUsage) {
      const { input, output, cacheRead, cacheWrite, reasoning } = row;
      if (
        ![input, output, cacheRead, cacheWrite, reasoning].every(
          (value) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0,
        ) ||
        reasoning === null ||
        reasoning > output ||
        !Number.isSafeInteger(input + output + cacheRead + cacheWrite)
      )
        return;
      this.#snapshot = { input, output, cacheRead, cacheWrite, reasoning };
    }
    this.#highestCost = high;
    this.#hasBaseline = row.cost === saved.cost;
  }

  #model(id?: string) {
    if (id === undefined) return null;
    const result = modelIdSchema.safeParse(id);
    if (result.success) return result.data;
    this.#drop("invalid ACP usage model");
    return null;
  }

  #totals(known: boolean): UsageSoFar {
    const cost = String(this.#highestCost ?? 0);
    return {
      cost,
      models: [{ ...zero, ...this.#snapshot, key: this.#key, cost: known ? cost : null }],
    };
  }

  #baseline(totals: UsageSoFar) {
    this.#report({ type: "usage", model: null, ...zero, cost: null, totalsOnly: true, totals });
  }

  start(id?: string) {
    if (this.#hasBaseline && (this.#snapshot || this.#highestCost !== undefined))
      this.#baseline(this.#totals(false));
    this.#turn = {
      model: this.#model(id),
      measured: false,
      mixed: false,
      rows: new Map(),
    };
  }

  change(id?: string) {
    const turn = this.#turn;
    if (!turn) return;
    const model = this.#model(id);
    if (turn.model === model) return;
    turn.mixed = !turn.measured;
    turn.model = model;
    turn.measured = false;
  }

  prompt(result: unknown) {
    if (this.#turn && this.#promptUsage) this.#turn.result = result;
  }

  read(cost: unknown) {
    if (this.#promptUsage) return;
    const turn = this.#turn;
    if (!turn) return;
    if (cost == null) {
      turn.measured = false;
      return;
    }
    if (isObject(cost) && cost.currency !== "USD") {
      turn.measured = false;
      if (!this.#currencyDropped) this.#drop("unsupported ACP cost unit");
      this.#currencyDropped = true;
      return;
    }
    const amount = isObject(cost) ? cost.amount : undefined;
    const previous = turn.latest ?? this.#highestCost ?? 0;
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount < previous) {
      turn.measured = false;
      return this.#drop("invalid ACP cost");
    }
    if (turn.latest === amount) return;
    const delta = dollarMicros(amount) - dollarMicros(previous);
    if (this.#hasBaseline) {
      const { rows } = turn;
      const model = turn.mixed || (rows.size === 32 && !rows.has(turn.model)) ? null : turn.model;
      const fold =
        model === null && rows.size === 32 && !rows.has(null) ? [...rows.keys()].at(-1) : undefined;
      const sum = delta + BigInt(rows.get(fold ?? model) ?? 0);
      if (sum > maxCost) {
        turn.measured = false;
        return this.#drop("ACP cost outside the allowed range");
      }
      if (fold !== undefined) rows.delete(fold);
      rows.set(model, Number(sum));
    }
    turn.latest = amount;
    turn.measured = true;
    turn.mixed = false;
  }

  flush() {
    const turn = this.#turn;
    if (!turn) return;
    this.#turn = undefined;
    if (this.#promptUsage) {
      const next = this.#promptUsage(turn.result, turn.mixed ? null : turn.model);
      const prior = this.#snapshot ?? zero;
      if (next) {
        const input = next.input - prior.input;
        const output = next.output - prior.output;
        const cacheRead = next.cacheRead - prior.cacheRead;
        const cacheWrite = next.cacheWrite - prior.cacheWrite;
        const reasoning = next.reasoning === null ? null : next.reasoning - (prior.reasoning ?? 0);
        if (
          Math.min(input, output, cacheRead, cacheWrite, reasoning ?? 0) >= 0 &&
          (reasoning ?? 0) <= output
        ) {
          const count =
            this.#hasBaseline && (!this.#snapshot || input + output + cacheRead + cacheWrite > 0);
          this.#hasBaseline = true;
          const { model, ...snapshot } = next;
          this.#snapshot = snapshot;
          const totals = this.#totals(true);
          if (!count) return this.#baseline(totals);
          this.#report({
            type: "usage",
            model,
            input,
            output,
            cacheRead,
            cacheWrite,
            reasoning,
            cost: null,
            totals,
          });
          return;
        }
        this.#drop("invalid ACP token delta");
      }
      this.#hasBaseline = false;
      return this.#baseline(this.#totals(false));
    }
    this.#hasBaseline = turn.measured;
    this.#highestCost = turn.latest ?? this.#highestCost;
    const totals = this.#totals(this.#hasBaseline);
    const events: UsageEvent[] = [];
    for (const [model, amount] of turn.rows)
      events.push({ type: "usage", model, ...zero, cost: amount });
    const last = events.pop();
    for (const event of events) this.#report({ ...event, more: true });
    if (last) this.#report({ ...last, totals });
    else this.#baseline(totals);
  }
}

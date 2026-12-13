import { hash } from "node:crypto";
import { modelIdSchema } from "@whaleshark/protocol";
import type { AdapterOpenOptions, UsageEvent, UsageSoFar } from "./adapter.ts";
import { dollarMicros } from "./claude-code-usage.ts";
import { isObject } from "./acp-updates.ts";

const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: null };
const maxCost = 1_000_000_000_000n;
const keyFor = (id: string) => hash("sha256", id, "hex");

export class AcpUsage {
  readonly #key: string;
  readonly #report: AdapterOpenOptions["report"];
  readonly #drop: AdapterOpenOptions["drop"];
  #highestCost?: number;
  #hasBaseline: boolean;
  #currencyDropped = false;
  #turn?: {
    model: string | null;
    measured: boolean;
    mixed: boolean;
    latest?: number;
    rows: Map<string | null, number>;
  };

  constructor(
    id: string,
    open: Pick<AdapterOpenOptions, "reference" | "usageSoFar" | "report" | "drop">,
  ) {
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
    return { cost, models: [{ ...zero, key: this.#key, cost: known ? cost : null }] };
  }

  #baseline(totals: UsageSoFar) {
    this.#report({ type: "usage", model: null, ...zero, cost: null, totalsOnly: true, totals });
  }

  start(id?: string) {
    if (this.#hasBaseline && this.#highestCost !== undefined) this.#baseline(this.#totals(false));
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

  read(cost: unknown) {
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

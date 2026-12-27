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
  readonly #reportsCost: boolean;
  #snapshot?: Omit<Usage<number>, "cost">;
  #highestCost?: number;
  #tokenBaseline: boolean;
  #costBaseline: boolean;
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
    reportsCost = !promptUsage,
  ) {
    this.#promptUsage = promptUsage;
    this.#reportsCost = reportsCost;
    this.#key = keyFor(id);
    this.#report = open.report;
    this.#drop = open.drop;
    this.#costBaseline = this.#tokenBaseline = open.reference === undefined;
    if (open.reference !== id) return;
    const saved = open.usageSoFar;
    const row = saved?.models.find((entry) => entry.key === this.#key);
    if (!row || !saved) return;
    const high = Number(saved.cost);
    if (!Number.isFinite(high) || high < 0 || String(high) !== saved.cost) return;
    if (promptUsage && (!reportsCost || row.reasoning !== null)) {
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
    this.#costBaseline = row.cost === saved.cost;
    this.#tokenBaseline = reportsCost ? !!this.#snapshot : this.#costBaseline;
  }

  #model(id?: string) {
    if (id === undefined) return null;
    const result = modelIdSchema.safeParse(id);
    if (result.success) return result.data;
    this.#drop("invalid ACP usage model");
    return null;
  }

  #totals(costKnown: boolean, tokensKnown = false): UsageSoFar {
    const cost = String(this.#highestCost ?? 0);
    return {
      cost,
      models: [
        {
          ...zero,
          ...(tokensKnown && this.#snapshot),
          key: this.#key,
          cost: costKnown ? cost : null,
        },
      ],
    };
  }

  #baseline(totals: UsageSoFar) {
    this.#report({ type: "usage", model: null, ...zero, cost: null, totalsOnly: true, totals });
  }

  start(id?: string) {
    if (
      (this.#tokenBaseline && this.#snapshot) ||
      (this.#costBaseline && this.#highestCost !== undefined)
    )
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
    if (!this.#reportsCost) return;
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
    if (this.#costBaseline) {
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
    const next = this.#promptUsage?.(turn.result, turn.mixed ? null : turn.model);
    this.#highestCost = turn.latest ?? this.#highestCost;
    this.#costBaseline = turn.measured;
    if (this.#promptUsage) {
      const prior = this.#snapshot ?? zero;
      if (next) {
        const { model, ...snapshot } = next;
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
            this.#tokenBaseline && (!this.#snapshot || input + output + cacheRead + cacheWrite > 0);
          this.#tokenBaseline = true;
          this.#snapshot = snapshot;
          if (!count) return this.#emit(turn.rows);
          const cost = turn.rows.get(model) ?? null;
          turn.rows.delete(model);
          return this.#emit(turn.rows, {
            type: "usage",
            model,
            input,
            output,
            cacheRead,
            cacheWrite,
            reasoning,
            cost,
          });
        }
        this.#drop("invalid ACP token delta");
        if (this.#reportsCost) this.#snapshot = snapshot;
      }
      if (!next) this.#snapshot = undefined;
      this.#tokenBaseline = this.#reportsCost && !!next;
    }
    this.#emit(turn.rows);
  }

  #emit(rows: Map<string | null, number>, tokens?: UsageEvent) {
    const totals = this.#totals(
      this.#reportsCost ? this.#costBaseline : this.#tokenBaseline,
      this.#tokenBaseline,
    );
    const events: UsageEvent[] = [];
    for (const [model, amount] of rows)
      events.push({ type: "usage", model, ...zero, cost: amount });
    const last = tokens ?? events.pop();
    for (const event of events) this.#report({ ...event, more: true });
    if (last) this.#report({ ...last, totals });
    else this.#baseline(totals);
  }
}

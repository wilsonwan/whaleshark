import { hash } from "node:crypto";
import { modelIdSchema } from "@whaleshark/protocol";
import type { AdapterOpenOptions, UsageEvent, UsageSoFar } from "./adapter.ts";
import type { AcpHooks } from "./acp-hooks.ts";
import {
  accountCalls,
  addTokens,
  cumulativeDifference,
  difference,
  modelTotals,
  readCumulative,
  recordCall,
  splitDelta,
  total,
  validCounts,
  withCallDetails,
  withModelDetails,
  withPriorCache,
  withPromptDetails,
  type Counts,
  type Cumulative,
  type TokenCalls,
  type TokenRow,
} from "./acp-tokens.ts";
import { dollarMicros } from "./claude-code-usage.ts";
import { isObject, type Fields } from "./acp-updates.ts";

const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: null };
const maxCost = 1_000_000_000_000n;
const keyFor = (id: string) => hash("sha256", id, "hex");
type AcpTotals = UsageSoFar & {
  cumulativeUsage?: true;
  countedCalls?: Counts;
  runningTotal?: number;
};

function usageEvent(
  { readReported: _read, writeReported: _write, ...row }: TokenRow,
  cost: number | null,
): UsageEvent {
  return { type: "usage", ...row, cost };
}

export class AcpUsage {
  readonly #key: string;
  readonly #report: (event: UsageEvent) => void;
  readonly #drop: AdapterOpenOptions["drop"];
  readonly #promptUsage: AcpHooks["promptUsage"];
  readonly #reportsCost: boolean;
  #snapshot?: Counts;
  #runningTotal?: number;
  #countedCalls?: Counts;
  #pendingSplit?: TokenCalls["unsplit"];
  readonly #awaitingCalls: TokenRow[] = [];
  #byModel?: Map<string, Counts>;
  #highestCost?: number;
  #tokenBaseline: boolean;
  #costBaseline: boolean;
  #tokenGap?: { snapshot?: Counts };
  #costGap = false;
  #late = false;
  #costReported = false;
  readonly #unpricedModels = new Set<string | null>();
  #currencyDropped = false;
  #turn?: TokenCalls & {
    model: string | null;
    measured: boolean;
    mixed: boolean;
    latest?: number;
    result?: unknown;
    cumulative?: Cumulative;
    partial?: Fields;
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
    this.#report = (event) => open.report(this.#late ? { ...event, late: true } : event);
    this.#drop = open.drop;
    this.#costBaseline = this.#tokenBaseline = open.reference === undefined;
    if (open.reference !== id) return;
    const saved: AcpTotals | undefined = open.usageSoFar;
    const row = saved?.models.find((entry) => entry.key === this.#key);
    if (!row || !saved) return;
    const high = Number(saved.cost);
    if (!Number.isFinite(high) || high < 0 || String(high) !== saved.cost) return;
    if (promptUsage && (saved.cumulativeUsage || !reportsCost || row.reasoning !== null)) {
      const { input, output, cacheRead, cacheWrite, reasoning } = row;
      if ((reasoning === null && !saved.cumulativeUsage) || !validCounts(row)) return;
      this.#snapshot = { input, output, cacheRead, cacheWrite, reasoning };
      if (saved.cumulativeUsage) {
        const amount = saved.runningTotal;
        if (amount !== undefined && Number.isSafeInteger(amount) && amount >= 0)
          this.#runningTotal = amount;
        if (saved.countedCalls && validCounts(saved.countedCalls))
          this.#countedCalls = saved.countedCalls;
        this.#byModel = new Map();
        for (const entry of saved.models)
          if (entry !== row && validCounts(entry)) this.#byModel.set(entry.key, entry);
      }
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

  #totals(costKnown: boolean, tokensKnown = false): AcpTotals {
    const cost = String(this.#highestCost ?? 0);
    const breakdown = tokensKnown && this.#byModel;
    return {
      cost,
      ...(breakdown && { cumulativeUsage: true }),
      ...(breakdown && this.#runningTotal !== undefined && { runningTotal: this.#runningTotal }),
      ...(breakdown && this.#countedCalls && { countedCalls: this.#countedCalls }),
      models: [
        {
          ...zero,
          ...(tokensKnown && this.#snapshot),
          key: this.#key,
          cost: costKnown ? cost : null,
        },
        ...(breakdown ? [...breakdown].map(([key, row]) => ({ ...row, key, cost: null })) : []),
      ],
    };
  }

  #baseline(totals: UsageSoFar) {
    this.#report({ type: "usage", model: null, ...zero, cost: null, totalsOnly: true, totals });
  }

  start(id?: string) {
    this.#late = false;
    this.#awaitingCalls.length = 0;
    this.#tokenGap = undefined;
    this.#costReported = false;
    this.#unpricedModels.clear();
    if (
      (this.#tokenBaseline && this.#snapshot) ||
      (this.#costBaseline && this.#highestCost !== undefined)
    )
      this.#baseline(this.#totals(false));
    this.#begin(this.#model(id), false);
  }

  #begin(model: string | null, measured: boolean) {
    this.#turn = {
      model,
      measured,
      latest: measured ? this.#highestCost : undefined,
      mixed: false,
      calls: [],
      unsplit: this.#late ? this.#pendingSplit : undefined,
      rows: new Map(),
    };
  }

  get acceptsCalls() {
    return !!this.#promptUsage;
  }

  update(update: Fields, active: boolean) {
    const call = update.sessionUpdate === "token_usage";
    const tokens = call || update.cumulativeUsage !== undefined;
    const cost = this.#reportsCost && update.cost != null;
    if (!active && (!this.#promptUsage || (!tokens && !cost))) return;
    if (!this.#turn) {
      this.#late = true;
      this.#begin(null, this.#costBaseline);
      if (tokens && this.#tokenGap) {
        this.#tokenBaseline = true;
        this.#snapshot = this.#tokenGap.snapshot;
        this.#tokenGap = undefined;
      }
      if (cost && this.#costGap) this.#costBaseline = true;
    }
    if (call) this.modelCall(update.model, update.usage);
    else {
      this.read(update.cost);
      this.cumulative(update.cumulativeUsage);
    }
    if (this.#late) this.flush();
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

  modelCall(model: unknown, usage: unknown) {
    if (this.#promptUsage && this.#turn && !recordCall(this.#turn, model, usage))
      this.#drop("unusable ACP token usage");
  }

  #clearCounts() {
    this.#snapshot = undefined;
    this.#awaitingCalls.length = 0;
    this.#runningTotal = undefined;
    this.#countedCalls = undefined;
    this.#byModel = undefined;
  }

  cumulative(value: unknown) {
    if (!this.#promptUsage || !this.#turn || value === undefined) return;
    if (value === null) {
      this.#turn.cumulative = undefined;
      this.#turn.partial = undefined;
      this.#clearCounts();
      this.#tokenBaseline = false;
      return;
    }
    const next = readCumulative(value);
    if (!next) return this.#drop("unusable ACP cumulative usage");
    const amount = "total" in next ? next.total : total(next.counts);
    // A drop between ACP running totals signals a reset, even if a prompt reply ran ahead.
    if (amount < (this.#runningTotal ?? total(this.#snapshot ?? zero))) {
      this.#clearCounts();
      this.#turn.cumulative = undefined;
      this.#tokenBaseline = true;
    }
    this.#runningTotal = amount;
    this.#turn.partial = undefined;
    if (amount < total(this.#snapshot ?? zero)) return;
    if ("counts" in next) this.#turn.cumulative = withPriorCache(next, this.#byModel);
    else this.#turn.partial = next.partial;
  }

  read(cost: unknown) {
    if (!this.#reportsCost) return;
    const turn = this.#turn;
    if (!turn) return;
    if (cost == null) {
      if (!this.#promptUsage) turn.measured = false;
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
    if (!this.#late) this.#costGap = this.#costBaseline && turn.latest === undefined;
    this.#highestCost = turn.latest ?? this.#highestCost;
    this.#costBaseline = turn.measured;
    const model = turn.mixed ? null : turn.model;
    const { calls, partial, rows } = turn;
    if (this.#late && calls[0] && this.#matchReportedCall(calls[0])) return;
    if (this.#runningTotal !== undefined || calls.length || turn.unsplit) {
      this.#byModel ??= new Map();
      if (this.#tokenBaseline) this.#snapshot ??= { ...zero, reasoning: 0 };
    }
    let next = this.#late ? undefined : this.#promptUsage?.(turn.result, model);
    let { cumulative } = turn;
    if (next && partial?.totalTokens === total(next)) {
      const filled = readCumulative({ ...partial, outputTokens: next.output });
      if (filled && "counts" in filled && filled.models.length)
        cumulative = withPriorCache(filled, this.#byModel);
    }
    if (next && !cumulative && this.#byModel && this.#snapshot) {
      const change = cumulativeDifference(next, this.#snapshot);
      if (!change || !total(change)) next = undefined;
    }
    this.#pendingSplit = next || cumulative ? undefined : turn.unsplit;
    if (cumulative && !next)
      return this.#emit(rows, this.#cumulativeDelta(cumulative, model, turn));
    if (next) {
      const { model, readReported = true, writeReported = true, ...counts } = next;
      const reply = { counts, models: [], readReported, writeReported };
      if (this.#byModel) {
        const reading = cumulative ? withPromptDetails(cumulative, reply) : reply;
        return this.#emit(rows, this.#cumulativeDelta(reading, model, turn));
      }
      const snapshot = withCallDetails(reply, [], this.#snapshot);
      snapshot.reasoning ??= 0;
      const delta = difference(snapshot, this.#snapshot);
      const count = this.#tokenBaseline && (!this.#snapshot || (delta && total(delta) > 0));
      this.#tokenBaseline = !!delta || this.#reportsCost;
      if (this.#tokenBaseline) this.#snapshot = snapshot;
      if (!delta) this.#drop("invalid ACP token delta");
      else if (count) {
        this.#awaitingCalls.push({ model: null, ...delta });
        calls.push({ model, ...delta });
      }
    } else if (calls.length && this.#tokenBaseline) {
      this.#countCalls(calls);
    } else if (this.#promptUsage && !this.#byModel && !this.#late) {
      if (this.#tokenBaseline) this.#tokenGap = { snapshot: this.#snapshot };
      this.#tokenBaseline = false;
      this.#clearCounts();
    }
    this.#emit(rows, calls);
  }

  #matchReportedCall(call: TokenRow) {
    for (const row of this.#awaitingCalls) {
      if (row.model && call.model && row.model !== call.model) continue;
      const left = cumulativeDifference(row, call);
      if (!left) continue;
      Object.assign(row, left);
      return true;
    }
    return false;
  }

  #coversCalls(reading: Counts, calls: TokenRow[]) {
    if (!this.#tokenBaseline || (!this.#countedCalls && !calls.length)) return true;
    const increase = total(reading) - total(this.#snapshot ?? zero);
    const pending = total(this.#countedCalls ?? zero);
    return increase - pending >= calls.reduce((sum, call) => sum + total(call), 0);
  }

  #countCalls(calls: TokenRow[], reading?: Counts) {
    this.#byModel ??= new Map();
    this.#countedCalls = accountCalls(calls, this.#byModel, this.#countedCalls);
    if (!this.#countedCalls) {
      this.#tokenBaseline = false;
      this.#clearCounts();
      return this.#drop("invalid ACP token delta");
    }
    if (!reading) return;
    const increase = cumulativeDifference(reading, this.#snapshot);
    if (!increase || !total(increase)) return;
    const pending = cumulativeDifference(this.#countedCalls, increase);
    if (pending) {
      this.#snapshot = reading;
      this.#countedCalls = pending;
    }
  }

  #cumulativeDelta(current: Cumulative, model: string | null, { calls, unsplit }: TokenCalls) {
    const { models } = current;
    const prior = this.#snapshot;
    const previous = this.#byModel;
    const complete = this.#coversCalls(current.counts, calls);
    const detailed = complete ? withModelDetails(calls, models, previous) : [];
    const counts = withCallDetails(current, detailed, prior, this.#countedCalls);
    const known = this.#tokenBaseline;
    const change = cumulativeDifference(counts, prior);
    const delta = change && cumulativeDifference(change, this.#countedCalls);
    const caughtUp = delta && total(delta) === 0;
    if (!complete && !caughtUp) {
      this.#countCalls(calls, counts);
      return calls;
    }
    this.#countedCalls = undefined;
    this.#snapshot = counts;
    this.#tokenBaseline = true;
    const split =
      delta && !caughtUp ? splitDelta(delta, calls, models, previous, detailed) : undefined;
    this.#byModel = modelTotals(counts, models, previous, split?.priced);
    if (!known) return calls;
    if (!delta) {
      this.#drop("invalid ACP token delta");
      return calls;
    }
    if (caughtUp) {
      if (calls.length) this.#countCalls(calls);
      return calls;
    }
    if (!unsplit) {
      if (split) {
        for (const row of split.reported) addTokens(this.#awaitingCalls, row.model, row);
      } else addTokens(this.#awaitingCalls, null, delta);
      for (const call of calls) this.#matchReportedCall(call);
    }
    if (split) return split.priced;
    if (unsplit && !calls.length)
      return [{ model: unsplit.total === total(delta) ? unsplit.model : null, ...delta }];
    const id = models.length || calls.length || model?.toLowerCase() === "auto" ? null : model;
    return [{ model: id, ...delta }];
  }

  #applySessionCost(rows: Map<string | null, number>, tokens: TokenRow[]) {
    const models = this.#unpricedModels;
    for (const row of tokens) if (models.size < 32) models.add(row.model);
    this.#costReported ||= this.#costBaseline && rows.size > 0;
    if (!this.#costReported || !models.size) return;
    if (rows.size === 1) {
      const [cost] = rows.values();
      const [model] = models;
      rows.clear();
      rows.set(models.size === 1 ? model! : null, cost!);
    }
    for (const model of models) if (!rows.has(model)) rows.set(model, 0);
    models.clear();
  }

  #emit(rows: Map<string | null, number>, tokens: TokenRow[]) {
    const totals = this.#totals(
      this.#reportsCost ? this.#costBaseline : this.#tokenBaseline,
      this.#tokenBaseline,
    );
    if (this.#reportsCost) this.#applySessionCost(rows, tokens);
    const events: UsageEvent[] = [];
    for (const [model, amount] of rows)
      if (!tokens.some((row) => row.model === model))
        events.push({ type: "usage", model, ...zero, cost: amount });
    for (const row of tokens) events.push(usageEvent(row, rows.get(row.model) ?? null));
    const last = events.pop();
    for (const event of events) this.#report({ ...event, more: true });
    if (last) this.#report({ ...last, totals });
    else this.#baseline(totals);
  }
}

import { hash } from "node:crypto";
import { z } from "zod";
import type { AdapterEvent, Usage, UsageSoFar } from "./adapter.ts";

// The shortest decimal spelling of a finite SDK number can reach 5e-324 dollars.
const unitsPerMicro = 10n ** 318n;

function units(value: string): bigint {
  const [decimal, exponent = "0"] = value.split("e");
  const [whole, fraction = ""] = decimal.split(".");
  return BigInt(whole + fraction) * 10n ** BigInt(324 + Number(exponent) - fraction.length);
}

function micros(value: bigint): bigint {
  return (value + unitsPerMicro / 2n) / unitsPerMicro;
}

export function dollarMicros(value: number): bigint {
  return micros(units(String(value)));
}

const dollars = z.number().nonnegative().transform(String);
const tokens = z.int().nonnegative();
const usage = z.object({
  inputTokens: tokens,
  outputTokens: tokens,
  cacheReadInputTokens: tokens,
  cacheCreationInputTokens: tokens,
  thinkingTokens: tokens.optional(),
  costUSD: dollars.optional(),
});

type Totals = Usage<number, string>;
type Figures = Usage<number, bigint>;

function difference(value: Totals, before?: Totals): Figures {
  const cost = value.cost === null ? null : units(value.cost);
  if (!before) return { ...value, cost };
  const delta = {
    input: value.input - before.input,
    output: value.output - before.output,
    cacheRead: value.cacheRead - before.cacheRead,
    cacheWrite: value.cacheWrite - before.cacheWrite,
    reasoning: value.reasoning === null ? null : value.reasoning - (before.reasoning ?? 0),
    cost: cost === null ? null : cost - units(before.cost ?? "0"),
  };
  return Object.values(delta).some((n) => n !== null && n < 0) ? { ...value, cost } : delta;
}

type Part = Figures & { model: string | null };

function split(parts: Part[], cost: bigint) {
  const sum = parts.reduce((total, part) => total + (part.cost ?? 0n), 0n);
  const weight = (part: Part) => (sum ? (part.cost ?? 0n) : BigInt(part.output));
  const largest = parts.reduce((a, b) => (weight(b) > weight(a) ? b : a));
  let remainder = cost;
  for (const part of parts) {
    const share = sum ? (cost * weight(part)) / sum : 0n;
    part.cost = share;
    remainder -= share;
  }
  largest.cost = (largest.cost ?? 0n) + remainder;
}

function nonzero(values: Figures | Totals) {
  return !!(
    values.input ||
    values.output ||
    values.cacheRead ||
    values.cacheWrite ||
    values.reasoning ||
    (values.cost && values.cost !== "0")
  );
}

export class ClaudeCodeUsage {
  #previous: UsageSoFar | null;

  constructor(previous: UsageSoFar | null = { cost: "0", models: [] }) {
    this.#previous = previous;
  }

  resetTotals(sink: { report(event: AdapterEvent): void }): void {
    if (this.#previous?.cost === "0" && !this.#previous.models.length) return;
    this.#previous = { cost: "0", models: [] };
    sink.report({
      type: "usage",
      model: null,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: null,
      cost: null,
      totalsOnly: true,
      totals: this.#previous,
    });
  }

  result(
    message: Readonly<Record<string, unknown>>,
    sink: { report(event: AdapterEvent): void; drop(reason: string): void },
    kind: "turn" | "late" | "baseline" = "turn",
  ): void {
    const models = message.modelUsage;
    if (models === undefined && message.total_cost_usd === undefined) return;
    const total = dollars.safeParse(message.total_cost_usd);
    if (!total.success || !models || typeof models !== "object" || Array.isArray(models))
      return sink.drop("invalid Claude Code usage");
    const current: UsageSoFar = { cost: total.data, models: [] };
    const previous = new Map(this.#previous?.models.map((row) => [row.key, row]));
    const parts: Part[] = [];
    let empty = current.cost === "0";
    for (const [model, row] of Object.entries(models)) {
      if (current.models.length >= 1024) return sink.drop("too many Claude Code usage models");
      const parsed = usage.safeParse(row);
      if (!parsed.success) return sink.drop("invalid Claude Code model usage");
      const data = parsed.data;
      const value = {
        input: data.inputTokens,
        output: data.outputTokens,
        cacheRead: data.cacheReadInputTokens,
        cacheWrite: data.cacheCreationInputTokens,
        reasoning: data.thinkingTokens ?? null,
        cost: data.costUSD ?? null,
      };
      const key = hash("sha256", model);
      current.models.push({ key, ...value });
      if (nonzero(value)) empty = false;
      const delta = difference(value, this.#previous ? previous.get(key) : value);
      if ((value.reasoning ?? 0) > value.output || (delta.reasoning ?? 0) > delta.output)
        return sink.drop("invalid Claude Code thinking count");
      if (nonzero(delta)) parts.push({ model, ...delta });
    }
    if (kind === "baseline") {
      this.#previous = current;
      return;
    }
    if (empty) return;
    const now = units(current.cost);
    const before = this.#previous ? units(this.#previous.cost) : now;
    const cost = now < before ? micros(now) : micros(now) - micros(before);
    const totalsOnly = !parts.length && !cost;
    if (!parts.length)
      parts.push({
        model: null,
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        reasoning: null,
        cost: null,
      });
    split(parts, cost);
    if (parts.some((part) => (part.cost ?? 0n) > 1_000_000_000_000n))
      return sink.drop("Claude Code cost outside the allowed range");
    this.#previous = current;
    for (const [index, part] of parts.entries()) {
      sink.report({
        type: "usage",
        ...part,
        cost: Number(part.cost),
        ...(kind === "late" && { late: true }),
        ...(totalsOnly && { totalsOnly: true }),
        ...(index + 1 === parts.length ? { totals: current } : { more: true }),
      });
    }
  }
}

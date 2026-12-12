import { maxModelIdLength } from "@whaleshark/protocol";
import { z } from "zod";
import type { AdapterEvent, Usage, UsageSoFar } from "./adapter.ts";

export function dollarMicros(value: number): bigint {
  const [decimal, exponent = "0"] = String(value).split("e");
  const [whole, fraction = ""] = decimal.split(".");
  const digits = BigInt(whole + fraction);
  const shift = 6 + Number(exponent) - fraction.length;
  if (shift >= 0) return digits * 10n ** BigInt(shift);
  const divisor = 10n ** BigInt(-shift);
  return (digits + divisor / 2n) / divisor;
}

const dollars = z.number().nonnegative().transform(dollarMicros);
const tokens = z
  .int()
  .nonnegative()
  .transform((n) => BigInt(n));
const usage = z.object({
  inputTokens: tokens,
  outputTokens: tokens,
  cacheReadInputTokens: tokens,
  cacheCreationInputTokens: tokens,
  thinkingTokens: tokens.optional(),
  costUSD: dollars.optional(),
});

function difference(
  value: Usage<bigint>,
  before: Usage<bigint> | undefined,
  recordedShares: boolean,
): Usage<bigint> {
  if (!before) return value;
  const delta = {
    input: value.input - before.input,
    output: value.output - before.output,
    cacheRead: value.cacheRead - before.cacheRead,
    cacheWrite: value.cacheWrite - before.cacheWrite,
    reasoning: value.reasoning === null ? null : value.reasoning - (before.reasoning ?? 0n),
    cost: value.cost === null ? null : value.cost - (before.cost ?? 0n),
  };
  if (recordedShares && delta.cost !== null && delta.cost < 0n) delta.cost = 0n;
  return Object.values(delta).some((n) => n !== null && n < 0n) ? value : delta;
}

type Part = Usage<bigint> & { model: string | null };

function split(parts: Part[], cost: bigint) {
  const sum = parts.reduce((total, part) => total + (part.cost ?? 0n), 0n);
  const weight = (part: Part) => (sum ? (part.cost ?? 0n) : part.output);
  const largest = parts.reduce((a, b) => (weight(b) > weight(a) ? b : a));
  let remainder = cost;
  for (const part of parts) {
    const share = sum ? (cost * weight(part)) / sum : 0n;
    part.cost = share;
    remainder -= share;
  }
  largest.cost = (largest.cost ?? 0n) + remainder;
}

function nonzero(values: Usage<bigint>) {
  return !!(
    values.input ||
    values.output ||
    values.cacheRead ||
    values.cacheWrite ||
    values.reasoning ||
    values.cost
  );
}

export class ClaudeCodeUsage {
  #previous: UsageSoFar;
  #recordedShares: boolean;

  constructor(previous?: UsageSoFar) {
    this.#recordedShares = previous !== undefined;
    this.#previous = previous ?? { cost: 0n, models: new Map() };
  }

  result(
    message: Readonly<Record<string, unknown>>,
    sink: { report(event: AdapterEvent): void; drop(reason: string): void },
  ): void {
    const models = message.modelUsage;
    if (models === undefined && message.total_cost_usd === undefined) return;
    const total = dollars.safeParse(message.total_cost_usd);
    if (!total.success || !models || typeof models !== "object" || Array.isArray(models))
      return sink.drop("invalid Claude Code usage");
    const current: UsageSoFar = { cost: total.data, models: new Map() };
    const parts: Part[] = [];
    let empty = current.cost === 0n;
    for (const [model, row] of Object.entries(models)) {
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
      current.models.set(model, value);
      if (nonzero(value)) empty = false;
      const previousId = this.#recordedShares ? model.slice(0, maxModelIdLength) : model;
      const delta = difference(value, this.#previous.models.get(previousId), this.#recordedShares);
      if (nonzero(delta)) parts.push({ model, ...delta });
    }
    if (empty) return;
    const cost =
      current.cost < this.#previous.cost ? current.cost : current.cost - this.#previous.cost;
    if (cost && !parts.length)
      parts.push({
        model: null,
        input: 0n,
        output: 0n,
        cacheRead: 0n,
        cacheWrite: 0n,
        reasoning: null,
        cost: null,
      });
    if (parts.length) split(parts, cost);
    this.#previous = current;
    this.#recordedShares = false;
    for (const part of parts) {
      if ((part.cost ?? 0n) > 1_000_000_000_000n) {
        sink.drop("Claude Code cost outside the allowed range");
        continue;
      }
      sink.report({
        type: "usage",
        model: part.model,
        input: Number(part.input),
        output: Number(part.output),
        cacheRead: Number(part.cacheRead),
        cacheWrite: Number(part.cacheWrite),
        reasoning: part.reasoning === null ? null : Number(part.reasoning),
        cost: Number(part.cost),
      });
    }
  }
}

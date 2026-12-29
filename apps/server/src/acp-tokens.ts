import { hash } from "node:crypto";
import { modelIdSchema } from "@whaleshark/protocol";
import { z } from "zod";
import type { Usage } from "./adapter.ts";
import { isObject } from "./acp-updates.ts";

export type Counts = Omit<Usage<number>, "cost">;
export type TokenRow = Counts & { model: string | null };
export type Cumulative = { counts: Counts; models: TokenRow[] };

const count = z.int().nonnegative();
const usage = z.object({
  totalTokens: count,
  inputTokens: count.nullish(),
  outputTokens: count.nullish(),
  cachedReadTokens: count.nullish(),
  cachedWriteTokens: count.nullish(),
  thoughtTokens: count.nullish(),
});

export function total(value: Counts) {
  return value.input + value.cacheRead + value.cacheWrite + value.output;
}

export function validCounts(value: Counts) {
  const { input, output, cacheRead, cacheWrite, reasoning } = value;
  return (
    [input, output, cacheRead, cacheWrite].every((n) => Number.isSafeInteger(n) && n >= 0) &&
    (reasoning === null ||
      (Number.isSafeInteger(reasoning) && reasoning >= 0 && reasoning <= output)) &&
    Number.isSafeInteger(total(value))
  );
}

function counts(value: unknown): Counts | undefined {
  const data = usage.safeParse(value).data;
  if (!data) return;
  const { totalTokens, inputTokens, outputTokens } = data;
  if (inputTokens == null && outputTokens == null && totalTokens !== 0) return;
  const output = outputTokens ?? totalTokens - (inputTokens ?? 0);
  const cacheRead = data.cachedReadTokens ?? 0;
  const cacheWrite = data.cachedWriteTokens ?? 0;
  const input = (inputTokens ?? totalTokens - output) - cacheRead - cacheWrite;
  const reasoning = data.thoughtTokens ?? null;
  const result = { input, output, cacheRead, cacheWrite, reasoning };
  if (input < 0 || output < (reasoning ?? 0) || total(result) !== totalTokens) return;
  return result;
}

export function difference(next: Counts, prior?: Counts): Counts | undefined {
  if (!prior) return next;
  const input = next.input - prior.input;
  const output = next.output - prior.output;
  const cacheRead = next.cacheRead - prior.cacheRead;
  const cacheWrite = next.cacheWrite - prior.cacheWrite;
  const reasoning =
    next.reasoning === null || prior.reasoning === null ? null : next.reasoning - prior.reasoning;
  if (Math.min(input, output, cacheRead, cacheWrite, reasoning ?? 0) < 0) return;
  if ((reasoning ?? 0) > output) return;
  return { input, output, cacheRead, cacheWrite, reasoning };
}

export function cumulativeDifference(next: Counts, prior?: Counts): Counts | undefined {
  if (!prior) return next;
  const output = next.output - prior.output;
  const input = total(next) - total(prior) - output;
  if (input < 0 || output < 0) return;
  // Cache and thought counts can disappear or return independently of the enclosing totals.
  const read = next.cacheRead - prior.cacheRead;
  const write = next.cacheWrite - prior.cacheWrite;
  const cached = read >= 0 && write >= 0 && read + write <= input;
  const thoughts =
    next.reasoning === null || prior.reasoning === null ? null : next.reasoning - prior.reasoning;
  return {
    input: cached ? input - read - write : input,
    output,
    cacheRead: cached ? read : 0,
    cacheWrite: cached ? write : 0,
    reasoning: thoughts !== null && thoughts >= 0 && thoughts <= output ? thoughts : null,
  };
}

function modelId(value: unknown) {
  const id = modelIdSchema.safeParse(value).data;
  return id && id.toLowerCase() !== "auto" ? id : null;
}

function combine(sum: Counts, part: Counts): boolean {
  if (!Number.isSafeInteger(total(sum) + total(part))) return false;
  sum.input += part.input;
  sum.output += part.output;
  sum.cacheRead += part.cacheRead;
  sum.cacheWrite += part.cacheWrite;
  sum.reasoning =
    sum.reasoning === null || part.reasoning === null ? null : sum.reasoning + part.reasoning;
  return true;
}

export function readCumulative(value: unknown): Cumulative | undefined {
  if (!isObject(value)) return;
  let current = counts(value);
  const result: Cumulative | undefined = current && { counts: current, models: [] };
  if (!Array.isArray(value.models) || !value.models.length || value.models.length > 32)
    return result;
  const models: TokenRow[] = [];
  const sum: Counts = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 };
  for (const entry of value.models as unknown[]) {
    if (!isObject(entry)) return result;
    const model = modelId(entry.model);
    const part = counts(entry.usage);
    if (!model || !part || models.some((row) => row.model === model)) return result;
    if (!combine(sum, part)) return result;
    models.push({ model, ...part });
  }
  if (total(sum) === value.totalTokens) {
    current = counts({
      totalTokens: value.totalTokens,
      inputTokens: value.inputTokens ?? sum.input + sum.cacheRead + sum.cacheWrite,
      outputTokens: value.outputTokens ?? sum.output,
      cachedReadTokens: value.cachedReadTokens ?? sum.cacheRead,
      cachedWriteTokens: value.cachedWriteTokens ?? sum.cacheWrite,
      thoughtTokens: value.thoughtTokens ?? sum.reasoning,
    });
  }
  if (!current) return result;
  const remaining = difference(current, sum);
  if (!remaining) return result;
  if (total(remaining) > 0) {
    if (models.length === 32) return result;
    models.push({ model: null, ...remaining });
  }
  return { counts: current, models };
}

export const modelKey = (model: string | null) => "model/" + hash("sha256", JSON.stringify(model));

export function splitDelta(
  delta: Counts,
  models: TokenRow[],
  previous?: ReadonlyMap<string, Counts>,
): TokenRow[] | undefined {
  if (!models.length) return;
  const rows = [];
  let remaining: Counts | undefined = delta;
  for (const row of models) {
    const change = difference(row, previous?.get(modelKey(row.model)));
    if (!change) return;
    remaining = difference(remaining, change);
    if (!remaining) return;
    if (total(change)) rows.push({ model: row.model, ...change });
  }
  if (total(remaining) === 0) return rows;
}

export function recordCall(rows: TokenRow[], model: unknown, value: unknown): boolean {
  const call = counts(value);
  if (!call) return false;
  let id = modelId(model);
  let row = rows.find((entry) => entry.model === id);
  if (!row && rows.length === 32) {
    id = null;
    row = rows.find((entry) => entry.model === null) ?? rows.at(-1);
  }
  if (!row) rows.push({ model: id, ...call });
  else {
    if (!combine(row, call)) return false;
    row.model = id;
  }
  return true;
}

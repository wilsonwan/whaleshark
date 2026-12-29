import { hash } from "node:crypto";
import { modelIdSchema } from "@whaleshark/protocol";
import { z } from "zod";
import type { Usage } from "./adapter.ts";
import { isObject, type Fields } from "./acp-updates.ts";

export type Counts = Omit<Usage<number>, "cost">;
type TotalOnly = { total: number };
export type TokenRow = Counts & { model: string | null };
export type TokenCalls = {
  calls: TokenRow[];
  unsplit?: TotalOnly & { model: string | null };
};
type CacheFields = {
  readReported: boolean;
  writeReported: boolean;
};
export type Cumulative = CacheFields & { counts: Counts; models: TokenRow[] };
export type PromptUsage = TokenRow & Partial<CacheFields>;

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

function counts(value: unknown): Counts | TotalOnly | undefined {
  const data = usage.safeParse(value).data;
  if (!data) return;
  const { totalTokens, inputTokens, outputTokens } = data;
  const cacheRead = data.cachedReadTokens ?? 0;
  const cacheWrite = data.cachedWriteTokens ?? 0;
  const reasoning = data.thoughtTokens ?? null;
  if (inputTokens == null && outputTokens == null && totalTokens !== 0) {
    if (cacheRead + cacheWrite + (reasoning ?? 0) > totalTokens) return;
    return { total: totalTokens };
  }
  const output = outputTokens ?? totalTokens - (inputTokens ?? 0);
  const input = (inputTokens ?? totalTokens - output) - cacheRead - cacheWrite;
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

const empty: Counts = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 };

export function accountCalls(calls: TokenRow[], byModel: Map<string, Counts>, prior?: Counts) {
  const counted = { ...empty, ...prior };
  for (const call of calls) {
    if (!combine(counted, call)) return;
    const key = modelKey(call.model);
    if (byModel.size >= 32 && !byModel.has(key)) continue;
    const row = { ...empty, ...byModel.get(key) };
    if (!combine(row, call)) return;
    byModel.set(key, row);
  }
  return counted;
}

function cacheFields(value: Fields): CacheFields {
  return {
    readReported: value.cachedReadTokens != null,
    writeReported: value.cachedWriteTokens != null,
  };
}

export function customAcpUsage(result: unknown, model: string | null): PromptUsage | undefined {
  if (!isObject(result) || !isObject(result.usage)) return;
  const value = result.usage;
  if (value.inputTokens == null || value.outputTokens == null) return;
  const row = counts(value);
  if (!row || "total" in row) return;
  return { ...row, model: modelId(model), ...cacheFields(value) };
}

export function readCumulative(value: unknown): Cumulative | TotalOnly | undefined {
  if (!isObject(value)) return;
  let current = counts(value);
  const cache = cacheFields(value);
  const result =
    current && ("total" in current ? current : { counts: current, models: [], ...cache });
  if (!Array.isArray(value.models) || !value.models.length || value.models.length > 32)
    return result;
  const models: TokenRow[] = [];
  const sum = { ...empty };
  for (const entry of value.models as unknown[]) {
    if (!isObject(entry)) return result;
    const model = modelId(entry.model);
    const part = counts(entry.usage);
    if (!model || !part || "total" in part || models.some((row) => row.model === model))
      return result;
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
  if (!current || "total" in current) return result;
  const remaining = cumulativeDifference(current, sum);
  if (!remaining) return result;
  if (total(remaining) > 0) {
    if (models.length === 32) return result;
    models.push({ model: null, ...remaining });
  }
  return { counts: current, models, ...cache };
}

export const modelKey = (model: string | null) => "model/" + hash("sha256", JSON.stringify(model));

export function withModelDetails(
  calls: TokenRow[],
  models: TokenRow[],
  previous?: ReadonlyMap<string, Counts>,
) {
  if (!models.length || !calls.length) return calls;
  return calls.map((call) => {
    if (call.model === null) return call;
    const row = models.find((entry) => entry.model === call.model);
    const part = row && cumulativeDifference(row, previous?.get(modelKey(row.model)));
    if (!part || total(part) !== total(call) || part.output !== call.output) return call;
    const cacheRead = call.cacheRead || part.cacheRead;
    const cacheWrite = call.cacheWrite || part.cacheWrite;
    const input = total(call) - call.output - cacheRead - cacheWrite;
    if (input < 0) return call;
    return { ...call, input, cacheRead, cacheWrite, reasoning: call.reasoning ?? part.reasoning };
  });
}

export function withCallDetails(
  { counts, readReported, writeReported }: Cumulative,
  calls: TokenRow[],
  prior?: Counts,
  counted?: Counts,
): Counts {
  if (!prior && !calls.length && !counted) return counts;
  const sum = { ...empty, ...prior };
  if (counted && !combine(sum, counted)) return counts;
  for (const call of calls) if (!combine(sum, call)) return counts;
  // The session total includes child sessions. Per-call updates cover only the caller.
  const remaining = cumulativeDifference(counts, sum);
  const cache = remaining ? sum : prior;
  if (!cache) return counts;
  const cacheRead = readReported || counts.cacheRead ? counts.cacheRead : cache.cacheRead;
  const cacheWrite = writeReported || counts.cacheWrite ? counts.cacheWrite : cache.cacheWrite;
  const input = total(counts) - counts.output - cacheRead - cacheWrite;
  if (input < 0) return counts;
  return {
    input,
    output: counts.output,
    cacheRead,
    cacheWrite,
    reasoning: counts.reasoning ?? (remaining && !total(remaining) ? sum.reasoning : null),
  };
}

export function withPromptDetails(current: Cumulative, reply: Cumulative): Cumulative {
  const counts = withCallDetails(reply, [], current.counts);
  const extra = cumulativeDifference(counts, current.counts);
  if (!extra) return current;
  if (!total(extra))
    return {
      ...current,
      counts: withCallDetails(current, [], reply.counts),
      readReported: current.readReported || reply.readReported,
      writeReported: current.writeReported || reply.writeReported,
    };
  const { models } = current;
  if (models.length) addTokens(models, null, extra);
  return { ...reply, counts, models };
}

function matchingRows(
  delta: Counts,
  models: TokenRow[],
  previous?: ReadonlyMap<string, Counts>,
): TokenRow[] | undefined {
  if (!models.length) return;
  const rows = [];
  const sum = { ...empty };
  let minReasoning = 0;
  let maxReasoning = 0;
  for (const row of models) {
    const change = cumulativeDifference(row, previous?.get(modelKey(row.model)));
    if (!change || !combine(sum, change)) return;
    minReasoning += change.reasoning ?? 0;
    maxReasoning += change.reasoning ?? change.output;
    if (total(change)) rows.push({ model: row.model, ...change });
  }
  if (total(sum) !== total(delta) || sum.output !== delta.output) return;
  if (rows.length === 1)
    return [{ model: rows[0]!.model, ...delta, reasoning: delta.reasoning ?? sum.reasoning }];
  if (
    sum.cacheRead === delta.cacheRead &&
    sum.cacheWrite === delta.cacheWrite &&
    (delta.reasoning === null ||
      (minReasoning <= delta.reasoning && delta.reasoning <= maxReasoning))
  )
    return rows;
}

export function splitDelta(
  delta: Counts,
  calls: TokenRow[],
  models: TokenRow[],
  previous?: ReadonlyMap<string, Counts>,
  detailed = withModelDetails(calls, models, previous),
) {
  let direct = matchingRows(delta, detailed);
  if (!direct && detailed !== calls) direct = matchingRows(delta, calls);
  const unnamedCall = direct?.find((row) => row.model === null);
  if (direct && !unnamedCall) return direct;
  if (models.length === 1)
    return [{ ...(direct?.length === 1 ? direct[0]! : delta), model: models[0]!.model }];
  const split = matchingRows(delta, models, previous);
  const unnamedModel = split?.find((row) => row.model === null);
  if (unnamedCall && unnamedModel && total(unnamedCall) <= total(unnamedModel)) return direct;
  return split ?? direct;
}

export function recordCall(turn: TokenCalls, model: unknown, value: unknown): boolean {
  const { calls, unsplit } = turn;
  const call = counts(value);
  if (!call) return false;
  const id = modelId(model);
  if ("total" in call) {
    const total = (unsplit?.total ?? 0) + call.total;
    if (!Number.isSafeInteger(total)) return false;
    turn.unsplit = { model: unsplit && unsplit.model !== id ? null : id, total };
    return true;
  }
  return addTokens(calls, id, call);
}

function addTokens(rows: TokenRow[], id: string | null, call: Counts) {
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

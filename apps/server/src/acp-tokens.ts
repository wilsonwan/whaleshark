import { hash } from "node:crypto";
import { modelIdSchema } from "@whaleshark/protocol";
import { z } from "zod";
import type { Usage } from "./adapter.ts";
import { isObject, type Fields } from "./acp-updates.ts";

export type Counts = Omit<Usage<number>, "cost">;
type TotalOnly = { total: number };
type CacheFields = {
  readReported: boolean;
  writeReported: boolean;
};
export type TokenRow = Counts & Partial<CacheFields> & { model: string | null };
export type TokenCalls = {
  calls: TokenRow[];
  unsplit?: TotalOnly & { model: string | null };
};
export type Cumulative = CacheFields & { counts: Counts; models: TokenRow[] };
type CumulativeReading = Cumulative | (TotalOnly & { partial?: Fields });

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

export function customAcpUsage(result: unknown, model: string | null): TokenRow | undefined {
  if (!isObject(result) || !isObject(result.usage)) return;
  const value = result.usage;
  if (value.inputTokens == null || value.outputTokens == null) return;
  const row = counts(value);
  if (!row || "total" in row) return;
  return { ...row, model: modelId(model), ...cacheFields(value) };
}

function withoutCacheSplit(row: Counts): Counts {
  return { ...row, input: total(row) - row.output, cacheRead: 0, cacheWrite: 0 };
}

export function readCumulative(value: unknown): CumulativeReading | undefined {
  if (!isObject(value)) return;
  const session = counts(value);
  const cache = cacheFields(value);
  const result =
    session && ("total" in session ? session : { counts: session, models: [], ...cache });
  if (!Array.isArray(value.models) || !value.models.length || value.models.length > 32)
    return result;
  const models: TokenRow[] = [];
  const unsplit = new Map<string, Fields>();
  let pending = 0;
  const sum = { ...empty };
  for (const entry of value.models as unknown[]) {
    if (!isObject(entry) || !isObject(entry.usage)) return result;
    const model = modelId(entry.model);
    const part = counts(entry.usage);
    if (!model || !part || unsplit.has(model) || models.some((row) => row.model === model))
      return result;
    if ("total" in part) {
      unsplit.set(model, entry.usage);
      pending += part.total;
      continue;
    }
    if (!combine(sum, part)) return result;
    models.push({ model, ...part, ...cacheFields(entry.usage) });
  }
  if (session && "total" in session && total(sum) < session.total)
    return { ...session, partial: value };
  if (unsplit.size) {
    if (!session || "total" in session) return result;
    const rest = cumulativeDifference(session, sum);
    if (!rest || pending > total(rest)) return result;
    const allOutput = rest.output === total(rest);
    for (const [model, fields] of unsplit) {
      if (!allOutput && rest.output > 0 && fields.totalTokens !== total(rest)) continue;
      const outputTokens = allOutput ? fields.totalTokens : rest.output;
      const part = counts({ ...fields, outputTokens });
      if (!part || "total" in part || !combine(sum, part)) return result;
      models.push({ model, ...part, ...cacheFields(fields) });
    }
  }
  const complete = total(sum) === value.totalTokens;
  const current = counts({
    totalTokens: value.totalTokens,
    inputTokens: value.inputTokens ?? (complete ? total(sum) - sum.output : null),
    outputTokens: value.outputTokens ?? (complete ? sum.output : null),
    cachedReadTokens: value.cachedReadTokens ?? sum.cacheRead,
    cachedWriteTokens: value.cachedWriteTokens ?? sum.cacheWrite,
    thoughtTokens: value.thoughtTokens ?? (complete ? sum.reasoning : null),
  });
  if (!current || "total" in current) return result;
  const remaining = cumulativeDifference(current, sum);
  if (!remaining) return result;
  if (total(remaining) > 0) {
    if (models.length === 32) return result;
    models.push({ model: null, ...withoutCacheSplit(remaining) });
  }
  return {
    counts: current,
    models,
    readReported: cache.readReported || models.every((row) => !row.input || row.readReported),
    writeReported: cache.writeReported || models.every((row) => !row.input || row.writeReported),
  };
}

const modelKey = (model: string | null) => "model/" + hash("sha256", JSON.stringify(model));

function cachedInput(
  counts: Counts & Partial<CacheFields>,
  known: Counts,
  { readReported, writeReported }: Partial<CacheFields> = counts,
) {
  const cacheRead = readReported ? counts.cacheRead : Math.max(counts.cacheRead, known.cacheRead);
  const cacheWrite = writeReported
    ? counts.cacheWrite
    : Math.max(counts.cacheWrite, known.cacheWrite);
  const input = total(counts) - counts.output - cacheRead - cacheWrite;
  if (input >= 0) return { input, cacheRead, cacheWrite };
}

export function withPriorCache(current: Cumulative, previous?: ReadonlyMap<string, Counts>) {
  if (!previous?.size || !current.models.length) return current;
  const models = current.models.map((row) => {
    const prior = previous.get(modelKey(row.model));
    if (!prior || !cumulativeDifference(row, prior)) return row;
    return { ...row, ...cachedInput(row, prior) };
  });
  return { ...current, models, counts: withCallDetails(current, models) };
}

export function modelTotals(
  counts: Counts,
  models: TokenRow[],
  previous?: ReadonlyMap<string, Counts>,
  split: TokenRow[] = [],
) {
  const updated = new Map(previous);
  let matches = !!accountCalls(split, updated);
  const reported = new Map<string, Counts>();
  for (const { model, readReported, writeReported, ...row } of models) {
    const key = modelKey(model);
    reported.set(key, row);
    const next = updated.get(key);
    if (
      !next ||
      total(next) !== total(row) ||
      next.output !== row.output ||
      (readReported && next.cacheRead !== row.cacheRead) ||
      (writeReported && next.cacheWrite !== row.cacheWrite)
    )
      matches = false;
    else if (row.reasoning !== null) updated.set(key, { ...next, reasoning: row.reasoning });
  }
  if (!matches) return reported;
  const sum = { ...empty };
  for (const row of updated.values()) if (!combine(sum, row)) return reported;
  if (total(sum) !== total(counts) || !difference(counts, sum)) return reported;
  return updated;
}

export function withModelDetails(
  calls: TokenRow[],
  models: TokenRow[],
  previous?: ReadonlyMap<string, Counts>,
) {
  if (!models.length || !calls.length) return calls;
  return calls.map((call) => {
    if (call.model === null) return call;
    const row = models.find((entry) => entry.model === call.model);
    if (!row) return call;
    const part = cumulativeDifference(row, previous?.get(modelKey(row.model)));
    if (!part || total(part) !== total(call) || part.output !== call.output) return call;
    const cache = cachedInput(call, part);
    if (!cache) return call;
    return {
      ...call,
      ...cache,
      readReported: call.readReported || row.readReported,
      writeReported: call.writeReported || row.writeReported,
      reasoning: call.reasoning ?? part.reasoning,
    };
  });
}

export function withCallDetails(
  current: Cumulative,
  calls: TokenRow[],
  prior?: Counts,
  counted?: Counts,
): Counts {
  const { counts } = current;
  if (!prior && !calls.length && !counted) return counts;
  const sum = { ...empty, ...prior };
  if (counted && !combine(sum, counted)) return counts;
  for (const call of calls) if (!combine(sum, call)) return counts;
  // The session total includes child sessions. Per-call updates cover only the caller.
  const remaining = cumulativeDifference(counts, sum);
  const cache = remaining ? sum : prior;
  if (!cache) return counts;
  const input = cachedInput(counts, cache, current);
  if (!input) return counts;
  return {
    ...input,
    output: counts.output,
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
  if (models.length) addTokens(models, null, withoutCacheSplit(extra));
  return { ...reply, counts, models };
}

function splitCache(rows: TokenRow[], delta: Counts, sum: Counts) {
  const reads = delta.cacheRead - sum.cacheRead;
  const writes = delta.cacheWrite - sum.cacheWrite;
  if (!reads && !writes) return rows;
  if (reads < 0 || writes < 0) return;
  // ACP includes reads and writes in input. Each model can omit either count independently.
  let readCapacity = 0;
  let writeCapacity = 0;
  let cacheCapacity = 0;
  for (const row of rows) {
    if (!row.readReported) readCapacity += row.input;
    if (!row.writeReported) writeCapacity += row.input;
    if (!row.readReported || !row.writeReported) cacheCapacity += row.input;
  }
  if (reads > readCapacity || writes > writeCapacity || reads + writes > cacheCapacity) return;

  const unassigned = { ...empty, input: delta.input, cacheRead: reads, cacheWrite: writes };
  const assigned = [];
  for (const reported of rows) {
    const row = { ...reported };
    const { input, readReported, writeReported } = row;
    const minCached = Math.max(0, reads + writes - (cacheCapacity - input));
    const minReads = readReported
      ? 0
      : Math.max(writeReported ? minCached : 0, reads - (readCapacity - input));
    const minWrites = writeReported
      ? 0
      : Math.max(readReported ? minCached : 0, writes - (writeCapacity - input));
    row.input = Math.max(0, input - (readReported ? 0 : reads) - (writeReported ? 0 : writes));
    row.cacheRead += minReads;
    row.cacheWrite += minWrites;
    unassigned.input -= row.input;
    unassigned.cacheRead -= minReads;
    unassigned.cacheWrite -= minWrites;
    if (total(row)) assigned.push(row);
  }
  if (total(unassigned)) addTokens(assigned, null, unassigned);
  return assigned;
}

function matchingRows(
  delta: Counts,
  models: TokenRow[],
  previous?: ReadonlyMap<string, Counts>,
): { reported: TokenRow[]; priced: TokenRow[] } | undefined {
  if (!models.length) return;
  const rows = [];
  const sum = { ...empty };
  let minReasoning = 0;
  let maxReasoning = 0;
  for (const row of models) {
    const change = cumulativeDifference(row, previous?.get(modelKey(row.model)));
    if (!change) return;
    const cacheRead = delta.cacheRead ? change.cacheRead : 0;
    const cacheWrite = delta.cacheWrite ? change.cacheWrite : 0;
    const input = total(change) - change.output - cacheRead - cacheWrite;
    const part = { ...row, ...change, input, cacheRead, cacheWrite };
    if (!combine(sum, part)) return;
    minReasoning += change.reasoning ?? 0;
    maxReasoning += change.reasoning ?? change.output;
    if (total(change)) rows.push(part);
  }
  if (total(sum) !== total(delta) || sum.output !== delta.output) return;
  if (rows.length === 1)
    return {
      reported: rows,
      priced: [{ model: rows[0]!.model, ...delta, reasoning: delta.reasoning ?? sum.reasoning }],
    };
  if (
    delta.reasoning !== null &&
    (delta.reasoning < minReasoning || delta.reasoning > maxReasoning)
  )
    return;
  const priced = splitCache(rows, delta, sum);
  if (priced) return { reported: rows, priced };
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
  const unnamedCall = direct?.priced.find((row) => row.model === null);
  if (direct && !unnamedCall) return direct;
  if (models.length === 1) {
    const counts = direct?.priced.length === 1 ? direct.priced[0]! : delta;
    const rows = [{ ...counts, model: models[0]!.model }];
    return { reported: rows, priced: rows };
  }
  const split = matchingRows(delta, models, previous);
  const unnamedModel = split?.priced.find((row) => row.model === null);
  if (unnamedCall && unnamedModel && total(unnamedCall) <= total(unnamedModel)) return direct;
  return split ?? direct;
}

export function recordCall(turn: TokenCalls, model: unknown, value: unknown): boolean {
  const { calls, unsplit } = turn;
  if (!isObject(value)) return false;
  const call = counts(value);
  if (!call) return false;
  const id = modelId(model);
  if ("total" in call) {
    const total = (unsplit?.total ?? 0) + call.total;
    if (!Number.isSafeInteger(total)) return false;
    turn.unsplit = { model: unsplit && unsplit.model !== id ? null : id, total };
    return true;
  }
  return addTokens(calls, id, call, cacheFields(value));
}

export function addTokens(rows: TokenRow[], id: string | null, call: Counts, cache?: CacheFields) {
  let row = rows.find((entry) => entry.model === id);
  if (!row && rows.length === 32) {
    id = null;
    row = rows.find((entry) => entry.model === null) ?? rows.at(-1);
  }
  if (!row) rows.push({ model: id, ...call, ...cache });
  else {
    const readReported = (!row.input || row.readReported) && (!call.input || cache?.readReported);
    const writeReported =
      (!row.input || row.writeReported) && (!call.input || cache?.writeReported);
    if (!combine(row, call)) return false;
    row.model = id;
    row.readReported = readReported;
    row.writeReported = writeReported;
  }
  return true;
}

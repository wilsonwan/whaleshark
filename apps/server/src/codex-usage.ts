import { modelIdSchema } from "@whaleshark/protocol";
import type { AdapterOpenOptions, Usage, UsageEvent, UsageSoFar } from "./adapter.ts";
import { isFields } from "./codex-rpc.ts";

type Counts = Usage<number> & { reasoning: number; cost: null };
const zero: Counts = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, cost: null };
const key = "thread";
const invalid = "invalid Codex token counts";

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function valid(row: Counts) {
  return (
    count(row.input) &&
    count(row.output) &&
    count(row.cacheRead) &&
    count(row.cacheWrite) &&
    count(row.reasoning) &&
    row.reasoning <= row.output &&
    count(row.input + row.output + row.cacheRead + row.cacheWrite)
  );
}

function baseline(saved?: UsageSoFar): Counts | undefined {
  const row = saved?.models.find((entry) => entry.key === key);
  if (!row || row.reasoning === null) return;
  const counts = { ...row, reasoning: row.reasoning, cost: null };
  if (valid(counts)) return counts;
}

export function codexCounts(total: unknown): Counts | undefined {
  if (!isFields(total)) return;
  const {
    inputTokens,
    outputTokens,
    cachedInputTokens = 0,
    cacheWriteInputTokens = 0,
    reasoningOutputTokens,
    totalTokens,
  } = total;
  if (
    !count(inputTokens) ||
    !count(outputTokens) ||
    !count(cachedInputTokens) ||
    !count(cacheWriteInputTokens) ||
    !count(reasoningOutputTokens) ||
    inputTokens + outputTokens !== totalTokens
  )
    return;
  const row = {
    input: inputTokens - cachedInputTokens - cacheWriteInputTokens,
    output: outputTokens,
    cacheRead: cachedInputTokens,
    cacheWrite: cacheWriteInputTokens,
    reasoning: reasoningOutputTokens,
    cost: null,
  };
  if (valid(row)) return row;
}

function difference(next: Counts, previous: Counts): Counts {
  return {
    input: next.input - previous.input,
    output: next.output - previous.output,
    cacheRead: next.cacheRead - previous.cacheRead,
    cacheWrite: next.cacheWrite - previous.cacheWrite,
    reasoning: next.reasoning - previous.reasoning,
    cost: null,
  };
}

function add(row: Counts, delta: Counts) {
  row.input += delta.input;
  row.output += delta.output;
  row.cacheRead += delta.cacheRead;
  row.cacheWrite += delta.cacheWrite;
  row.reasoning += delta.reasoning;
}

export class CodexUsage {
  #sink: Pick<AdapterOpenOptions, "drop" | "report">;
  #previous: Counts | undefined;
  #useLast: boolean;
  #changed = false;
  #unmeasured: string | null | undefined;
  #rows = new Map<string | null, Counts>();

  constructor(
    sink: Pick<AdapterOpenOptions, "drop" | "report">,
    open?: Pick<AdapterOpenOptions, "reference" | "usageSoFar" | "copyOf" | "imported">,
  ) {
    this.#sink = sink;
    this.#useLast = open?.reference === undefined ? !!open?.copyOf : !!open.imported;
    if (open?.reference !== undefined) this.#previous = baseline(open.usageSoFar);
    else if (!open?.copyOf) this.#previous = zero;
  }

  /** Without saved totals, only `last` separates the first call from earlier work. */
  record(value: unknown, model: string | null, last?: unknown) {
    model = modelIdSchema.safeParse(model).data ?? null;
    if (this.#unmeasured !== undefined && this.#unmeasured !== model) model = null;
    const next = codexCounts(value);
    if (!next) return this.#invalid(model, value !== undefined);
    const first = this.#useLast && !this.#previous ? codexCounts(last) : undefined;
    const prev = first ? difference(next, first) : this.#previous;
    if (prev) {
      const delta = difference(next, prev);
      if (!valid(delta)) return this.#invalid(model);
      if (!delta.input && !delta.output && !delta.cacheRead && !delta.cacheWrite)
        return "duplicate";
      this.#accumulate(model, delta);
    }
    this.#unmeasured = undefined;
    this.#previous = next;
    this.#changed = true;
  }

  #invalid(model: string | null, drop = true) {
    this.#unmeasured = model;
    if (drop) this.#sink.drop(invalid);
  }

  #accumulate(model: string | null, delta: Counts) {
    const rows = this.#rows;
    if (rows.size === 32 && !rows.has(model)) {
      if (!rows.has(null)) {
        const last = [...rows.keys()].at(-1)!;
        rows.set(null, rows.get(last)!);
        rows.delete(last);
      }
      model = null;
    }
    const row = rows.get(model);
    if (row) add(row, delta);
    else rows.set(model, delta);
  }

  flush() {
    if (!this.#changed || !this.#previous) return;
    this.#changed = false;
    const totals = { cost: "0", models: [{ key, ...this.#previous }] };
    const events: UsageEvent[] = [];
    for (const [model, counts] of this.#rows) events.push({ type: "usage", model, ...counts });
    this.#rows.clear();
    if (!events.length) events.push({ type: "usage", model: null, ...zero, totalsOnly: true });
    for (const [index, event] of events.entries()) {
      this.#sink.report(
        index === events.length - 1 ? { ...event, totals } : { ...event, more: true },
      );
    }
  }
}

import { z } from "zod";
import type { AdapterOpenOptions, Usage, UsageEvent } from "./adapter.ts";
import { dollarMicros } from "./claude-code-usage.ts";
import { openCodeModelId } from "./opencode-models.ts";
import type { Fields } from "./opencode-tools.ts";

const count = z.int().nonnegative();
export const openCodeTokens = z.object({
  input: count,
  output: count,
  reasoning: count.optional(),
  cache: z.object({ read: count, write: count }),
});
const maxCost = 1_000_000_000_000;
type Source = "history" | "live" | "buffered";
type Order = { source: Source; seq?: number; at?: number };
type Message = { model: string | null; figures?: Usage<number>; order?: Order };

function stamp(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function older(next: Order, previous: Order) {
  if (next.seq !== undefined && previous.seq !== undefined && next.seq !== previous.seq)
    return next.seq < previous.seq;
  if (next.at !== undefined && previous.at !== undefined && next.at !== previous.at)
    return next.at < previous.at;
  return next.source === "buffered" && previous.source === "history" && previous.at !== undefined;
}

function sum(a: number | null, b: number | null) {
  return a === null || b === null ? null : a + b;
}

export class OpenCodeUsage {
  #messages = new Map<string, Message>();
  #sink: Pick<AdapterOpenOptions, "drop" | "report">;

  constructor(sink: Pick<AdapterOpenOptions, "drop" | "report">) {
    this.#sink = sink;
  }

  record(id: string, data: Fields, source: Source, seq: unknown, at: unknown) {
    let message = this.#messages.get(id);
    if (!message) {
      if (this.#messages.size >= 1000) return this.#sink.drop("too many OpenCode usage messages");
      message = { model: null };
      this.#messages.set(id, message);
    }
    const order = { source, seq: stamp(seq), at: stamp(at) };
    const stale = message.order && older(order, message.order);
    if (data.model !== undefined && (!stale || message.model === null)) {
      message.model = openCodeModelId(data.model) ?? null;
      if (!message.model) this.#sink.drop("an invalid OpenCode usage model");
    }
    if (stale || (data.tokens === undefined && data.cost === undefined)) return;
    const parsed = openCodeTokens.safeParse(
      data.tokens === undefined
        ? { input: 0, output: 0, cache: { read: 0, write: 0 } }
        : data.tokens,
    );
    if (!parsed.success) return this.#sink.drop("invalid OpenCode token counts");
    const { input, output, reasoning, cache } = parsed.data;
    // TokenUsage.Info counts reasoning separately from output.
    const total = output + (reasoning ?? 0);
    if (!Number.isSafeInteger(total)) return this.#sink.drop("invalid OpenCode output count");
    const price = data.cost;
    let cost = null;
    if (price !== undefined && price !== null) {
      if (typeof price === "number" && Number.isFinite(price) && price >= 0)
        cost = Number(dollarMicros(price));
      if (cost === null || cost > maxCost) {
        this.#sink.drop("invalid OpenCode cost");
        cost = null;
      }
    }
    if (data.tokens === undefined && cost === null) return;
    message.order = order;
    message.figures = {
      input,
      output: total,
      reasoning: reasoning ?? null,
      cacheRead: cache.read,
      cacheWrite: cache.write,
      cost,
    };
  }

  report() {
    const rows = new Map<string | null, UsageEvent>();
    const models = new Set<string | null>();
    for (const { model, figures } of this.#messages.values()) if (figures) models.add(model);
    if (models.size > 32) {
      models.delete(null);
      for (const model of [...models].slice(31)) models.delete(model);
    }
    for (const message of this.#messages.values()) {
      const { figures } = message;
      const model = models.has(message.model) ? message.model : null;
      if (!figures) continue;
      const row = rows.get(model);
      if (!row) {
        rows.set(model, { type: "usage", model, ...figures });
        continue;
      }
      row.input += figures.input;
      row.output += figures.output;
      row.reasoning = sum(row.reasoning, figures.reasoning);
      row.cacheRead += figures.cacheRead;
      row.cacheWrite += figures.cacheWrite;
      row.cost = sum(row.cost, figures.cost);
    }
    this.#messages.clear();
    for (const row of rows.values()) {
      if (![row.input, row.output, row.cacheRead, row.cacheWrite].every(Number.isSafeInteger)) {
        this.#sink.drop("OpenCode token totals outside the allowed range");
        continue;
      }
      if (row.cost !== null && row.cost > maxCost) {
        this.#sink.drop("OpenCode cost outside the allowed range");
        row.cost = null;
      }
      this.#sink.report(row);
    }
  }
}

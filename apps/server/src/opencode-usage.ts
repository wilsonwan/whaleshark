import { z } from "zod";
import type { AdapterOpenOptions, Usage, UsageEvent } from "./adapter.ts";
import { dollarMicros } from "./claude-code-usage.ts";
import { openCodeModelId } from "./opencode-models.ts";
import type { Fields } from "./opencode-tools.ts";

const count = z.int().nonnegative();
const tokens = z.object({
  input: count,
  output: count,
  reasoning: count.optional(),
  cache: z.object({ read: count, write: count }),
});
const maxCost = 1_000_000_000_000;
type Message = { model: string | null; figures?: Usage<number> };

function sum(a: number | null, b: number | null) {
  return a === null || b === null ? null : a + b;
}

export class OpenCodeUsage {
  #messages = new Map<string, Message>();
  #sink: Pick<AdapterOpenOptions, "drop" | "report">;

  constructor(sink: Pick<AdapterOpenOptions, "drop" | "report">) {
    this.#sink = sink;
  }

  record(id: string, data: Fields) {
    let message = this.#messages.get(id);
    if (!message) {
      if (this.#messages.size >= 1000) return this.#sink.drop("too many OpenCode usage messages");
      message = { model: null };
      this.#messages.set(id, message);
    }
    if (data.model !== undefined) {
      message.model = openCodeModelId(data.model) ?? null;
      if (!message.model) this.#sink.drop("an invalid OpenCode usage model");
    }
    if (data.tokens === undefined && data.cost === undefined) return;
    const parsed = tokens.safeParse(data.tokens);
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

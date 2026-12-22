import { randomUUID } from "node:crypto";
import type { AdapterOpenOptions, ReportedTurnEnd } from "./adapter.ts";
import type { TextCleaner } from "./clean-text.ts";
import { fields } from "./opencode-http.ts";

type Trigger = "manual" | "auto";
type Status = "running" | "done" | "failed" | "cancelled";
type Part = { key: string; trigger: Trigger; status: Status; id?: string; created?: number };

export class OpenCodeCompactions {
  #parts: Part[] = [];
  #manual: boolean;
  #clean: TextCleaner;
  #report: AdapterOpenOptions["report"];
  #failure?: string;
  #byId = new Map<string, Part>();
  #byTime = new Map<number, Part>();
  #recovered?: Part;
  #current?: Part;
  #seq = -1;

  beginRecovery() {
    this.#recovered = undefined;
  }

  #sequence(value: unknown) {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
      ? value
      : undefined;
  }

  history(row: Record<string, unknown>, status: Status) {
    const seq = this.#sequence(fields(row.durable) ? row.durable.seq : row.seq);
    if (seq !== undefined) this.#seq = Math.max(this.#seq, seq);
    const created = fields(row.time) ? this.#sequence(row.time.created) : undefined;
    this.#recovered = this.apply(status, row.error, row.id, created);
  }

  event(
    status: Status,
    data: Record<string, unknown>,
    buffered: boolean,
    seq: unknown,
    created: unknown,
  ) {
    const number = this.#sequence(seq);
    if (number !== undefined) {
      if (number <= this.#seq) return;
      this.#seq = number;
    }
    const id = data.inputID ?? data.id;
    const at = status === "running" ? this.#sequence(created) : undefined;
    if (
      buffered &&
      id === undefined &&
      at === undefined &&
      number === undefined &&
      this.#recovered
    ) {
      this.#current = this.#recovered;
      if (status !== "running") this.#recovered = undefined;
    } else if (status === "running") {
      this.#current = undefined;
      this.#recovered = undefined;
    }
    this.apply(status, data.error, id, at);
  }
  constructor(report: AdapterOpenOptions["report"], clean: TextCleaner, manual: boolean) {
    this.#clean = clean;
    this.#report = report;
    this.#manual = manual;
  }
  #publish(part: Part, status: Status, error?: unknown) {
    part.status = status;
    const message =
      fields(error) && typeof error.message === "string" && error.message
        ? this.#clean.line(error.message, 2000)
        : "OpenCode could not compact the conversation.";
    if (status === "failed" && this.#manual) this.#failure = message;
    this.#report({
      type: status === "running" ? "item-added" : "item-changed",
      key: part.key,
      content: {
        kind: "compaction",
        trigger: part.trigger,
        status,
        tokensBefore: null,
        tokensAfter: null,
        ...(status === "failed" ? { error: message } : {}),
      },
    });
  }

  apply(status: Status, error?: unknown, id?: unknown, created?: number) {
    if (id !== undefined && (typeof id !== "string" || !id || id.length > 1024)) return;
    let part = this.#manual
      ? this.#parts[0]
      : typeof id === "string"
        ? this.#byId.get(id)
        : this.#current;
    if (!part && created !== undefined) {
      const timed = this.#byTime.get(created);
      if (id === undefined || timed?.id === undefined) part = timed;
    }
    if (
      !part &&
      id === undefined &&
      created === undefined &&
      (status !== "running" || this.#parts.at(-1)?.status === "running")
    )
      part = this.#parts.at(-1);
    if (!part) {
      if (this.#parts.length >= 1000) return;
      part = { key: randomUUID(), trigger: this.#manual ? "manual" : "auto", status: "running" };
      this.#parts.push(part);
      this.#publish(part, "running");
    }
    if (typeof id === "string" && part.id === undefined) {
      part.id = id;
      this.#byId.set(id, part);
    }
    if (created !== undefined && part.created === undefined) {
      part.created = created;
      this.#byTime.set(created, part);
    }
    this.#current = part;
    if (status !== "running" && part.status === "running") this.#publish(part, status, error);
    return part;
  }

  end(result: ReportedTurnEnd): ReportedTurnEnd {
    for (const part of this.#parts)
      if (part.status === "running")
        this.#publish(
          part,
          result.outcome === "interrupted" ? "cancelled" : "failed",
          result.outcome === "failed" ? { message: result.error } : undefined,
        );
    if (result.outcome === "failed" && result.limit) return result;
    if (this.#failure && result.outcome !== "interrupted")
      return { outcome: "failed", error: this.#failure };
    return result;
  }
}

import { randomUUID } from "node:crypto";
import type { AdapterOpenOptions, ReportedTurnEnd } from "./adapter.ts";
import { cutString } from "./item-size.ts";
import { fields } from "./opencode-http.ts";

type Trigger = "manual" | "auto";
type Status = "running" | "done" | "failed" | "cancelled";
type Part = { key: string; trigger: Trigger; status: Status };

export class OpenCodeCompactions {
  #parts: Part[] = [];
  #manual: boolean;
  #report: AdapterOpenOptions["report"];
  #failure?: string;
  #replay?: number;

  beginRecovery() {
    this.#replay = this.#parts.length - Number(this.#parts.at(-1)?.status === "running");
  }

  event(status: Status, error: unknown, buffered: boolean) {
    const index = buffered ? this.#replay : undefined;
    if (index !== undefined && status !== "running") this.#replay = index + 1;
    this.apply(status, error, index);
  }
  constructor(report: AdapterOpenOptions["report"], manual: boolean) {
    this.#report = report;
    this.#manual = manual;
  }
  #publish(part: Part, status: Status, error?: unknown) {
    part.status = status;
    const message =
      fields(error) && typeof error.message === "string" && error.message
        ? cutString(error.message, 2000).replace(/\p{Cc}/gu, " ")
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

  apply(status: Status, error?: unknown, index?: number) {
    let part = index === undefined ? this.#parts.at(-1) : this.#parts[index];
    if (
      part &&
      part.status !== "running" &&
      (index !== undefined || this.#manual || status !== "running")
    )
      return;
    if (!part || part.status !== "running") {
      if (this.#parts.length >= 1000) return;
      part = { key: randomUUID(), trigger: this.#manual ? "manual" : "auto", status: "running" };
      this.#parts.push(part);
      this.#publish(part, "running");
    }
    if (status !== "running") this.#publish(part, status, error);
  }

  end(result: ReportedTurnEnd): ReportedTurnEnd {
    if (this.#parts.at(-1)?.status === "running")
      this.apply(
        result.outcome === "interrupted" ? "cancelled" : "failed",
        result.outcome === "failed" ? { message: result.error } : undefined,
      );
    if (this.#failure && result.outcome !== "interrupted")
      return { outcome: "failed", error: this.#failure };
    return result;
  }
}

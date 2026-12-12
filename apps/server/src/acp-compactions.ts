import { maxCompactionErrorLength, type ItemContent } from "@whaleshark/protocol";
import { readId } from "./acp-answers.ts";
import type { AcpMappingSink } from "./acp-mapping.ts";
import type { Fields } from "./acp-updates.ts";
import { cutString } from "./item-size.ts";

type Content = Extract<ItemContent, { kind: "compaction" }>;
type Entry = { key: string; content: Content; error?: string };

const statuses = new Map<unknown, Content["status"]>([
  ["in_progress", "running"],
  ["completed", "done"],
  ["failed", "failed"],
  ["cancelled", "cancelled"],
]);

export class AcpCompactions {
  readonly #entries = new Map<string, Entry>();
  readonly #sink: AcpMappingSink;
  #used: number | null = null;
  #after?: Entry;
  #running = 0;

  constructor(sink: AcpMappingSink) {
    this.#sink = sink;
  }

  flush() {
    const after = this.#after;
    if (!after) return;
    this.#after = undefined;
    this.#sink.report({ type: "item-changed", key: after.key, content: after.content });
  }

  clear() {
    this.#entries.clear();
    this.#after = undefined;
    this.#running = 0;
  }

  usage({ used, size }: Fields, report: boolean) {
    if (
      typeof used !== "number" ||
      !Number.isSafeInteger(used) ||
      used < 0 ||
      typeof size !== "number" ||
      !Number.isSafeInteger(size) ||
      size < 1
    )
      return this.#sink.drop("invalid ACP context counts");
    this.#used = used;
    if (report) this.#sink.report({ type: "context", used, limit: size });
    const after = this.#after;
    if (after) {
      after.content = { ...after.content, tokensAfter: used };
      this.flush();
    }
  }

  update(update: Fields, turn: number, manual: boolean, limit: number, finish: () => void) {
    const id = readId(update.compactionId);
    const status = statuses.get(update.status);
    if (!id || !status) return this.#sink.drop("an invalid ACP compaction");
    const previous = this.#entries.get(id);
    if (!previous && this.#entries.size >= limit)
      return this.#sink.drop("too many ACP compactions");
    if (!previous) {
      finish();
      this.flush();
    } else if (previous.content.status !== "running" && this.#after !== previous) return;
    const before = previous ? previous.content.tokensBefore : this.#running ? null : this.#used;
    const error =
      update.error === null
        ? undefined
        : typeof update.error === "string"
          ? cutString(update.error, maxCompactionErrorLength)
              .replace(/\p{Cc}/gu, " ")
              .trim()
          : previous?.error;
    const content: Content = {
      kind: "compaction",
      trigger: previous?.content.trigger ?? (manual && !this.#entries.size ? "manual" : "auto"),
      status,
      tokensBefore: before,
      tokensAfter: previous?.content.tokensAfter ?? null,
      ...(status === "failed" && { error: error || "Compaction failed" }),
    };
    const entry = previous ?? { key: `${turn}/compaction/${this.#entries.size}`, content };
    const wasRunning = previous?.content.status === "running";
    if (wasRunning) this.#running--;
    if (status === "running") {
      this.#running++;
      this.#after = undefined;
    } else if (!previous || wasRunning) {
      this.#after = this.#running ? undefined : entry;
      this.#used = null;
    }
    entry.content = content;
    entry.error = error;
    this.#entries.set(id, entry);
    if (entry === this.#after) {
      if (previous) return;
      this.#sink.report({
        type: "item-added",
        key: entry.key,
        content: {
          kind: "compaction",
          trigger: content.trigger,
          status: "running",
          tokensBefore: before,
          tokensAfter: null,
        },
      });
    } else
      this.#sink.report({
        type: previous ? "item-changed" : "item-added",
        key: entry.key,
        content,
      });
  }
}

import type { ItemContent } from "@whaleshark/protocol";
import type { AdapterEvent, AdapterOpenOptions } from "./adapter.ts";
import { maxOpenMessages } from "./claude-code-mapping.ts";
import { GivenSecrets, secretMark } from "./given-secrets.ts";
import { copyText } from "./item-size.ts";
import { maxUncutEntryBytes } from "./raw-log.ts";
import { StreamBatch } from "./stream-batch.ts";

type Fields = Record<string, unknown>;
type RawLine = { stream: boolean; original: string; safe: string };

function object(value: unknown): value is Fields {
  return typeof value === "object" && value !== null;
}

function deltaField(type: unknown): string | undefined {
  switch (type) {
    case "text_delta":
      return "text";
    case "thinking_delta":
      return "thinking";
    case "input_json_delta":
      return "partial_json";
    default:
      return undefined;
  }
}

export class ClaudeCodeOutput {
  #secret = new GivenSecrets();
  #items = new Map<string, string>();
  #blocks = new Map<number, string>();
  #waiting: RawLine[] = [];
  #size = 0;
  #rewrite = false;
  #batch: StreamBatch;
  #write: AdapterOpenOptions["rawLog"];
  #send: AdapterOpenOptions["report"];

  constructor(open: Pick<AdapterOpenOptions, "report" | "rawLog">, token?: string) {
    this.#send = open.report;
    this.#write = open.rawLog;
    this.#batch = new StreamBatch(this.#write);
    if (token !== undefined) this.#secret.add(0, token);
  }

  scrub(text: string): string {
    return this.#secret.scrub(text);
  }

  #piece<Key>(tails: Map<Key, string>, key: Key, piece: string) {
    const combined = (tails.get(key) ?? "") + piece;
    const safe = this.scrub(combined);
    const held = this.#secret.heldTail(safe);
    if (held === 0) {
      tails.delete(key);
      return { text: safe, matched: safe !== combined };
    }
    const text = safe.slice(0, -held);
    if (!tails.has(key) && tails.size >= maxOpenMessages)
      return { text: text + secretMark, matched: true };
    tails.set(key, copyText(safe.slice(-held)));
    return { text, matched: safe !== combined };
  }

  report(event: AdapterEvent): void {
    if (event.type === "text-appended") {
      const { text } = this.#piece(this.#items, event.key, event.text);
      if (text !== "") this.#send({ ...event, text });
      return;
    }
    if (event.type === "item-changed" || event.type === "item-added") {
      this.#items.delete(event.key);
      this.#send({ ...event, content: this.#secret.scrubContent(event.content as ItemContent) });
      return;
    }
    if (event.type === "turn-ended" || event.type === "exited") {
      for (const [key, text] of this.#items) this.#send({ type: "text-appended", key, text });
      this.#items.clear();
    }
    if (event.type === "exited") {
      this.flush();
      this.#secret.forget(0);
    }
    if (event.type === "turn-ended" && event.outcome === "failed") {
      this.#send({ ...event, error: this.scrub(event.error) });
    } else this.#send(event);
  }

  raw(line: string, message?: unknown): void {
    const stream = object(message) && message.type === "stream_event";
    if (object(message) && message.type === "result") this.#blocks.clear();
    const safe = stream && object(message.event) ? this.#delta(message, message.event, line) : line;
    const entry = { stream, original: line, safe };
    if (!this.#blocks.size && !this.#waiting.length && !this.#rewrite)
      return this.#writeLine(entry);
    this.#waiting.push(entry);
    this.#size += 3 * line.length;
    if (this.#blocks.size === 0 || this.#size >= maxUncutEntryBytes) this.#drain();
  }

  flush(): void {
    this.#blocks.clear();
    this.#drain();
    this.#batch.flush();
  }

  #drain(): void {
    this.#rewrite ||= this.#blocks.size > 0;
    for (const entry of this.#waiting) this.#writeLine(entry);
    this.#waiting = [];
    this.#size = 0;
    this.#rewrite = this.#blocks.size > 0;
  }

  #writeLine(entry: RawLine): void {
    const line = this.#rewrite ? entry.safe : entry.original;
    if (entry.stream && this.#batch.add(line)) return;
    this.#batch.flush();
    this.#write(line);
  }

  #delta(message: Fields, event: Fields, line: string): string {
    const { index, delta } = event;
    if (event.type === "message_start" || event.type === "message_stop") this.#blocks.clear();
    if (typeof index !== "number") return line;
    if (event.type === "content_block_stop") this.#blocks.delete(index);
    if (event.type !== "content_block_delta" || !object(delta)) return line;
    const field = deltaField(delta.type);
    if (!field) return line;
    const value = delta[field];
    if (typeof value !== "string") return line;
    const { text, matched } = this.#piece(this.#blocks, index, value);
    this.#rewrite ||= matched;
    if (text === value) return line;
    try {
      return JSON.stringify({
        ...message,
        event: { ...event, delta: { ...delta, [field]: text } },
      });
    } catch {
      return JSON.stringify("(a stream event too deeply nested was left out)");
    }
  }
}

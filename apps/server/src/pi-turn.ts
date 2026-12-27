import { maxNoticeLength, type Tool } from "@whaleshark/protocol";
import type { AdapterOpenOptions, ReportedTurnEnd } from "./adapter.ts";
import type { TextCleaner } from "./clean-text.ts";
import { jsonBytes } from "./item-size.ts";
import { fields, type Fields } from "./pi-rpc.ts";
import { finishedTool, piTool, resultText } from "./pi-tools.ts";

export function piError(
  value: unknown,
  clean: TextCleaner,
  fallback = "Pi did not start the turn.",
): string {
  if (typeof value !== "string") return fallback;
  return clean.line(value, 2000).trim() || fallback;
}

type BlockKind = "text" | "thinking";
type Output = Pick<AdapterOpenOptions, "report" | "log" | "clean"> & {
  drop: (reason: string, type: string, toolName: string) => void;
};
interface Call {
  name: string;
  tool: Tool;
  bytes: number;
}

export function count(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export class PiTurn {
  model: string | null = null;
  #messageModel?: string | null;
  #compactions = 0;
  #compacting?: "auto" | "manual";
  #manual?: { aborted: boolean; error: string; before: number | null; after: number | null };

  #number: number;
  #output: Output;
  #message = 0;
  #notices = 0;
  #blocks = new Map<number, BlockKind>();
  #calls = new Map<string, Call | null>();
  #bytes = 0;
  #assistantError?: string;
  #retryError?: string;

  constructor(number: number, output: Output) {
    this.#number = number;
    this.#output = output;
  }

  compactStart(trigger: "manual" | "auto") {
    if (this.#compacting || this.#manual) return;
    this.#compacting = trigger;
    this.#output.report({
      type: "item-added",
      key: `${this.#number}/compact/${++this.#compactions}`,
      content: {
        kind: "compaction",
        trigger,
        status: "running",
        tokensBefore: null,
        tokensAfter: null,
      },
    });
  }

  manualEvent(record: Fields) {
    if (this.#manual) return;
    this.compactStart("manual");
    const result = fields(record.result) ? record.result : {};
    this.#manual = {
      aborted: record.aborted === true,
      error: piError(record.errorMessage, this.#output.clean, ""),
      before: count(result.tokensBefore),
      after: count(result.estimatedTokensAfter),
    };
  }

  compactEnd(
    trigger: "manual" | "auto",
    result: unknown,
    aborted: boolean,
    error: unknown,
  ): ReportedTurnEnd {
    const event = this.#manual;
    aborted ||= !!event?.aborted;
    this.compactStart(trigger);
    const status = aborted ? "cancelled" : fields(result) ? "done" : "failed";
    const failure = event?.error || piError(error, this.#output.clean, "Compaction failed");
    this.#output.report({
      type: "item-changed",
      key: `${this.#number}/compact/${this.#compactions}`,
      content: {
        kind: "compaction",
        trigger: this.#compacting,
        status,
        tokensBefore: (fields(result) ? count(result.tokensBefore) : null) ?? event?.before ?? null,
        tokensAfter:
          (fields(result) ? count(result.estimatedTokensAfter) : null) ?? event?.after ?? null,
        ...(status === "failed" && { error: failure }),
      },
    });
    this.#compacting = undefined;
    return aborted
      ? { outcome: "interrupted" }
      : status === "done"
        ? { outcome: "done" }
        : { outcome: "failed", error: failure };
  }

  end(aborted: boolean): ReportedTurnEnd {
    if (aborted) return { outcome: "interrupted" };
    const error = this.#retryError ?? this.#assistantError;
    return error ? { outcome: "failed", error } : { outcome: "done" };
  }

  notice(message: string) {
    const text = this.#output.clean.cut(message, maxNoticeLength);
    if (!text) return false;
    this.#output.report({
      type: "item-added",
      key: `${this.#number}/notice/${++this.#notices}`,
      content: { kind: "notice", text },
    });
    return true;
  }

  event(record: Fields): boolean {
    switch (record.type) {
      case "message_start":
        if (!fields(record.message) || typeof record.message.role !== "string") return false;
        if (record.message.role === "assistant") this.#messageModel = this.model;
        if (record.message.role === "assistant" && this.#blocks.size) {
          this.#blocks.clear();
          this.#message++;
        }
        return true;
      case "message_update":
        return fields(record.assistantMessageEvent) && this.#update(record.assistantMessageEvent);
      case "message_end":
        return fields(record.message) && this.#finish(record.message);
      case "tool_execution_start":
        return this.#start("tool_execution_start", record.toolCallId, record.toolName, record.args);
      case "tool_execution_update":
      case "tool_execution_end":
        return this.#execution(record);
      case "auto_retry_start":
        if (
          typeof record.attempt !== "number" ||
          typeof record.delayMs !== "number" ||
          !Number.isSafeInteger(record.attempt) ||
          !Number.isSafeInteger(record.delayMs)
        )
          return false;
        this.#output.log(`Pi retry ${record.attempt} after ${record.delayMs} ms`);
        return true;
      case "auto_retry_end":
        if (typeof record.success !== "boolean") return false;
        this.#retryError = record.success
          ? undefined
          : piError(record.finalError, this.#output.clean, "Pi could not retry the turn.");
        return true;
      case "extension_error":
        if (typeof record.extensionPath !== "string" || typeof record.event !== "string")
          return false;
        this.#output.log(
          `Pi extension ${this.#output.clean.quote(record.extensionPath, 256)} failed on ${this.#output.clean.quote(record.event)}`,
        );
        return true;
      default:
        return false;
    }
  }

  #update(event: Fields): boolean {
    const { type, contentIndex: index, content, delta, toolCall } = event;
    if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0) return false;
    switch (type) {
      case "toolcall_start":
        return typeof event.id === "string" && typeof event.toolName === "string";
      case "toolcall_delta":
        return typeof delta === "string";
      case "toolcall_end":
        return (
          fields(toolCall) &&
          this.#start("message_update", toolCall.id, toolCall.name, toolCall.arguments)
        );
      case "thinking_start":
      case "text_start":
        return true;
      case "thinking_delta":
      case "text_delta":
        return (
          typeof delta === "string" &&
          this.#block(index, type === "text_delta" ? "text" : "thinking", delta, "append")
        );
      case "thinking_end":
      case "text_end":
        return (
          typeof content === "string" &&
          this.#block(index, type === "text_end" ? "text" : "thinking", content, "replace")
        );
      default:
        return false;
    }
  }

  #block(index: number, kind: BlockKind, text: string, action: "append" | "replace" | "finish") {
    if (this.#messageModel === undefined) this.#messageModel = this.model;
    const previous = this.#blocks.get(index);
    if (previous && previous !== kind) return false;
    if (!previous && this.#blocks.size >= 1000) return false;
    const key = `${this.#number}/${this.#message}/${index}`;
    if (previous && action === "append") this.#output.report({ type: "text-appended", key, text });
    else {
      const streaming = action !== "finish";
      const content =
        kind === "text"
          ? { kind: "agent", text, author: "Pi", model: this.#messageModel, streaming }
          : { kind: "thinking", text, streaming };
      this.#output.report({ type: previous ? "item-changed" : "item-added", key, content });
      this.#blocks.set(index, kind);
    }
    return true;
  }

  #finish(message: Fields): boolean {
    if (message.role !== "assistant") return typeof message.role === "string";
    if (
      typeof message.stopReason !== "string" ||
      !["pending", "stop", "length", "toolUse", "error", "aborted", "deferred"].includes(
        message.stopReason,
      )
    )
      return false;
    this.#assistantError =
      message.stopReason === "error"
        ? piError(message.errorMessage, this.#output.clean, "Pi could not finish the turn.")
        : message.stopReason === "length"
          ? "Pi reached the model's output limit."
          : undefined;
    if (message.errorMessage !== undefined && typeof message.errorMessage !== "string")
      return false;
    if (!Array.isArray(message.content)) return false;
    const blocks: { index: number; kind: BlockKind; text: string }[] = [];
    let size = this.#blocks.size;
    for (const [index, block] of (message.content as unknown[]).entries()) {
      if (!fields(block)) return false;
      const kind = block.type;
      if (kind === "toolCall") {
        if (
          typeof block.id !== "string" ||
          !block.id ||
          typeof block.name !== "string" ||
          !block.name ||
          !fields(block.arguments) ||
          this.#blocks.has(index)
        )
          return false;
        continue;
      }
      if (kind !== "text" && kind !== "thinking") return false;
      const text = block[kind];
      const previous = this.#blocks.get(index);
      if (typeof text !== "string" || (previous && previous !== kind)) return false;
      if (!previous && ++size > 1000) return false;
      blocks.push({ index, kind, text });
    }
    for (const { index, kind, text } of blocks) this.#block(index, kind, text, "finish");
    this.#blocks.clear();
    this.#messageModel = undefined;
    this.#message++;
    return true;
  }

  #start(type: string, id: unknown, name: unknown, args: unknown): boolean {
    if (
      typeof id !== "string" ||
      !id ||
      id.length > 1024 ||
      typeof name !== "string" ||
      !name ||
      !fields(args)
    )
      return false;
    if (this.#calls.has(id)) return this.#calls.get(id)?.name === this.#output.clean.keep(name);
    if (this.#calls.size >= 1000) {
      this.#output.drop("a Pi tool call past the first 1,000", type, name);
      return true;
    }
    const tool = piTool(name, args, this.#output.clean, this.#output.log);
    if (!tool) return false;
    const bytes = jsonBytes(tool);
    if (this.#bytes + bytes > 16 * 1024 * 1024) {
      this.#output.drop("a Pi tool call beyond 16 MiB of running tools", type, name);
      return true;
    }
    this.#calls.set(id, { name: this.#output.clean.keep(name), tool, bytes });
    this.#bytes += bytes;
    this.#output.report({
      type: "item-added",
      key: `${this.#number}/tool/${id}`,
      content: { kind: "tool", tool, status: "running", duration: null },
    });
    return true;
  }

  #execution(record: Fields): boolean {
    const id = record.toolCallId;
    if (typeof id !== "string" || typeof record.toolName !== "string") return false;
    const call = this.#calls.get(id);
    if (!call || call.name !== this.#output.clean.keep(record.toolName)) return false;
    const key = `${this.#number}/tool/${id}`;
    const partial = record.type === "tool_execution_update";
    const result = partial ? record.partialResult : record.result;
    if (!fields(result)) return false;
    const text = resultText(result);
    if (text === undefined) return false;
    if (partial) {
      if ("output" in call.tool) this.#output.report({ type: "text-appended", key, text });
      return true;
    }
    if (typeof record.isError !== "boolean") return false;
    this.#bytes -= call.bytes;
    this.#calls.set(id, null);
    this.#output.report({
      type: "item-changed",
      key,
      content: {
        kind: "tool",
        tool: finishedTool(call.name, call.tool, result, text),
        duration: null,
        status: record.isError ? "failed" : "done",
      },
    });
    return true;
  }
}

import { z } from "zod";
import { fields as isObject } from "./opencode-http.ts";
import { OpenCodeUsage } from "./opencode-usage.ts";
import { OpenCodeCompactions } from "./opencode-compaction.ts";
import { todoWritePlan } from "./plan.ts";
import type { ItemContent, Tool } from "@whaleshark/protocol";
import type { AdapterEvent, AdapterOpenOptions, ReportedTurnEnd } from "./adapter.ts";
import type { TextCleaner } from "./clean-text.ts";
import { maxContentBytes, jsonTextBytes, takeStart } from "./item-size.ts";
import {
  errorMessage,
  fields,
  outputText,
  startTool,
  text,
  toolResult,
  type Fields,
} from "./opencode-tools.ts";

type Sink = Pick<AdapterOpenOptions, "report" | "log" | "drop" | "clean">;
type Group = "text" | "reasoning";
/** The input as OpenCode gave it. `live` says that it came with the call, not from the history. */
export type ShellCall = { input: Fields; live: boolean };
type ToolCall = { name: string; tool: Tool; plan: AdapterEvent | null; shell?: ShellCall };
type TextPart = {
  text: string;
  bytes: number;
  length: number;
  rebuilt: boolean;
  replay?: { remaining: string; bufferedOnly: boolean };
};
type OpenPart = TextPart | ToolCall;

const maxParts = 1000;

function append(part: TextPart, delta: string): void {
  part.length += delta.length;
  const kept = takeStart(delta, maxContentBytes - part.bytes);
  part.text += kept;
  part.bytes += jsonTextBytes(kept);
}

function id(value: unknown): string {
  const result = text(value);
  if (!result.length || result.length > 1024) throw new Error("Invalid OpenCode id");
  return result;
}

function messageID(value: unknown): string {
  const result = id(value);
  if (!result.startsWith("msg_")) throw new Error("Invalid OpenCode message id");
  return result;
}

function modelName(value: unknown, clean: TextCleaner): string {
  const model = fields(value);
  text(model.providerID);
  return clean.cut(text(model.id));
}

function textKey(message: string, group: Group, ordinal: unknown): string {
  if (typeof ordinal !== "number" || !Number.isSafeInteger(ordinal) || ordinal < 0) {
    throw new Error("Invalid OpenCode ordinal");
  }
  return JSON.stringify([message, group, ordinal]);
}

function toolKey(message: string, callID: unknown): string {
  return JSON.stringify([message, "tool", id(callID)]);
}

const limitErrors = new Set([
  "provider.quota",
  "provider.free-limit",
  "provider.go-limit",
  "provider.budget-limit",
  "provider.model-budget-limit",
  "provider.chatgpt-limit",
  "provider.chatgpt-workspace-limit",
]);

const resetDate = z.iso.datetime({ offset: true });

function resetTime(error: Fields, created: unknown) {
  if (isObject(error.response) && typeof error.response.body === "string") {
    let body: unknown;
    try {
      body = JSON.parse(error.response.body);
    } catch {
      body = null;
    }
    if (isObject(body)) {
      const reset = resetDate.safeParse(isObject(body.error) ? body.error.resetsAt : body.resetsAt);
      if (reset.success) {
        const at = Date.parse(reset.data);
        if (at >= 0) return at;
      }
    }
  }
  // OpenCode accepts retry delays up to 45 days, relative to the failure.
  const delay = error.retryAfterMs;
  if (
    typeof created === "number" &&
    Number.isSafeInteger(created) &&
    created >= 0 &&
    typeof delay === "number" &&
    Number.isSafeInteger(delay) &&
    delay >= 0 &&
    delay <= 45 * 86_400_000 &&
    Number.isSafeInteger(created + delay)
  )
    return created + delay;
  return null;
}

function failure(value: unknown, created: unknown, clean: TextCleaner): ReportedTurnEnd {
  const error = fields(value);
  return {
    outcome: "failed",
    error: clean.line(errorMessage(error), 2000),
    ...(limitErrors.has(text(error.type)) && { limit: { resetsAt: resetTime(error, created) } }),
  };
}

export class OpenCodeTurn {
  #sink: Sink;
  readonly usage: OpenCodeUsage;
  #open = new Map<string, OpenPart>();
  #finished = new Set<string>();
  #step?: { id: string; model: string };
  #ended = false;
  #declined = new Set<string>();

  declined(source?: Fields) {
    if (typeof source?.id !== "string" || !source.id || source.id.length > 1024) return;
    if (source.messageID === undefined) this.#declined.add(source.id);
    else if (typeof source.messageID === "string" && source.messageID.length <= 1024)
      this.#declined.add(toolKey(source.messageID, source.id));
  }

  /** The running shell call that a permission names as its source. */
  shellCall(source?: Fields): ShellCall | undefined {
    if (typeof source?.id !== "string" || typeof source.messageID !== "string") return;
    const call = this.#open.get(JSON.stringify([source.messageID, "tool", source.id]));
    return call && "tool" in call ? call.shell : undefined;
  }

  readonly compactions: OpenCodeCompactions;
  constructor(sink: Sink, manual = false) {
    this.compactions = new OpenCodeCompactions(sink.report, sink.clean, manual);
    this.#sink = sink;
    this.usage = new OpenCodeUsage(sink);
  }

  end(result: ReportedTurnEnd): void {
    if (this.#ended) return;
    this.#ended = true;
    this.#open.clear();
    this.#finished.clear();
    this.usage.report();
    this.#sink.report({ type: "turn-ended", ...this.compactions.end(result) });
  }

  event(type: string, data: Fields, buffered = false, seq?: unknown, created?: unknown): void {
    if (this.#ended) return;
    try {
      switch (type) {
        case "session.idle":
        case "session.execution.succeeded":
          return this.end({ outcome: "done" });
        case "session.execution.interrupted":
          if (!["user", "shutdown", "superseded", "inactivity"].includes(text(data.reason))) break;
          return this.end({ outcome: "interrupted" });
        case "session.execution.failed":
          return this.end(failure(data.error, created, this.#sink.clean));
        case "session.compaction.started":
          return this.compactions.event("running", data, buffered, seq, created);
        case "session.compaction.ended":
          return this.compactions.event("done", data, buffered, seq, created);
        case "session.compaction.failed":
          return this.compactions.event("failed", data, buffered, seq, created);
        case "session.compaction.delta":
        case "session.usage.updated":
        case "session.usage.recorded":
        case "session.inbox.cancelled":
          return;
        case "session.step.started":
          this.#step = {
            id: messageID(data.assistantMessageID),
            model: modelName(data.model, this.#sink.clean),
          };
          this.usage.record(
            this.#step.id,
            { model: data.model },
            buffered ? "buffered" : "live",
            seq,
            created,
          );
          return;
        case "session.text.started":
        case "session.text.delta":
        case "session.text.ended":
          return this.#fragment("text", type, data, buffered);
        case "session.reasoning.started":
        case "session.reasoning.delta":
        case "session.reasoning.ended":
          return this.#fragment("reasoning", type, data, buffered);
        case "session.tool.input.started":
        case "session.tool.input.delta":
        case "session.tool.input.ended":
        case "session.tool.called":
        case "session.tool.progress":
        case "session.tool.success":
        case "session.tool.failed":
          return this.#toolEvent(type, data);
        case "session.step.ended":
        case "session.step.failed":
          if (data.tokens !== undefined || data.cost !== undefined)
            this.usage.record(
              messageID(data.assistantMessageID),
              data,
              buffered ? "buffered" : "live",
              seq,
              created,
            );
          return;
        case "session.step.streamed":
        case "session.step.first-token":
        case "session.tool.durable":
        case "session.status":
        case "session.inbox.enqueued":
        case "session.inbox.delivered":
          return;
        default:
          return this.#sink.drop("an unknown OpenCode event");
      }
    } catch {
      return this.#sink.drop("a malformed OpenCode event");
    }
    this.#sink.drop("a malformed OpenCode turn end");
  }

  #publish(key: string, content: ItemContent, part?: OpenPart): void {
    if (this.#finished.has(key)) return;
    const known = this.#open.has(key);
    if (part === undefined) {
      this.#open.delete(key);
      if (this.#finished.size < maxParts) this.#finished.add(key);
    } else {
      if (!known && this.#open.size >= maxParts)
        return this.#sink.drop("too many open OpenCode parts");
      this.#open.set(key, part);
    }
    this.#sink.report({ type: known ? "item-changed" : "item-added", key, content });
  }

  continuesText(type: string, data: Fields): boolean {
    const group = type.startsWith("session.text.")
      ? "text"
      : type.startsWith("session.reasoning.")
        ? "reasoning"
        : undefined;
    if (!group) return false;
    try {
      return this.#open.has(textKey(messageID(data.assistantMessageID), group, data.ordinal));
    } catch {
      return false;
    }
  }

  #fragment(group: Group, type: string, data: Fields, buffered: boolean): void {
    const message = messageID(data.assistantMessageID);
    const key = textKey(message, group, data.ordinal);
    if (this.#finished.has(key)) return;
    if (type.endsWith(".started")) {
      const current = this.#open.get(key);
      if (current && "length" in current && current.rebuilt)
        current.replay = { remaining: current.text, bufferedOnly: false };
      return;
    }
    const model = this.#step?.id === message ? this.#step.model : null;
    if (type.endsWith(".ended")) return this.#text(key, group, model, text(data.text));
    let delta = text(data.delta);
    if (!this.#open.has(key)) this.#text(key, group, model, "", "streaming");
    const current = this.#open.get(key);
    if (!current || "tool" in current) return;
    const replay = current.replay;
    if (replay && (buffered || !replay.bufferedOnly)) {
      if (replay.remaining.startsWith(delta)) {
        replay.remaining = replay.remaining.slice(delta.length);
        replay.bufferedOnly = false;
        return;
      }
      if (delta.startsWith(replay.remaining)) delta = delta.slice(replay.remaining.length);
    }
    current.replay = undefined;
    append(current, delta);
    this.#sink.report({ type: "text-appended", key, text: delta });
  }

  #text(
    key: string,
    group: Group,
    model: string | null,
    value: string,
    source?: "streaming" | "rebuilt" | "completed",
  ): void {
    const current = this.#open.get(key);
    const previous = current && "length" in current ? current : undefined;
    const streaming = source === "streaming" || source === "rebuilt";
    if (previous && (previous.rebuilt || source) && previous.length > value.length) {
      previous.rebuilt = true;
      previous.replay = undefined;
      if (streaming || previous.text.length !== previous.length) return;
      value = previous.text;
    }
    let part: TextPart | undefined;
    if (streaming) {
      part = { text: "", bytes: 0, length: 0, rebuilt: source === "rebuilt" };
      append(part, value);
      // OpenCode overlays live text in a snapshot, including deltas already queued on the new stream.
      if (part.rebuilt)
        part.replay = { remaining: part.text.slice(previous?.length ?? 0), bufferedOnly: true };
    }
    this.#publish(
      key,
      group === "text"
        ? { kind: "agent", author: "OpenCode", model, text: value, streaming }
        : { kind: "thinking", text: value, streaming },
      part,
    );
  }

  #toolEvent(type: string, data: Fields): void {
    const key = toolKey(messageID(data.assistantMessageID), data.id);
    if (this.#finished.has(key)) return;
    const call = this.#open.get(key);
    if (type === "session.tool.input.started") {
      const name = id(data.name);
      if (!call) this.#running(key, this.#call(name, undefined));
      return;
    }
    if (!call || !("tool" in call)) return this.#sink.drop("an OpenCode tool event without a call");
    if (type === "session.tool.input.delta" || type === "session.tool.input.ended") {
      text(type === "session.tool.input.delta" ? data.delta : data.text);
      return;
    }
    if (type === "session.tool.progress") {
      fields(data.metadata);
      return;
    }
    if (typeof data.executed !== "boolean")
      return this.#sink.drop("an invalid OpenCode tool event");
    if (type === "session.tool.called") {
      return this.#running(key, this.#call(call.name, fields(data.input), true));
    }
    this.#result(key, call, type === "session.tool.success", data);
  }

  #result(key: string, call: ToolCall, success: boolean, data: Fields): void {
    const output = success ? outputText(data.content) : errorMessage(data.error);
    const metadata = data.metadata === undefined ? {} : fields(data.metadata);
    const tool = toolResult(call.tool, output, metadata, this.#sink.log);
    const declined = this.#declined.has(key) || this.#declined.has(id(data.id));
    const status = success ? "done" : declined ? "declined" : "failed";
    this.#publish(key, { kind: "tool", tool, status, duration: null });
    if (success && call.plan) this.#sink.report(call.plan);
  }

  #call(name: string, input: Fields | undefined, live = false): ToolCall {
    return {
      name,
      tool: startTool(name, input, this.#sink.clean),
      plan: name === "todowrite" ? todoWritePlan(input) : null,
      ...(input && (name === "shell" || name === "bash") && { shell: { input, live } }),
    };
  }

  #running(key: string, call: ToolCall): void {
    const fitted = this.#sink.clean.keepContent({
      kind: "tool",
      tool: call.tool,
      status: "running",
      duration: null,
    });
    if (fitted.kind === "tool") this.#publish(key, fitted, { ...call, tool: fitted.tool });
  }

  /** Reads the current prompt's messages, oldest first. */
  rebuild(messages: unknown[]): void {
    let remaining = maxParts;

    for (const value of messages) {
      if (this.#ended) return;
      try {
        const message = fields(value);
        if (message.type === "idle") {
          if (message.outcome === "succeeded") return this.end({ outcome: "done" });
          if (message.outcome === "interrupted") return this.end({ outcome: "interrupted" });
          if (message.outcome === "failed")
            return this.end(
              message.error === undefined
                ? { outcome: "failed", error: "OpenCode reported an error." }
                : failure(
                    message.error,
                    isObject(message.time) ? message.time.created : undefined,
                    this.#sink.clean,
                  ),
            );
          this.#sink.drop("an invalid OpenCode idle message");
          continue;
        }
        if (message.type === "compaction") {
          if (
            message.status === "completed" ||
            message.status === "running" ||
            message.status === "failed"
          )
            this.compactions.history(
              message,
              message.status === "completed" ? "done" : message.status,
            );
          continue;
        }
        if (message.type !== "assistant") continue;
        const messageId = messageID(message.id);
        this.usage.record(
          messageId,
          message,
          "history",
          isObject(message.durable) ? message.durable.seq : message.seq,
          isObject(message.time) ? message.time.completed : undefined,
        );
        const model = modelName(message.model, this.#sink.clean);
        const completed = typeof fields(message.time).completed === "number";
        if (!Array.isArray(message.content)) throw new Error("Invalid OpenCode message");
        this.#step = { id: messageId, model };
        const ordinals = { text: 0, reasoning: 0 };
        for (const item of message.content) {
          if (remaining <= 0) {
            if (remaining === 0) this.#sink.drop("too many OpenCode parts to rebuild");
            remaining = -1;
            break;
          }
          remaining--;
          try {
            const part = fields(item);
            if (part.type === "tool") this.#rebuildTool(messageId, part);
            else if (part.type === "text" || part.type === "reasoning") {
              const key = textKey(messageId, part.type, ordinals[part.type]++);
              this.#text(
                key,
                part.type,
                model,
                text(part.text),
                completed ? "completed" : "rebuilt",
              );
            } else this.#sink.drop("an unknown OpenCode part");
          } catch {
            this.#sink.drop("a malformed OpenCode part");
          }
        }
      } catch {
        this.#sink.drop("a malformed OpenCode message");
      }
    }
  }

  #rebuildTool(message: string, part: Fields): void {
    const key = toolKey(message, part.id);
    if (this.#finished.has(key)) return;
    const name = id(part.name);
    const state = fields(part.state);
    const running = state.status === "running" || state.status === "streaming";
    if (!running && state.status !== "completed" && state.status !== "error") {
      return this.#sink.drop("an unknown OpenCode tool state");
    }
    const call = this.#call(name, state.status === "streaming" ? undefined : fields(state.input));
    if (running) return this.#running(key, call);
    this.#result(key, call, state.status === "completed", { ...state, id: part.id });
  }
}

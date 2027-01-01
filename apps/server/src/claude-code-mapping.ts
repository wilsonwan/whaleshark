import { ClaudeCodeBackground } from "./claude-code-background.ts";
import type { TerminalReason } from "@anthropic-ai/claude-agent-sdk";
import { diffLines } from "./claude-code-permissions.ts";
import { boundedId, ClaudeCodeTasks } from "./claude-code-tasks.ts";
import type { SessionClock } from "./timeline.ts";
import { ClaudeCodeUsage } from "./claude-code-usage.ts";
import type { AdapterEvent, ReportedTurnEnd, UsageSoFar } from "./adapter.ts";
import {
  maxCompactionErrorLength,
  maxNoticeLength,
  type DiffLine,
  type Hunk,
  type ItemContent,
  type Tool,
  type ToolStatus,
} from "@whaleshark/protocol";
import type { TextCleaner } from "./clean-text.ts";
import { todoWritePlan } from "./plan.ts";

export const claudeCodeAuthor = "Claude Code";

export interface MappingSink {
  replayingHistory?: boolean;
  clean: TextCleaner;
  clock?: SessionClock;
  inTurn?(): boolean;
  /**
   * Claude Code works while no turn runs. Returns whether it may: the rest of its turn is discarded
   * otherwise.
   */
  ownTurn?(): boolean;
  usageSoFar?: UsageSoFar | null;
  limitMessage?(message: Fields): void;
  report(event: AdapterEvent): void;
  /** Something unreadable: counted and logged by the server as a dropped event. */
  drop(reason: string): void;
  /**
   * The version and the permission mode Claude Code named in its `system` `init` message. It
   * returns a text for people when the mode is not the one the session runs in: the mapping then
   * fails the turn with it and discards the rest of the turn.
   */
  init(version: string, permissionMode: unknown, details: InitDetails): string | undefined;
  startupFailed(reason: string, text: string): void;
  consumed(uuids: readonly unknown[]): void;
  commands(list: readonly unknown[]): void;
  /** Called before the compaction's trigger is read, so that `compactionAsked` can still be called. */
  compactionStarting(): void;
  compactionEnded(): void;
}

export interface InitDetails {
  capabilities: unknown;
  terminalCommands: unknown;
}

type Fields = Readonly<Record<string, unknown>>;
type Group = "text" | "thinking";
type TextStatus = "streaming" | "final";

interface MessageState {
  model: string | null;
  partial: Map<number, { key: string; group: Group }>;
  partialCount: Record<Group, number>;
  completeCount: Record<Group, number>;
  keys: string[];
  stopped: boolean;
}

interface ToolCall {
  shown?: boolean;
  name: string;
  tool: Tool;
  plan: AdapterEvent | null;
  finished: boolean;
}

const maxRefusedCalls = 1024;

/** The most messages whose complete form has not arrived that the mapping keeps state for. */
export const maxOpenMessages = 64;
const maxSummaryLength = 200;
const syntheticModel = "<synthetic>";
export const compactionFailedText = "Compaction failed";
export const compactCommand = "/compact";
const unknownError = "Claude Code reported an error";
const terminalErrors: Partial<Record<TerminalReason, string>> = {
  blocking_limit: "Claude Code reached a limit and could not continue.",
  rapid_refill_breaker: "Claude Code stopped because its context filled up again too quickly.",
  prompt_too_long: "The prompt was too long for Claude Code.",
  image_error: "Claude Code could not process an image.",
  model_error: "Claude Code could not get a response from the model.",
  api_error: "Claude Code could not complete the API request.",
  malformed_tool_use_exhausted: "Claude Code could not make a valid tool call after retrying.",
  max_turns: "Claude Code reached its turn limit.",
  budget_exhausted: "Claude Code reached its spending limit.",
  five_hour_line_reached: "Claude Code reached its five-hour usage limit.",
  structured_output_retry_exhausted:
    "Claude Code could not produce the requested format after retrying.",
  tool_deferred_unavailable: "Claude Code could not defer the tool call.",
  turn_setup_failed: "Claude Code could not start the turn.",
};
const summaryFields = [
  "description",
  "subject",
  "skill",
  "url",
  "file_path",
  "notebook_path",
  "path",
  "pattern",
  "query",
  "command",
  "prompt",
];
const silentTypes = new Set([
  "tool_progress",
  "auth_status",
  "tool_use_summary",
  "keep_alive",
  "command_lifecycle",
]);

/** It holds the state of one session's stream, runs no process and never throws. */
export class ClaudeCodeMapping {
  #sink: MappingSink;
  readonly tasks: ClaudeCodeTasks;
  readonly background: ClaudeCodeBackground;
  #usage: ClaudeCodeUsage;
  #messages = new Map<string, MessageState>();
  #streamingMessage: string | null = null;
  #textItems = new Map<string, TextStatus>();
  #tools = new Map<string, ToolCall>();
  #interrupted = false;
  #discarding = false;
  #refused = new Set<string>();
  #compactionAsked = false;
  #manualFailure?: string;
  #compaction: { key: string; trigger: CompactionTrigger } | undefined;
  #compactions = 0;
  #localOutputs = 0;
  #notices = 0;

  constructor(sink: MappingSink) {
    this.#sink = sink;
    this.tasks = new ClaudeCodeTasks((event) => sink.report(event), sink.clean, sink.clock);
    this.background = new ClaudeCodeBackground({
      report: (works) => sink.report({ type: "background", works }),
      clean: sink.clean,
      clock: sink.clock,
      command: (id) => {
        const tool = this.#tools.get(id)?.tool;
        return tool?.kind === "command" ? tool.command : undefined;
      },
      subagent: (id, run) => this.tasks.keyOf(id, run),
    });
    this.#usage = new ClaudeCodeUsage(sink.usageSoFar);
  }

  inheritUsage(session: { total_cost_usd: number; model_usage: unknown }): void {
    this.#usage.result(
      { total_cost_usd: session.total_cost_usd, modelUsage: session.model_usage },
      this.#sink,
      "baseline",
    );
  }

  /** Never throws. */
  message(message: unknown): void {
    try {
      this.#map(message);
    } catch {
      this.#sink.drop("a message that could not be mapped");
    }
  }

  /** The running turn was asked to interrupt: its `result` ends it as interrupted. */
  interruptRequested(): void {
    this.#interrupted = true;
  }

  turnEndedWithoutResult(): void {
    this.#reset();
  }

  compactionAsked(): void {
    this.#compactionAsked = true;
  }

  /**
   * A person refused the tool call with this id. When Claude Code then reports the call as an
   * error, the call is `declined`, not `failed`.
   */
  refusedByPerson(toolUseId: string): void {
    if (toolId(toolUseId) === undefined) return;
    if (this.#refused.size >= maxRefusedCalls) {
      const [oldest] = this.#refused;
      if (oldest !== undefined) this.#refused.delete(oldest);
    }
    this.#refused.add(toolUseId);
  }

  #map(message: unknown): void {
    if (!isObject(message)) return this.#sink.drop("a message that is not an object");
    if (message.type === "system" && message.subtype === "background_tasks_changed")
      return this.background.message(message);
    if (
      message.type === "system" &&
      typeof message.subtype === "string" &&
      message.subtype.startsWith("task_")
    ) {
      const tool = toolId(message.tool_use_id);
      if (!this.#discarding)
        this.tasks.message(
          message,
          this.#sink.inTurn?.() ?? true,
          !!tool && this.#tools.get(tool)?.shown === true,
        );
      return this.background.message(message);
    }
    if (this.#discarding) return this.#discard(message);
    if (message.parent_tool_use_id !== undefined && message.parent_tool_use_id !== null) {
      const parent = toolId(message.parent_tool_use_id);
      const inner = message.message;
      if (
        parent &&
        isObject(inner) &&
        Array.isArray(inner.content) &&
        (message.type === "assistant" || message.type === "user")
      )
        this.tasks.nested(
          parent,
          inner.content,
          message.type === "assistant",
          message.type === "assistant" ? modelName(inner.model, this.#sink.clean) : null,
        );
      if (message.type === "user") this.#user(message, true);
      return;
    }
    const type = message.type;
    if ((type === "stream_event" || type === "assistant") && this.#sink.inTurn?.() === false) {
      this.#discarding = this.#sink.ownTurn?.() === false;
      if (this.#discarding) return;
    }
    if (type === "rate_limit_event") return this.#sink.limitMessage?.(message);
    if (type === "conversation_reset") {
      this.#usage.resetTotals(this.#sink);
      return this.#echoed(message);
    }
    if (type === "assistant" && message.error === "rate_limit") this.#sink.limitMessage?.(message);
    if (type === "stream_event" || type === "assistant" || type === "result") this.#echoed(message);
    if (type === "stream_event") return this.#streamEvent(message);
    if (type === "assistant") return this.#assistant(message);
    if (type === "user") return this.#user(message);
    if (type === "system") return this.#system(message);
    if (type === "result") return this.#result(message);
    if (type === "prompt_suggestion") return this.#suggestion(message);
    if (typeof type === "string" && silentTypes.has(type)) return;
    this.#sink.drop("a message of an unknown type");
  }

  /** Claude Code writes a turn's suggestion after its `result`, so one in a turn is of the turn before. */
  #suggestion(message: Fields): void {
    if (typeof message.suggestion !== "string")
      return this.#sink.drop("a prompt suggestion without text");
    if (this.#sink.inTurn?.()) return;
    this.#sink.report({ type: "prompt-suggestion", text: message.suggestion });
  }

  #discard(message: Fields): void {
    if (message.type !== "result") return;
    this.#usage.result(message, this.#sink, "late");
    this.#discarding = false;
    this.#reset();
  }

  #reset(interrupted = this.#interrupted): void {
    this.tasks.endTurn(interrupted);
    this.#messages.clear();
    this.#streamingMessage = null;
    this.#textItems.clear();
    this.#tools.clear();
    this.#refused.clear();
    this.#interrupted = false;
    this.#manualFailure = undefined;
    this.#compactionAsked = false;
    this.#compaction = undefined;
  }

  // The CLI also echoes UUIDs on init and status, where the SDK does not declare them.
  #echoed(message: Fields): void {
    const { user_message_uuids: list, user_message_uuid: single } = message;
    if (Array.isArray(list)) this.#sink.consumed(list as unknown[]);
    else if (typeof single === "string") this.#sink.consumed([single]);
  }

  #state(id: string): MessageState {
    let state = this.#messages.get(id);
    if (!state) {
      if (this.#messages.size >= maxOpenMessages) {
        const [oldest] = this.#messages.keys();
        if (oldest !== undefined) this.#forget(oldest);
      }
      state = {
        model: null,
        partial: new Map(),
        partialCount: { text: 0, thinking: 0 },
        completeCount: { text: 0, thinking: 0 },
        keys: [],
        stopped: false,
      };
      this.#messages.set(id, state);
    }
    return state;
  }

  #forget(id: string): void {
    const state = this.#messages.get(id);
    if (!state) return;
    for (const key of state.keys) this.#textItems.delete(key);
    this.#messages.delete(id);
    if (this.#streamingMessage === id) this.#streamingMessage = null;
  }

  #forgetWhenComplete(id: string, state: MessageState): void {
    const { partialCount, completeCount } = state;
    if (
      state.stopped &&
      completeCount.text >= partialCount.text &&
      completeCount.thinking >= partialCount.thinking
    ) {
      this.#forget(id);
    }
  }

  #messageStop(): void {
    const id = this.#streamingMessage;
    const state = id === null ? undefined : this.#messages.get(id);
    if (id === null || state === undefined) return;
    state.stopped = true;
    this.#forgetWhenComplete(id, state);
  }

  #streamEvent(message: Fields): void {
    const event = message.event;
    if (!isObject(event)) return this.#sink.drop("a partial message without an event");
    switch (event.type) {
      case "message_start":
        return this.#messageStart(event);
      case "content_block_start":
        return this.#blockStart(event);
      case "content_block_delta":
        return this.#blockDelta(event);
      case "message_stop":
        return this.#messageStop();
      case "content_block_stop":
      case "message_delta":
      case "ping":
        return;
      default:
        return this.#sink.drop("a partial message event of an unknown type");
    }
  }

  #messageStart(event: Fields): void {
    const started = event.message;
    const id = isObject(started) ? messageId(started.id) : undefined;
    if (!isObject(started) || id === undefined) {
      return this.#sink.drop("a message start without a usable message");
    }
    const state = this.#state(id);
    state.model = modelName(started.model, this.#sink.clean) ?? state.model;
    this.#streamingMessage = id;
  }

  #blockStart(event: Fields): void {
    const block = event.content_block;
    const index = count(event.index);
    if (index === undefined || !isObject(block) || typeof block.type !== "string") {
      return this.#sink.drop("a block start that does not match its schema");
    }
    const group = blockGroup(block.type);
    if (group === undefined) return;
    const id = this.#streamingMessage;
    if (id === null) return this.#sink.drop("a block start before its message start");
    const state = this.#state(id);
    const key = nextKey(id, state.partialCount, group);
    state.partial.set(index, { key, group });
    if (this.#textItems.has(key)) return;
    this.tasks.resumed();
    const streaming = block.type !== "redacted_thinking";
    this.#textItems.set(key, streaming ? "streaming" : "final");
    state.keys.push(key);
    this.#sink.report({
      type: "item-added",
      key,
      content: textContent(group, state.model, "", streaming),
    });
  }

  #blockDelta(event: Fields): void {
    const delta = event.delta;
    const index = count(event.index);
    if (index === undefined || !isObject(delta) || typeof delta.type !== "string") {
      return this.#sink.drop("a block delta that does not match its schema");
    }
    switch (delta.type) {
      case "signature_delta":
      case "input_json_delta":
      case "citations_delta":
        return;
      case "text_delta":
        return this.#appendDelta(index, "text", delta.text);
      case "thinking_delta":
        return this.#appendDelta(index, "thinking", delta.thinking);
      default:
        return this.#sink.drop("a block delta of an unknown type");
    }
  }

  #appendDelta(index: number, group: Group, text: unknown): void {
    const id = this.#streamingMessage;
    const block = id === null ? undefined : this.#messages.get(id)?.partial.get(index);
    if (typeof text !== "string" || block === undefined || block.group !== group) {
      return this.#sink.drop("a block delta that does not match its schema");
    }
    if (this.#textItems.get(block.key) !== "streaming" || text === "") return;
    this.#sink.report({ type: "text-appended", key: block.key, text });
  }

  #assistant(message: Fields): void {
    const inner = message.message;
    const id = isObject(inner) ? messageId(inner.id) : undefined;
    if (!isObject(inner) || id === undefined || !Array.isArray(inner.content)) {
      return this.#sink.drop("an assistant message that does not match its schema");
    }
    const state = this.#state(id);
    state.model ??= modelName(inner.model, this.#sink.clean);
    for (const block of inner.content as unknown[]) this.#assistantBlock(id, state, block);
    this.#forgetWhenComplete(id, state);
  }

  #assistantBlock(id: string, state: MessageState, block: unknown): void {
    if (!isObject(block))
      return this.#sink.drop("an assistant message block that is not an object");
    switch (block.type) {
      case "text":
        if (typeof block.text !== "string") break;
        return this.#completeText(id, state, "text", block.text);
      case "thinking":
        if (block.thinking !== undefined && typeof block.thinking !== "string") break;
        return this.#completeText(id, state, "thinking", block.thinking ?? "");
      case "redacted_thinking":
        return this.#completeText(id, state, "thinking", "");
      case "tool_use":
        return this.#toolUse(block);
      case "server_tool_use":
        return;
      default:
        return this.#sink.drop("an assistant message block of an unknown type");
    }
    this.#sink.drop("an assistant message block that does not match its schema");
  }

  #completeText(id: string, state: MessageState, group: Group, text: string): void {
    this.tasks.resumed();
    const key = nextKey(id, state.completeCount, group);
    const status = this.#textItems.get(key);
    if (status === "final") return;
    if (status === undefined) state.keys.push(key);
    this.#textItems.set(key, "final");
    this.#sink.report({
      type: status === "streaming" ? "item-changed" : "item-added",
      key,
      content: textContent(group, state.model, text, false),
    });
  }

  #toolUse(block: Fields): void {
    const id = toolId(block.id);
    if (id === undefined || typeof block.name !== "string") {
      return this.#sink.drop("a tool call that does not match its schema");
    }
    if (this.#tools.has(id)) return;
    if (block.name !== "Agent") this.tasks.resumed();
    const input = isObject(block.input) ? block.input : {};
    const call: ToolCall = {
      name: block.name,
      plan: block.name === "TodoWrite" ? todoWritePlan(input) : null,
      tool: fitTool(startTool(block.name, input, this.#sink.clean), this.#sink.clean),
      finished: false,
    };
    this.#tools.set(id, call);
    const content = toolContent(call.tool, "running");
    const show = () => {
      call.shown = true;
      this.#sink.report({ type: "item-added", key: toolKey(id), content });
    };
    if (
      call.name !== "Agent" ||
      this.#sink.replayingHistory ||
      !this.tasks.hold(id, show, input.prompt)
    )
      show();
  }

  #user(message: Fields, nested = false): void {
    const inner = message.message;
    if (!isObject(inner)) {
      if (!nested) this.#sink.drop("a user message that does not match its schema");
      return;
    }
    if (!Array.isArray(inner.content)) return;
    const results = (inner.content as unknown[]).filter(
      (block): block is Fields => isObject(block) && block.type === "tool_result",
    );
    const structured = results.length === 1 ? message.tool_use_result : undefined;
    for (const result of results)
      this.#toolResult(result, structured, nested, toolId(message.parent_tool_use_id));
  }

  #toolResult(block: Fields, structured: unknown, nested: boolean, parent?: string): void {
    const id = toolId(block.tool_use_id);
    if (id === undefined) {
      if (!nested) this.#sink.drop("a tool result that does not match its schema");
      return;
    }
    const call = this.#tools.get(id);
    if (nested || !call) {
      if ((!nested || parent) && this.tasks.paired(id, parent))
        this.tasks.toolResult(id, resultText(block.content), block.is_error === true);
      else if (!nested) this.#sink.drop("a tool result for a tool call never seen");
      return;
    }
    if (call.finished) return;
    const failed = block.is_error === true;
    const text =
      call.name === "Agent" &&
      isObject(structured) &&
      structured.status === "completed" &&
      Array.isArray(structured.content)
        ? resultText(structured.content) || resultText(block.content)
        : resultText(block.content);
    // Claude Code answers a tool stopped by an interrupt with its own text about a rejection,
    // which is not the tool's output.
    const stopped = failed && this.#interrupted && !this.#refused.has(id);
    const applied = stopped
      ? { tool: call.tool, mismatch: false }
      : applyResult(call, text, failed ? undefined : structured);
    call.tool = fitTool(applied.tool, this.#sink.clean);
    call.finished = true;
    const refused = failed && this.#refused.has(id);
    this.#finishTool(
      id,
      call,
      stopped ? "cancelled" : refused ? "declined" : failed ? "failed" : "done",
      text,
    );
    if (applied.mismatch) {
      this.#sink.drop(`a structured result of ${call.name} that does not match its schema`);
    }
  }

  #system(message: Fields): void {
    if (message.subtype === "init") {
      if (typeof message.claude_code_version !== "string") {
        return this.#sink.drop("an init message that does not match its schema");
      }
      const failure = this.#sink.init(message.claude_code_version, message.permissionMode, {
        capabilities: message.capabilities,
        terminalCommands: message.terminal_slash_commands,
      });
      if (failure === undefined) return this.#echoed(message);
      this.#reset();
      this.#discarding = true;
      this.#sink.report({
        type: "turn-ended",
        outcome: "failed",
        error: failure,
        usagePending: true,
      });
      return;
    }
    switch (message.subtype) {
      case "api_retry":
        return this.#sink.limitMessage?.(message);
      case "thinking_tokens":
        return this.#echoed(message);
      case "permission_denied":
        return this.#permissionDenied(message);
      case "status":
        return this.#status(message);
      case "compact_boundary":
        return this.#compactBoundary(message);
      case "local_command_output":
        return this.#localOutput(message);
      case "informational":
        if (message.level === "info" && message.prevent_continuation !== true) return;
        return this.#notice(message.content);
      case "model_refusal_fallback":
      case "model_refusal_no_fallback":
        return this.#notice(message.content);
      case "notification":
        return this.#notice(message.text);
      case "commands_changed":
        if (!Array.isArray(message.commands)) {
          return this.#sink.drop("a list of commands that does not match its schema");
        }
        return this.#sink.commands(message.commands as unknown[]);
    }
  }

  #notice(content: unknown): void {
    if (this.#sink.inTurn?.() === false || typeof content !== "string") return;
    const text = this.#sink.clean.cut(content, maxNoticeLength);
    if (!/\S/u.test(text)) return;
    this.#sink.report({
      type: "item-added",
      key: `notice/${this.#notices++}`,
      content: { kind: "notice", text },
    });
  }

  #status(message: Fields): void {
    this.#echoed(message);
    if (message.compact_result === "failed") {
      const error =
        typeof message.compact_error === "string" && /\S/u.test(message.compact_error)
          ? this.#sink.clean.cut(message.compact_error, maxCompactionErrorLength)
          : compactionFailedText;
      const trigger = this.#openTrigger();
      if (trigger === "manual") this.#manualFailure = error;
      return this.#endCompaction("failed", { error }, trigger);
    }
    if (message.status !== "compacting" || this.#compaction !== undefined) return;
    this.#sink.compactionStarting();
    const trigger = this.#openTrigger();
    const key = this.#compactionKey();
    this.#compaction = { key, trigger };
    this.#sink.report({ type: "item-added", key, content: compactionContent(trigger, "running") });
  }

  #compactBoundary(message: Fields): void {
    const metadata = isObject(message.compact_metadata) ? message.compact_metadata : {};
    const trigger =
      metadata.trigger === "manual" || metadata.trigger === "auto"
        ? metadata.trigger
        : this.#openTrigger();
    this.#endCompaction(
      "done",
      {
        tokensBefore: count(metadata.pre_tokens) ?? null,
        tokensAfter: count(metadata.post_tokens) ?? null,
      },
      trigger,
    );
  }

  #openTrigger(): CompactionTrigger {
    if (this.#compaction !== undefined) return this.#compaction.trigger;
    const trigger = this.#compactionAsked ? "manual" : "auto";
    this.#compactionAsked = false;
    return trigger;
  }

  #compactionKey(): string {
    return `compaction/${this.#compactions++}`;
  }

  #endCompaction(status: "done" | "failed", fields: Fields, trigger: CompactionTrigger): void {
    const open = this.#compaction;
    this.#compaction = undefined;
    this.#sink.report({
      type: open === undefined ? "item-added" : "item-changed",
      key: open?.key ?? this.#compactionKey(),
      content: { ...compactionContent(trigger, status), ...fields },
    });
    this.#sink.compactionEnded();
  }

  #localOutput(message: Fields): void {
    if (typeof message.content !== "string") {
      return this.#sink.drop("a local command's output that does not match its schema");
    }
    this.#sink.report({
      type: "item-added",
      key: `local-output/${this.#localOutputs++}`,
      content: textContent("text", null, message.content, false),
    });
  }

  #permissionDenied(message: Fields): void {
    if (message.agent_id !== undefined && message.agent_id !== null) return;
    const id = toolId(message.tool_use_id);
    if (id === undefined || typeof message.message !== "string") {
      return this.#sink.drop("a permission denial that does not match its schema");
    }
    const call = this.#tools.get(id);
    if (!call) return this.#sink.drop("a permission denial for a tool call never seen");
    if (call.finished) return;
    call.tool = fitTool(
      "output" in call.tool ? { ...call.tool, output: message.message } : call.tool,
      this.#sink.clean,
    );
    call.finished = true;
    const byCheck = message.decision_reason_type === "classifier";
    this.#finishTool(id, call, "declined", message.message, byCheck);
  }

  #finishTool(
    id: string,
    call: ToolCall,
    status: ToolStatus,
    text: string,
    refusedByAgent = false,
  ): void {
    const show = () =>
      this.#sink.report({
        type: "item-changed",
        key: toolKey(id),
        content: toolContent(call.tool, status),
        ...(refusedByAgent && { refusedByAgent }),
      });
    if (call.name === "Agent" && !call.shown)
      this.tasks.toolResult(id, text, status !== "done", show);
    else show();
    if (status === "done" && call.plan) this.#sink.report(call.plan);
    call.plan = null;
  }

  #result(message: Fields): void {
    this.#usage.result(message, this.#sink);
    const end = this.#turnEnd(message);
    const reason = message.startup_failure_reason;
    if (end.outcome === "failed" && typeof reason === "string") {
      this.#sink.startupFailed(reason, end.error);
    }
    this.#reset(end.outcome === "interrupted");
    const { origin } = message;
    const own = isObject(origin) && origin.kind !== "human";
    this.#sink.report({ type: "turn-ended", ...end, ...(own && { own }) });
  }

  #turnEnd(message: Fields): ReportedTurnEnd {
    const reason = message.terminal_reason;
    if (this.#interrupted || reason === "aborted_streaming" || reason === "aborted_tools")
      return { outcome: "interrupted" };
    const failure =
      typeof reason === "string" && Object.hasOwn(terminalErrors, reason)
        ? terminalErrors[reason as TerminalReason]
        : undefined;
    const limit = reason === "five_hour_line_reached" ? { resetsAt: null } : undefined;
    if (message.subtype === "success" && message.is_error !== true) {
      const error = this.#manualFailure ?? failure;
      return error ? { outcome: "failed", error, ...(limit && { limit }) } : { outcome: "done" };
    }
    const error = resultError(message) ?? failure ?? unknownError;
    return { outcome: "failed", error, ...(limit && { limit }) };
  }
}

function resultError(message: Fields): string | undefined {
  // With an unchecked denial, a success result flagged as an error holds the assistant's reply.
  if (message.subtype === "success" && Array.isArray(message.permission_denials)) {
    for (const denial of message.permission_denials as unknown[]) {
      if (!isObject(denial) || typeof denial.auto_mode_unchecked !== "string") continue;
      if (denial.auto_mode_unchecked === "nobody_to_ask")
        return "Claude Code could not ask for approval, so it declined an action.";
      return "Auto mode could not check an action, so Claude Code declined it.";
    }
  }
  if (typeof message.result === "string" && /\S/u.test(message.result)) return message.result;
  if (!Array.isArray(message.errors)) return;
  const errors = (message.errors as unknown[]).filter(
    (error): error is string => typeof error === "string" && /\S/u.test(error),
  );
  return errors.length > 0 ? errors.join("\n") : undefined;
}

function isObject(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStrings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function absent(value: unknown): boolean {
  return value === undefined || value === null;
}

const messageId = boundedId;
const toolId = boundedId;

function modelName(value: unknown, clean: TextCleaner): string | null {
  return typeof value === "string" && value !== "" && value !== syntheticModel
    ? clean.cut(value)
    : null;
}

function blockGroup(type: string): Group | undefined {
  if (type === "text") return "text";
  if (type === "thinking" || type === "redacted_thinking") return "thinking";
  return undefined;
}

function nextKey(id: string, counts: Record<Group, number>, group: Group): string {
  const ordinal = counts[group];
  counts[group] = ordinal + 1;
  return `${id}/${group}/${ordinal}`;
}

function toolKey(id: string): string {
  return `tool/${id}`;
}

function textContent(group: Group, model: string | null, text: string, streaming: boolean) {
  return group === "text"
    ? { kind: "agent", author: claudeCodeAuthor, model, text, streaming }
    : { kind: "thinking", text, streaming };
}

type CompactionTrigger = "manual" | "auto";

function compactionContent(trigger: CompactionTrigger, status: "running" | "done" | "failed") {
  return { kind: "compaction", trigger, status, tokensBefore: null, tokensAfter: null };
}

export function isCompactCommand(text: string): boolean {
  return /^\/compact(?:\s|$)/u.test(text);
}

function toolContent(tool: Tool, status: ToolStatus): ItemContent {
  return { kind: "tool", tool, status, duration: null };
}

function fitTool(tool: Tool, clean: TextCleaner): Tool {
  const fitted = clean.fit(toolContent(tool, "running"));
  return fitted.kind === "tool" ? fitted.tool : tool;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content as unknown[]) {
    if (!isObject(block)) continue;
    if (block.type === "text" && typeof block.text === "string") parts.push(block.text);
    else if (block.type === "image") parts.push("[image]");
  }
  return parts.join("\n");
}

function startTool(name: string, input: Fields, clean: TextCleaner): Tool {
  const output = { output: null, outputTruncated: false };
  switch (name) {
    case "Bash":
      return { kind: "command", command: text(input.command), ...output, exitCode: null };
    case "Edit":
    case "Write":
      return {
        kind: "edit",
        changes: [
          {
            change: "modified",
            path: text(input.file_path),
            binary: false,
            hunks: [],
            linesOmitted: 0,
          },
        ],
        changesOmitted: 0,
      };
    case "Read":
      return { kind: "read", path: text(input.file_path), lines: inputLines(input) };
    case "Grep":
    case "Glob":
      return {
        kind: "search",
        query: text(input.pattern),
        path: typeof input.path === "string" ? input.path : null,
        results: null,
        ...output,
      };
    case "WebFetch":
      return { kind: "fetch", url: text(input.url), ...output };
    case "WebSearch":
      return { kind: "search", query: text(input.query), path: null, results: null, ...output };
    default:
      return {
        kind: "other",
        name,
        summary: summarise(input, clean),
        input: JSON.stringify(input),
        ...output,
      };
  }
}

function inputLines(input: Fields): { first: number; last: number } | null {
  const { offset, limit } = input;
  if (count(offset) === undefined || count(limit) === undefined) return null;
  if ((offset as number) < 1 || (limit as number) < 1) return null;
  return { first: offset as number, last: (offset as number) + (limit as number) - 1 };
}

function summarise(input: Fields, clean: TextCleaner): string | null {
  for (const field of summaryFields) {
    const value = input[field];
    if (typeof value !== "string" || !/\S/u.test(value)) continue;
    const trimmed = clean.whole(value).trimStart();
    const newline = trimmed.search(/[\r\n]/u);
    const line = newline === -1 ? trimmed : trimmed.slice(0, newline);
    return Array.from(line.slice(0, maxSummaryLength * 2))
      .slice(0, maxSummaryLength)
      .join("")
      .trimEnd();
  }
  return null;
}

interface Applied {
  tool: Tool;
  mismatch: boolean;
}

function applyResult(call: ToolCall, resultTextValue: string, structured: unknown): Applied {
  const tool = call.tool;
  const given = !absent(structured);
  const plain = (changed: Tool): Applied => ({ tool: changed, mismatch: false });
  switch (tool.kind) {
    case "command": {
      const parsed = given ? parseBash(structured) : undefined;
      return {
        tool: { ...tool, output: parsed ?? resultTextValue },
        mismatch: given && parsed === undefined,
      };
    }
    case "edit": {
      const parsed = given ? parseEdit(structured) : undefined;
      if (!parsed) return { tool, mismatch: given };
      const [change] = tool.changes;
      return plain({
        ...tool,
        changes: [
          { ...change!, change: parsed.created ? "added" : "modified", hunks: parsed.hunks },
        ],
      });
    }
    case "read": {
      const parsed = given ? parseRead(structured) : undefined;
      return { tool: parsed ? { ...tool, lines: parsed.lines } : tool, mismatch: given && !parsed };
    }
    case "search":
      return applySearch(call.name, tool, resultTextValue, given ? structured : undefined, given);
    default:
      return plain({ ...tool, output: resultTextValue });
  }
}

function applySearch(
  name: string,
  tool: Extract<Tool, { kind: "search" }>,
  resultTextValue: string,
  structured: unknown,
  given: boolean,
): Applied {
  const parse = name === "Grep" ? parseGrep : name === "Glob" ? parseGlob : undefined;
  if (!parse) return { tool: { ...tool, output: resultTextValue }, mismatch: false };
  const parsed = given ? parse(structured) : undefined;
  return {
    tool: parsed
      ? { ...tool, results: parsed.results, output: parsed.output }
      : { ...tool, output: resultTextValue },
    mismatch: given && parsed === undefined,
  };
}

function parseBash(value: unknown): string | undefined {
  if (!isObject(value) || typeof value.stdout !== "string" || typeof value.stderr !== "string") {
    return undefined;
  }
  return [value.stdout, value.stderr].filter((part) => part !== "").join("\n");
}

function parseEdit(value: unknown): { created: boolean; hunks: Hunk[] } | undefined {
  if (!isObject(value) || !Array.isArray(value.structuredPatch)) return undefined;
  if (!absent(value.type) && typeof value.type !== "string") return undefined;
  const hunks: Hunk[] = [];
  for (const raw of value.structuredPatch as unknown[]) {
    if (!isObject(raw) || !isStrings(raw.lines)) return undefined;
    const oldStart = count(raw.oldStart);
    const newStart = count(raw.newStart);
    if (oldStart === undefined || newStart === undefined) return undefined;
    hunks.push({ oldStart, newStart, lines: raw.lines.map(diffLine) });
  }
  const created = value.type === "create";
  if (created && hunks.length === 0) {
    const lines = diffLines("added", text(value.content));
    if (lines.length > 0) hunks.push({ oldStart: 0, newStart: 1, lines });
  }
  return { created, hunks };
}

function diffLine(line: string): DiffLine {
  const text = line.slice(1);
  if (line.startsWith("+")) return { kind: "added", text };
  if (line.startsWith("-")) return { kind: "removed", text };
  return { kind: "context", text };
}

function parseRead(value: unknown): { lines: { first: number; last: number } | null } | undefined {
  if (!isObject(value) || typeof value.type !== "string") return undefined;
  if (value.type !== "text") return { lines: null };
  const file = value.file;
  if (!isObject(file)) return undefined;
  const startLine = count(file.startLine);
  const numLines = count(file.numLines);
  const totalLines = count(file.totalLines);
  if (startLine === undefined || numLines === undefined || totalLines === undefined) {
    return undefined;
  }
  if (startLine === 1 && numLines === totalLines) return { lines: null };
  return { lines: { first: startLine, last: Math.max(startLine, startLine + numLines - 1) } };
}

interface SearchResult {
  results: number | null;
  output: string | null;
}

function parseGrep(value: unknown): SearchResult | undefined {
  if (!isObject(value)) return undefined;
  const { numMatches, numFiles, content, filenames } = value;
  if (!absent(numMatches) && count(numMatches) === undefined) return undefined;
  if (!absent(numFiles) && count(numFiles) === undefined) return undefined;
  if (!absent(content) && typeof content !== "string") return undefined;
  if (!absent(filenames) && !isStrings(filenames)) return undefined;
  return {
    results: count(numMatches) ?? count(numFiles) ?? null,
    output:
      typeof content === "string" ? content : isStrings(filenames) ? filenames.join("\n") : null,
  };
}

function parseGlob(value: unknown): SearchResult | undefined {
  if (!isObject(value)) return undefined;
  const { numFiles, filenames } = value;
  if (!absent(numFiles) && count(numFiles) === undefined) return undefined;
  if (!absent(filenames) && !isStrings(filenames)) return undefined;
  return {
    results: count(numFiles) ?? null,
    output: isStrings(filenames) ? filenames.join("\n") : null,
  };
}

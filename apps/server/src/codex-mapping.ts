import type { ItemContent, Tool, ToolStatus } from "@whaleshark/protocol";
import type { AdapterEvent, ReportedTurnEnd } from "./adapter.ts";
import { maxItemLines, readFileChange, type LineBudget } from "./codex-file-change.ts";
import { isFields, unknownErrorText, type Fields } from "./codex-rpc.ts";
import { cutString, fitContent, keepEnd, maxContentBytes } from "./item-size.ts";

export const codexAuthor = "Codex";

/** The most items that have started and not completed that a turn keeps track of. */
export const maxOpenItems = 1000;

/** The most output, in UTF-16 code units, held for all the commands that still run. */
export const maxHeldOutput = 32 * 1024 * 1024;

const maxIdLength = 256;
const maxSummaryLength = 200;
const maxRecentPieces = 1024;

export interface MappingSink {
  report(event: AdapterEvent): void;
  /** Something unreadable: counted and logged by the server as a dropped event. */
  drop(reason: string): void;
}

type ItemPhase = "started" | "completed";

interface ReadItem {
  content: ItemContent;
  /** Why a part of the item could not be read, when the rest of it is still shown. */
  problem?: string;
}

/** Gives undefined for an item whose fields do not match, and `nothing` for one with nothing to show. */
type ItemReader = (
  item: Fields,
  phase: ItemPhase,
  model: string | null,
) => ReadItem | "nothing" | undefined;

type DeltaTarget = "agentMessage" | "reasoning" | "commandExecution";

interface OpenItem {
  type: string;
  hasText: boolean;
  output: HeldOutput;
}

type TurnState =
  | { state: "none" }
  /** Codex may report a turn's first items before it answers `turn/start` with the turn's id. */
  | { state: "starting" }
  | { state: "running"; id: string };

const itemReaders: ReadonlyMap<string, ItemReader> = new Map<string, ItemReader>([
  ["agentMessage", readAgentMessage],
  ["reasoning", readReasoning],
  ["commandExecution", readCommand],
  ["fileChange", readFileChanges],
  ["mcpToolCall", readMcpCall],
  ["dynamicToolCall", readDynamicCall],
  ["collabAgentToolCall", readCollabCall],
  ["webSearch", readWebSearch],
  ["imageView", readImageView],
  ["contextCompaction", readCompaction],
]);

const unshownItems: ReadonlySet<string> = new Set([
  "userMessage",
  "plan",
  "enteredReviewMode",
  "exitedReviewMode",
  "functionCallOutput",
  "hookPrompt",
  "subAgentActivity",
  "sleep",
  "imageGeneration",
]);

const unshownNotifications: ReadonlySet<string> = new Set([
  "configWarning",
  "deprecationNotice",
  "guardianWarning",
  "item/autoApprovalReview/completed",
  "item/autoApprovalReview/started",
  "item/commandExecution/terminalInteraction",
  "item/fileChange/outputDelta",
  "item/fileChange/patchUpdated",
  "item/mcpToolCall/progress",
  "item/plan/delta",
  "item/reasoning/textDelta",
  "warning",
]);

const unshownNotificationGroups: ReadonlySet<string> = new Set([
  "account",
  "app",
  "autoApprovalReview",
  "command",
  "externalAgentConfig",
  "fs",
  "fuzzyFileSearch",
  "hook",
  "mcpServer",
  "model",
  "modelProvider",
  "process",
  "project",
  "rawResponse",
  "rawResponseItem",
  "remoteControl",
  "serverRequest",
  "skills",
  "thread",
  "turn",
  "windows",
  "windowsSandbox",
]);

/**
 * Turns the notifications of Codex's app server into the adapter's events, for the session's own
 * thread. It runs no process and never throws. What it holds is bounded, and is freed when the
 * turn ends.
 */
export class CodexMapping {
  #sink: MappingSink;
  #thread: string | undefined;
  #model: string | null = null;
  #turn: TurnState = { state: "none" };
  #lastTurn: string | undefined;
  #open = new Map<string, OpenItem>();
  #heldOutput = 0;
  #error: string | undefined;

  constructor(sink: MappingSink) {
    this.#sink = sink;
  }

  threadOpened(id: string, model: unknown): void {
    this.#thread = id;
    this.#model = typeof model === "string" && model !== "" ? cutString(model) : null;
  }

  turnStarting(): void {
    this.#reset();
    this.#turn = { state: "starting" };
  }

  /** `turn/start` gave the turn's id. From now on only that turn's notifications count. */
  turnStarted(id: string): void {
    this.#turn = { state: "running", id };
  }

  /** Codex refused to start the turn. */
  turnRefused(): void {
    this.#turn = { state: "none" };
    this.#reset();
  }

  /** Maps one notification. Never throws. */
  notification(method: string, params: unknown): void {
    try {
      this.#map(method, params);
    } catch {
      this.#sink.drop("a notification from Codex that could not be mapped");
    }
  }

  #map(method: string, params: unknown): void {
    switch (method) {
      case "item/started":
        return this.#item(params, "started");
      case "item/completed":
        return this.#item(params, "completed");
      case "item/agentMessage/delta":
        return this.#delta(params, "agentMessage");
      case "item/reasoning/summaryTextDelta":
        return this.#delta(params, "reasoning");
      case "item/reasoning/summaryPartAdded":
        return this.#summaryPart(params);
      case "item/commandExecution/outputDelta":
        return this.#delta(params, "commandExecution");
      case "error":
        return this.#errorReported(params);
      case "turn/completed":
        return this.#turnCompleted(params);
      default: {
        const [group = ""] = method.split("/", 1);
        if (unshownNotifications.has(method) || unshownNotificationGroups.has(group)) return;
        this.#sink.drop("a notification from Codex of an unknown type");
      }
    }
  }

  #reset(): void {
    this.#open.clear();
    this.#heldOutput = 0;
    this.#error = undefined;
  }

  /** Whether a notification is about another thread, or a turn other than the running one. */
  #foreign(thread: string, turn: string): boolean {
    if (thread !== this.#thread || this.#turn.state === "none") return true;
    return this.#turn.state === "running" ? turn !== this.#turn.id : turn === this.#lastTurn;
  }

  #item(params: unknown, phase: ItemPhase): void {
    const item = isFields(params) ? params.item : undefined;
    const thread = isFields(params) ? boundedId(params.threadId) : undefined;
    const turn = isFields(params) ? boundedId(params.turnId) : undefined;
    const id = isFields(item) ? boundedId(item.id) : undefined;
    if (!isFields(item) || thread === undefined || turn === undefined || id === undefined) {
      return this.#sink.drop("an item from Codex that does not match its schema");
    }
    if (this.#foreign(thread, turn)) return;
    const { type } = item;
    const reader = typeof type === "string" ? itemReaders.get(type) : undefined;
    if (typeof type !== "string" || reader === undefined) {
      if (typeof type === "string" && unshownItems.has(type)) return;
      return this.#sink.drop("an item from Codex of an unknown type");
    }
    const read = reader(item, phase, this.#model);
    if (read === undefined) {
      return this.#sink.drop("an item from Codex that does not match its schema");
    }
    if (read === "nothing") return;
    const key = itemKey(turn, id);
    if (phase === "started") this.#started(key, type, read);
    else this.#completed(key, read);
  }

  #started(key: string, type: string, read: ReadItem): void {
    if (this.#open.has(key)) return this.#sink.drop("an item from Codex that started twice");
    if (this.#open.size >= maxOpenItems) {
      return this.#sink.drop(`an item from Codex past the ${maxOpenItems} open at once`);
    }
    this.#open.set(key, { type, hasText: false, output: new HeldOutput() });
    this.#sink.report({ type: "item-added", key, content: fit(read.content) });
  }

  #completed(key: string, read: ReadItem): void {
    const open = this.#open.get(key);
    const content = open === undefined ? read.content : withHeldOutput(read.content, open.output);
    if (open !== undefined) {
      this.#heldOutput -= open.output.length;
      this.#open.delete(key);
    }
    this.#sink.report({
      type: open === undefined ? "item-added" : "item-changed",
      key,
      content: fit(content),
    });
    if (read.problem !== undefined) this.#sink.drop(read.problem);
  }

  /** The open item a delta is for, or undefined when the delta is not used. */
  #deltaTarget(params: unknown, type: DeltaTarget): { key: string; open: OpenItem } | undefined {
    const thread = isFields(params) ? boundedId(params.threadId) : undefined;
    const turn = isFields(params) ? boundedId(params.turnId) : undefined;
    const item = isFields(params) ? boundedId(params.itemId) : undefined;
    if (thread === undefined || turn === undefined || item === undefined) {
      this.#sink.drop("a delta from Codex that does not match its schema");
      return undefined;
    }
    if (this.#foreign(thread, turn)) return undefined;
    const key = itemKey(turn, item);
    const open = this.#open.get(key);
    if (open === undefined || open.type !== type) {
      this.#sink.drop("a delta from Codex for an item that is not open");
      return undefined;
    }
    return { key, open };
  }

  #delta(params: unknown, type: DeltaTarget): void {
    const target = this.#deltaTarget(params, type);
    if (target === undefined) return;
    const text = isFields(params) ? params.delta : undefined;
    if (typeof text !== "string") {
      return this.#sink.drop("a delta from Codex that does not match its schema");
    }
    if (text === "") return;
    target.open.hasText = true;
    if (type === "commandExecution") this.#holdOutput(target.open.output, text);
    this.#sink.report({ type: "text-appended", key: target.key, text });
  }

  #summaryPart(params: unknown): void {
    const target = this.#deltaTarget(params, "reasoning");
    if (target === undefined || !target.open.hasText) return;
    this.#sink.report({ type: "text-appended", key: target.key, text: "\n\n" });
  }

  #holdOutput(output: HeldOutput, text: string): void {
    const before = output.length;
    output.append(text);
    this.#heldOutput += output.length - before;
    for (const { output: oldest } of this.#open.values()) {
      if (this.#heldOutput <= maxHeldOutput) return;
      this.#heldOutput -= oldest.length;
      oldest.forget();
    }
  }

  #errorReported(params: unknown): void {
    const thread = isFields(params) ? boundedId(params.threadId) : undefined;
    const turn = isFields(params) ? boundedId(params.turnId) : undefined;
    if (!isFields(params) || thread === undefined || turn === undefined) {
      return this.#sink.drop("an error from Codex that does not match its schema");
    }
    if (params.willRetry === true || this.#foreign(thread, turn)) return;
    const message = isFields(params.error) ? shownText(params.error.message) : undefined;
    if (message === undefined) {
      return this.#sink.drop("an error from Codex that does not match its schema");
    }
    this.#error = message;
  }

  #turnCompleted(params: unknown): void {
    const turn = isFields(params) ? params.turn : undefined;
    const thread = isFields(params) ? boundedId(params.threadId) : undefined;
    const id = isFields(turn) ? boundedId(turn.id) : undefined;
    if (!isFields(turn) || thread === undefined || id === undefined) {
      return this.#sink.drop("a turn's end from Codex that does not match its schema");
    }
    if (this.#foreign(thread, id)) return;
    const end = this.#endOf(turn);
    this.#turn = { state: "none" };
    this.#lastTurn = id;
    this.#reset();
    this.#sink.report({ type: "turn-ended", ...end });
  }

  #endOf(turn: Fields): ReportedTurnEnd {
    if (turn.status === "completed") return { outcome: "done" };
    if (turn.status === "interrupted") return { outcome: "interrupted" };
    if (turn.status !== "failed") {
      this.#sink.drop("a turn's end from Codex with an unknown status");
    }
    const error = isFields(turn.error) ? turn.error : {};
    const parts = [shownText(error.message), shownText(error.additionalDetails)];
    const given = parts.filter((part) => part !== undefined).join("\n");
    return { outcome: "failed", error: given || (this.#error ?? unknownErrorText) };
  }
}

/** The end of a running command's output, for a completed command that does not repeat it. */
class HeldOutput {
  #blocks: string[] = [];
  #recent: string[] = [];
  #truncated = false;
  /** In UTF-16 code units: at most twice what one item can hold, and one delta. */
  length = 0;

  append(text: string): void {
    this.#recent.push(text);
    this.length += text.length;
    if (this.#recent.length >= maxRecentPieces) this.#join();
    if (this.length > 2 * maxContentBytes) {
      const { output, truncated } = this.read();
      const kept = keepEnd(output ?? "", maxContentBytes);
      this.#set(kept, truncated || kept.length < this.length);
    }
  }

  forget(): void {
    if (this.length > 0) this.#set("", true);
  }

  read(): { output: string | null; truncated: boolean } {
    this.#join();
    return {
      output: this.length === 0 && !this.#truncated ? null : this.#blocks.join(""),
      truncated: this.#truncated,
    };
  }

  #join(): void {
    if (this.#recent.length > 0) this.#blocks.push(this.#recent.join(""));
    this.#recent = [];
  }

  #set(text: string, truncated: boolean): void {
    this.#blocks = [ownCopy(text)];
    this.#recent = [];
    this.#truncated = truncated;
    this.length = text.length;
  }
}

function withHeldOutput(content: ItemContent, held: HeldOutput): ItemContent {
  if (content.kind !== "tool" || content.tool.kind !== "command" || content.tool.output !== null) {
    return content;
  }
  const { output, truncated } = held.read();
  return { ...content, tool: { ...content.tool, output, outputTruncated: truncated } };
}

/** V8 keeps the whole of a long string alive for as long as a piece cut from it is. */
function ownCopy<T>(value: T): T {
  return structuredClone(value);
}

/** The content within the item limits. The server splits a long message or thinking itself. */
function fit(content: ItemContent): ItemContent {
  if (content.kind === "agent" || content.kind === "thinking") return content;
  return ownCopy(fitContent(content).content);
}

function boundedId(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= maxIdLength
    ? value
    : undefined;
}

function itemKey(turn: string, item: string): string {
  return JSON.stringify([turn, item]);
}

function shownText(value: unknown): string | undefined {
  return typeof value === "string" && /\S/u.test(value) ? ownCopy(cutString(value)) : undefined;
}

function strings(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((part) => typeof part === "string")
    ? value
    : undefined;
}

function nullable<T>(value: unknown, is: (value: unknown) => value is T): T | null | undefined {
  if (value === undefined || value === null) return null;
  return is(value) ? value : undefined;
}

const isString = (value: unknown): value is string => typeof value === "string";
const isInteger = (value: unknown): value is number => Number.isSafeInteger(value);
const isList = (value: unknown): value is unknown[] => Array.isArray(value);

const toolStatuses: ReadonlyMap<unknown, ToolStatus> = new Map<unknown, ToolStatus>([
  ["inProgress", "done"],
  ["completed", "done"],
  ["failed", "failed"],
  ["declined", "declined"],
  ["interrupted", "cancelled"],
]);

/** A started item is running, whatever it says. A completed one is final, so it never is. */
function toolItem(item: Fields, phase: ItemPhase, tool: Tool): ReadItem | undefined {
  const status = phase === "started" ? "running" : toolStatuses.get(item.status);
  if (status === undefined) return undefined;
  return { content: { kind: "tool", tool, status, duration: null } };
}

function statuslessTool(phase: ItemPhase, tool: Tool): ReadItem {
  const status = phase === "started" ? "running" : "done";
  return { content: { kind: "tool", tool, status, duration: null } };
}

function readAgentMessage(
  item: Fields,
  phase: ItemPhase,
  model: string | null,
): ReadItem | undefined {
  if (typeof item.text !== "string") return undefined;
  const streaming = phase === "started";
  const text = streaming ? "" : item.text;
  return { content: { kind: "agent", author: codexAuthor, model, text, streaming } };
}

function readReasoning(item: Fields, phase: ItemPhase): ReadItem | undefined {
  const summary = strings(item.summary);
  const raw = strings(item.content ?? []);
  if (summary === undefined || raw === undefined) return undefined;
  const streaming = phase === "started";
  const parts = summary.length > 0 ? summary : raw;
  return {
    content: { kind: "thinking", text: streaming ? "" : parts.join("\n\n"), streaming },
  };
}

function readCommand(item: Fields, phase: ItemPhase): ReadItem | undefined {
  const { command } = item;
  const output = nullable(item.aggregatedOutput, isString);
  const exitCode = nullable(item.exitCode, isInteger);
  if (typeof command !== "string" || output === undefined || exitCode === undefined) {
    return undefined;
  }
  const started = phase === "started";
  return toolItem(item, phase, {
    kind: "command",
    command,
    output: started ? null : output,
    outputTruncated: false,
    exitCode: started ? null : exitCode,
  });
}

function readFileChanges(item: Fields, phase: ItemPhase): ReadItem | "nothing" | undefined {
  if (!Array.isArray(item.changes)) return undefined;
  if (item.changes.length === 0) return "nothing";
  const budget: LineBudget = { left: maxItemLines };
  const read = item.changes.map((change) => readFileChange(change, budget));
  const changes = read.flatMap((entry) => (entry === undefined ? [] : [entry.change]));
  if (changes.length < read.length) return undefined;
  const result = toolItem(item, phase, { kind: "edit", changes, changesOmitted: 0 });
  return result !== undefined && read.some((entry) => entry?.readable === false)
    ? { ...result, problem: "a diff from Codex that cannot be parsed" }
    : result;
}

function readMcpCall(item: Fields, phase: ItemPhase): ReadItem | undefined {
  const { server, tool } = item;
  const result = nullable(item.result, isFields);
  const error = nullable(item.error, isFields);
  if (typeof server !== "string" || typeof tool !== "string") return undefined;
  if (result === undefined || error === undefined) return undefined;
  const blocks = result === null ? null : nullable(result.content, isList);
  if (blocks === undefined) return undefined;
  const message = error === null ? null : (nullable(error.message, isString) ?? null);
  return toolItem(item, phase, {
    ...otherTool(`${server}.${tool}`, item.arguments),
    output: message ?? (blocks === null ? null : blockText(blocks)),
  });
}

function readDynamicCall(item: Fields, phase: ItemPhase): ReadItem | undefined {
  const { tool } = item;
  const blocks = nullable(item.contentItems, isList);
  if (typeof tool !== "string" || blocks === undefined) return undefined;
  return toolItem(item, phase, {
    ...otherTool(tool, item.arguments),
    output: blocks === null ? null : blockText(blocks),
  });
}

function readCollabCall(item: Fields, phase: ItemPhase): ReadItem | undefined {
  const { tool } = item;
  const prompt = nullable(item.prompt, isString);
  const agents = nullable(item.agentsStates, isFields);
  if (typeof tool !== "string" || prompt === undefined || agents === undefined) return undefined;
  const messages = Object.values(agents ?? {}).flatMap((agent) =>
    isFields(agent) && typeof agent.message === "string" ? [agent.message] : [],
  );
  return toolItem(item, phase, {
    ...otherTool(tool, prompt === null ? null : { prompt }),
    summary: prompt === null ? null : firstLine(prompt),
    output: messages.length === 0 ? null : messages.join("\n"),
  });
}

function readWebSearch(item: Fields, phase: ItemPhase): ReadItem | undefined {
  const { query } = item;
  if (typeof query !== "string") return undefined;
  return statuslessTool(phase, {
    kind: "search",
    query,
    path: null,
    results: null,
    output: null,
    outputTruncated: false,
  });
}

function readImageView(item: Fields, phase: ItemPhase): ReadItem | undefined {
  if (typeof item.path !== "string") return undefined;
  return statuslessTool(phase, { kind: "read", path: item.path, lines: null });
}

function readCompaction(_item: Fields, phase: ItemPhase): ReadItem {
  return {
    content: {
      kind: "compaction",
      trigger: "auto",
      status: phase === "started" ? "running" : "done",
      tokensBefore: null,
      tokensAfter: null,
    },
  };
}

function otherTool(name: string, input: unknown): Extract<Tool, { kind: "other" }> {
  return {
    kind: "other",
    name,
    summary: null,
    input: input === undefined || input === null ? null : JSON.stringify(input),
    output: null,
    outputTruncated: false,
  };
}

/** The text of an MCP result's or a dynamic tool's content blocks. */
function blockText(blocks: readonly unknown[]): string {
  const parts: string[] = [];
  for (const block of blocks) {
    if (!isFields(block)) continue;
    if (block.type === "image" || block.type === "inputImage") parts.push("[image]");
    else if (typeof block.text === "string") parts.push(block.text);
  }
  return parts.join("\n");
}

function firstLine(text: string): string | null {
  const line = /\S[^\r\n]*/u.exec(text)?.[0];
  return line === undefined ? null : cutString(line.trimEnd(), maxSummaryLength);
}

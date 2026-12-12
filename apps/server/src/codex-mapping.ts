import type { ItemContent, Tool, ToolStatus } from "@whaleshark/protocol";
import type { AdapterEvent, ReportedTurnEnd } from "./adapter.ts";
import { maxItemLines, readFileChange, type LineBudget } from "./codex-file-change.ts";
import { isFields, unknownErrorText, type Fields } from "./codex-rpc.ts";
import { cutString, fitContent } from "./item-size.ts";

export const codexAuthor = "Codex";

export const maxOpenItems = 1000;

/** The most notifications held until the turn's id is known. The oldest go first, so that its end is kept. */
export const maxEarlyNotifications = 10_000;
/** For all of them together, as JSON, in UTF-16 code units. */
export const maxEarlyLength = 32 * 1024 * 1024;

const maxIdLength = 256;
const maxSummaryLength = 200;

export interface MappingSink {
  report(event: AdapterEvent): void;
  drop(reason: string): void;
}

type ItemPhase = "started" | "completed";

interface ReadItem {
  content: ItemContent;
  unreadablePart?: string;
}

/** Undefined on a schema mismatch. */
type ItemReader = (
  item: Fields,
  phase: ItemPhase,
  model: string | null,
) => ReadItem | "nothing" | undefined;

type DeltaTarget = "agentMessage" | "reasoning" | "commandExecution";

interface OpenItem {
  type: string;
  hasText: boolean;
}

type TurnState =
  | { state: "none" }
  /** Codex may report items, of this turn or another, before it answers `turn/start` with the turn's id. */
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

/** The notifications in the schema of Codex 0.177.1 that show nothing. */
const unshownNotifications: ReadonlySet<string> = new Set([
  "account/gatewayOAuth/changed",
  "account/login/completed",
  "account/rateLimits/updated",
  "account/updated",
  "app/list/updated",
  "autoApprovalReview/strictReviewRequired",
  "command/exec/outputDelta",
  "configWarning",
  "deprecationNotice",
  "externalAgentConfig/import/completed",
  "externalAgentConfig/import/progress",
  "fs/changed",
  "fuzzyFileSearch/sessionCompleted",
  "fuzzyFileSearch/sessionUpdated",
  "guardianWarning",
  "hook/completed",
  "hook/started",
  "item/autoApprovalReview/completed",
  "item/autoApprovalReview/started",
  "item/commandExecution/terminalInteraction",
  "item/fileChange/outputDelta",
  "item/fileChange/patchUpdated",
  "item/mcpToolCall/progress",
  "item/plan/delta",
  "item/reasoning/textDelta",
  "mcpServer/event/stream/notification",
  "mcpServer/oauthLogin/completed",
  "mcpServer/startupStatus/updated",
  "model/rerouted",
  "model/safetyBuffering/updated",
  "model/verification",
  "modelProvider/authRecoveryCompleted",
  "modelProvider/authRecoveryStarted",
  "process/exited",
  "process/outputDelta",
  "project/changed",
  "rawResponse/completed",
  "rawResponseItem/completed",
  "remoteControl/status/changed",
  "serverRequest/resolved",
  "skills/changed",
  "thread/archived",
  "thread/attachment/updated",
  "thread/closed",
  "thread/compacted",
  "thread/deleted",
  "thread/environment/connected",
  "thread/environment/disconnected",
  "thread/goal/cleared",
  "thread/goal/updated",
  "thread/name/updated",
  "thread/prediction/updated",
  "thread/project/updated",
  "thread/queue/changed",
  "thread/readState/changed",
  "thread/realtime/closed",
  "thread/realtime/error",
  "thread/realtime/item/completed",
  "thread/realtime/item/started",
  "thread/realtime/item/transcript/delta",
  "thread/realtime/itemAdded",
  "thread/realtime/outputAudio/delta",
  "thread/realtime/sdp",
  "thread/realtime/started",
  "thread/realtime/transcript/delta",
  "thread/realtime/transcript/done",
  "thread/reverted",
  "thread/sample/textDelta",
  "thread/search/partial",
  "thread/section/changed",
  "thread/settings/updated",
  "thread/started",
  "thread/status/changed",
  "thread/tokenUsage/updated",
  "thread/unarchived",
  "turn/diff/updated",
  "turn/moderationMetadata",
  "turn/plan/updated",
  "turn/started",
  "warning",
  "windows/worldWritableWarning",
  "windowsSandbox/setupCompleted",
]);

/** Maps the notifications for one thread. Never throws. What it holds is bounded, and freed when the turn ends. */
export class CodexMapping {
  #sink: MappingSink;
  #thread: string | undefined;
  #model: string | null = null;
  #turn: TurnState = { state: "none" };
  #open = new Map<string, OpenItem>();
  #early = new Set<{ method: string; params: string }>();
  #earlyLength = 0;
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

  /** Takes the id from the answer to `turn/start`. */
  turnStarted(id: string): void {
    this.#turn = { state: "running", id };
    for (const early of this.#early) {
      this.#early.delete(early);
      this.notification(early.method, JSON.parse(early.params));
    }
    this.#earlyLength = 0;
  }

  turnRefused(): void {
    this.#turn = { state: "none" };
    this.#reset();
  }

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
        return this.#delta(method, params, "agentMessage");
      case "item/reasoning/summaryTextDelta":
        return this.#delta(method, params, "reasoning");
      case "item/reasoning/summaryPartAdded":
        return this.#summaryPart(method, params);
      case "item/commandExecution/outputDelta":
        return this.#delta(method, params, "commandExecution");
      case "error":
        return this.#errorReported(params);
      case "turn/completed":
        return this.#turnCompleted(params);
      default: {
        if (unshownNotifications.has(method)) return;
        this.#sink.drop("a notification from Codex of an unknown type");
      }
    }
  }

  #reset(): void {
    this.#open.clear();
    this.#early.clear();
    this.#earlyLength = 0;
    this.#error = undefined;
  }

  #isCurrent(thread: string, turn: string, method: string, params: unknown): boolean {
    if (thread !== this.#thread) return false;
    if (this.#turn.state === "starting") this.#hold(method, params);
    return this.#turn.state === "running" && turn === this.#turn.id;
  }

  #hold(method: string, params: unknown): void {
    const early = { method, params: JSON.stringify(params) };
    this.#early.add(early);
    this.#earlyLength += early.params.length;
    for (const oldest of this.#early) {
      if (this.#early.size <= maxEarlyNotifications && this.#earlyLength <= maxEarlyLength) return;
      this.#early.delete(oldest);
      this.#earlyLength -= oldest.params.length;
      this.#sink.drop("a notification from Codex past those held before the turn's id is known");
    }
  }

  #item(params: unknown, phase: ItemPhase): void {
    const item = isFields(params) ? params.item : undefined;
    const thread = isFields(params) ? boundedId(params.threadId) : undefined;
    const turn = isFields(params) ? boundedId(params.turnId) : undefined;
    const id = isFields(item) ? boundedId(item.id) : undefined;
    if (!isFields(item) || thread === undefined || turn === undefined || id === undefined) {
      return this.#sink.drop("an item from Codex that does not match its schema");
    }
    if (!this.#isCurrent(thread, turn, `item/${phase}`, params)) return;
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
    else this.#completed(key, type, read);
  }

  #started(key: string, type: string, read: ReadItem): void {
    if (this.#open.has(key)) return this.#sink.drop("an item from Codex that started twice");
    if (this.#open.size >= maxOpenItems) {
      return this.#sink.drop(`an item from Codex past the ${maxOpenItems} open at once`);
    }
    this.#open.set(key, { type, hasText: false });
    this.#sink.report({ type: "item-added", key, content: fit(read.content) });
  }

  #completed(key: string, type: string, read: ReadItem): void {
    const open = this.#open.get(key);
    if (open !== undefined && open.type !== type) {
      return this.#sink.drop("an item from Codex that completed as another type");
    }
    const { content } = read;
    if (content.kind !== "tool" || content.status !== "running") this.#open.delete(key);
    else if (open === undefined) return this.#started(key, type, read);
    const keepOutput =
      open !== undefined &&
      content.kind === "tool" &&
      content.tool.kind === "command" &&
      content.tool.output === null;
    this.#sink.report({
      type: open === undefined ? "item-added" : "item-changed",
      key,
      content: fit(content),
      ...(keepOutput && { keepOutput }),
    });
    if (read.unreadablePart !== undefined) this.#sink.drop(read.unreadablePart);
  }

  #deltaTarget(
    method: string,
    params: unknown,
    type: DeltaTarget,
  ): { key: string; open: OpenItem } | undefined {
    const thread = isFields(params) ? boundedId(params.threadId) : undefined;
    const turn = isFields(params) ? boundedId(params.turnId) : undefined;
    const item = isFields(params) ? boundedId(params.itemId) : undefined;
    if (thread === undefined || turn === undefined || item === undefined) {
      this.#sink.drop("a delta from Codex that does not match its schema");
      return undefined;
    }
    if (!this.#isCurrent(thread, turn, method, params)) return undefined;
    const key = itemKey(turn, item);
    const open = this.#open.get(key);
    if (open === undefined || open.type !== type) {
      this.#sink.drop("a delta from Codex for an item that is not open");
      return undefined;
    }
    return { key, open };
  }

  #delta(method: string, params: unknown, type: DeltaTarget): void {
    const target = this.#deltaTarget(method, params, type);
    if (target === undefined) return;
    const text = isFields(params) ? params.delta : undefined;
    if (typeof text !== "string") {
      return this.#sink.drop("a delta from Codex that does not match its schema");
    }
    if (text === "") return;
    target.open.hasText = true;
    this.#sink.report({ type: "text-appended", key: target.key, text });
  }

  #summaryPart(method: string, params: unknown): void {
    const target = this.#deltaTarget(method, params, "reasoning");
    if (target === undefined || !target.open.hasText) return;
    this.#sink.report({ type: "text-appended", key: target.key, text: "\n\n" });
  }

  #errorReported(params: unknown): void {
    const thread = isFields(params) ? boundedId(params.threadId) : undefined;
    const turn = isFields(params) ? boundedId(params.turnId) : undefined;
    if (!isFields(params) || thread === undefined || turn === undefined) {
      return this.#sink.drop("an error from Codex that does not match its schema");
    }
    if (params.willRetry === true || !this.#isCurrent(thread, turn, "error", params)) return;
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
    if (!this.#isCurrent(thread, id, "turn/completed", params)) return;
    const end = this.#endOf(turn);
    if (end === undefined) {
      return this.#sink.drop("a turn's end from Codex with an unknown status");
    }
    this.#turn = { state: "none" };
    this.#reset();
    this.#sink.report({ type: "turn-ended", ...end });
  }

  #endOf(turn: Fields): ReportedTurnEnd | undefined {
    if (turn.status === "completed") return { outcome: "done" };
    if (turn.status === "interrupted") return { outcome: "interrupted" };
    if (turn.status !== "failed") return undefined;
    const error = isFields(turn.error) ? turn.error : {};
    const parts = [shownText(error.message), shownText(error.additionalDetails)];
    const given = parts.filter((part) => part !== undefined).join("\n");
    return { outcome: "failed", error: given || (this.#error ?? unknownErrorText) };
  }
}

/** V8 keeps the whole of a long string alive for as long as a piece cut from it is. */
function ownCopy<T>(value: T): T {
  return structuredClone(value);
}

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
  ["inProgress", "running"],
  ["completed", "done"],
  ["failed", "failed"],
  ["declined", "declined"],
  ["interrupted", "cancelled"],
]);

function toolItem(item: Fields, phase: ItemPhase, tool: Tool): ReadItem | undefined {
  const status = toolStatuses.get(item.status);
  if (status === undefined) return undefined;
  return {
    content: {
      kind: "tool",
      tool,
      status: phase === "started" ? "running" : status,
      duration: null,
    },
  };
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
    ? { ...result, unreadablePart: "a diff from Codex that cannot be parsed" }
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
  const message = error === null ? null : nullable(error.message, isString);
  if (message === undefined) return undefined;
  return toolItem(item, phase, {
    ...otherTool(`${server}.${tool}`, item.arguments),
    output: message ?? (blocks === null ? null : blockText(blocks)),
  });
}

function readDynamicCall(item: Fields, phase: ItemPhase): ReadItem | undefined {
  const { tool } = item;
  const blocks = nullable(item.contentItems, isList);
  if (typeof tool !== "string" || blocks === undefined) return undefined;
  if (blocks !== null && !blocks.every(isContentItem)) return undefined;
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
  const messages: string[] = [];
  for (const agent of Object.values(agents ?? {})) {
    const message = isFields(agent) ? nullable(agent.message, isString) : undefined;
    if (message === undefined) return undefined;
    if (message !== null) messages.push(message);
  }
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

function isContentItem(block: unknown): boolean {
  if (!isFields(block) || typeof block.type !== "string") return false;
  return block.type !== "inputText" || typeof block.text === "string";
}

/** Codex passes an MCP server's blocks on unchecked, so one that is not text or an image is left out. */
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

import { maxOpenItems, maxEarlyNotifications } from "./codex-mapping-limits.ts";
import { CodexSubagents } from "./codex-subagents.ts";
import type { SessionClock } from "./timeline.ts";
import type { CodexRequests } from "./codex-requests.ts";
import type { RpcId } from "./codex-rpc.ts";
import { randomUUID } from "node:crypto";
import {
  maxCompactionErrorLength,
  type ItemContent,
  type Tool,
  type ToolStatus,
} from "@whaleshark/protocol";
import { CodexUsage } from "./codex-usage.ts";
import { codexAuthor, codexMarks } from "./codex-marks.ts";
import type { AdapterEvent, AdapterOpenOptions, ReportedTurnEnd } from "./adapter.ts";
import { maxItemLines, readFileChange, type LineBudget } from "./codex-file-change.ts";
import { countCodexDrop, isFields, unknownErrorText, type Fields } from "./codex-rpc.ts";
import type { TextCleaner } from "./clean-text.ts";
import { codexPlan } from "./plan.ts";

export { maxOpenItems, maxEarlyNotifications };
/** For all of them together, as JSON, in UTF-16 code units. */
export const maxEarlyLength = 32 * 1024 * 1024;

const maxIdLength = 256;
const maxSummaryLength = 200;
const maxMessagePrefix = 1024;

const usageLimits = new Set<unknown>([
  "usageLimitExceeded",
  "apiKeySpendLimitExceeded",
  "projectSpendLimitExceeded",
  "organizationSpendLimitExceeded",
]);

export interface MappingSink {
  mcpApp?: NonNullable<AdapterOpenOptions["tools"]>["mcpApp"];
  historyChildren?: ReadonlySet<unknown>;
  clean: TextCleaner;
  report(event: AdapterEvent): void;
  requests?: CodexRequests;
  clock?: SessionClock;
  scrubChild?: (text: string) => string;
  overflow?(): void;
  sandboxFailure?(text: string): string | undefined;
  receipt?(id: string): void;
  rerouted?(model: string): void;
  /** Whether Codex reviews its steps itself. */
  reviews?(): boolean;
  drop(reason: string): void;
}

type ItemPhase = "started" | "completed";

interface ReadItem {
  content: ItemContent;
  unreadablePart?: string;
}

type ItemReader = (
  item: Fields,
  phase: ItemPhase,
  model: string | null,
  subagents: CodexSubagents,
) => ReadItem | "nothing" | undefined;

type DeltaTarget = "agentMessage" | "reasoning" | "commandExecution";

type ToolCall = Extract<ItemContent, { kind: "tool" }>;

interface OpenItem {
  model: string | null;
  type: string;
  hasText: boolean;
  pendingMessage?: { content: Extract<ItemContent, { kind: "agent" }>; prefix: string | null };
  command?: ToolCall;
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
]);

const unshownItems: ReadonlySet<string> = new Set([
  "plan",
  "enteredReviewMode",
  "exitedReviewMode",
  "functionCallOutput",
  "hookPrompt",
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
  "item/mcpToolCall/progress",
  "item/plan/delta",
  "item/reasoning/textDelta",
  "mcpServer/event/stream/notification",
  "mcpServer/oauthLogin/completed",
  "mcpServer/startupStatus/updated",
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
  "thread/unarchived",
  "turn/diff/updated",
  "turn/moderationMetadata",
  "turn/started",
  "warning",
  "windows/worldWritableWarning",
  "windowsSandbox/setupCompleted",
]);

/** A normal main turn end leaves tracked child threads open for later notifications. */
export class CodexMapping {
  #sink: MappingSink;
  readonly subagents: CodexSubagents;
  #thread: string | undefined;
  #model: string | null = null;
  #turn: TurnState = { state: "none" };
  #open = new Map<string, OpenItem>();
  #early = new Set<
    { length: number } & ({ method: string; params: string; editBytes: number } | { id: RpcId })
  >();
  #earlyLength = 0;
  #error: string | undefined;
  #limited = false;
  #usage: CodexUsage;
  #usageModel: string | null = null;
  #captured: string | null | undefined;
  #threadModel: string | null = null;
  #manual = false;
  #used: number | null = null;
  #compaction:
    | { key: string; before: number | null; after: number | null; completed: boolean }
    | undefined;
  #finishedCompactions = new Set<string>();
  #waitingForReply = false;
  #pendingEnd: ReportedTurnEnd | undefined;

  constructor(
    sink: MappingSink,
    open?: Pick<AdapterOpenOptions, "usageSoFar" | "reference" | "copyOf" | "imported">,
  ) {
    this.#usage = new CodexUsage(sink, open);
    this.subagents = new CodexSubagents(sink);
    this.#sink = sink;
  }

  #fit(content: ItemContent): ItemContent {
    if (content.kind === "agent" || content.kind === "thinking") return content;
    return ownCopy(this.#sink.clean.fit(content));
  }

  #shownText(value: unknown): string | undefined {
    return typeof value === "string" && /\S/u.test(value)
      ? ownCopy(this.#sink.clean.cut(value))
      : undefined;
  }

  threadOpened(id: string, model: unknown): void {
    this.#sink.requests?.clearApprovals();
    this.#thread = id;
    this.#model =
      typeof model === "string" && model !== "" ? ownCopy(this.#sink.clean.cut(model)) : null;
    this.#threadModel = this.#usageModel = this.#model;
  }

  setModel(model: string): void {
    const streaming = [...this.#open.values()].some(
      (item) => item.type === "agentMessage" || item.type === "reasoning",
    );
    if (streaming && model !== this.#model) this.#captured = null;
    this.#usageModel = this.#threadModel = this.#model = model;
  }

  turnStarting(manual = false): void {
    this.#manual = manual;
    this.#usageModel = this.#model = this.#threadModel;
    this.#reset();
    this.#sink.requests?.start(this.#thread);
    this.#waitingForReply = manual;
    this.#turn = { state: "starting" };
  }

  /** Takes the id from the answer to `turn/start`. */
  turnStarted(id: string): void {
    this.#turn = { state: "running", id };
    this.#sink.requests?.running(id);
    if (this.#thread) this.subagents.start(this.#thread, id);
    const replay = this.#early;
    this.#early = new Set();
    this.#earlyLength = 0;
    for (const early of replay) {
      replay.delete(early);
      if ("id" in early) this.#sink.requests?.replay(early.id);
      else {
        this.#sink.requests?.releaseEdit(early.editBytes);
        this.notification(early.method, JSON.parse(early.params));
      }
    }
  }

  compactAcknowledged(): void {
    this.#waitingForReply = false;
    const end = this.#pendingEnd;
    this.#pendingEnd = undefined;
    if (end) this.#finishTurn(end);
  }

  turnRefused(error?: string): void {
    if (this.#turn.state === "starting") {
      for (const entry of this.#early) {
        if ("id" in entry) continue;
        const params: unknown = JSON.parse(entry.params);
        if (
          isFields(params) &&
          (entry.method !== "turn/started" || !this.subagents.repeated(params))
        )
          this.subagents.observe(entry.method, params);
      }
    }
    this.#usage.flush();
    if ((this.#manual || this.#compaction) && this.#turn.state !== "none" && error)
      this.#failedCompaction(error);
    this.#turn = { state: "none" };
    this.#reset();
  }

  request(id: RpcId, method: string, params: unknown): boolean {
    return (
      this.#sink.requests?.receive(id, method, params, (length) => {
        this.#early.add({ id, length });
        this.#limit(length);
      }) ?? false
    );
  }

  holdRequestNotification(method: string, params: Fields): boolean {
    if (this.#turn.state !== "starting") return false;
    if (
      (params.threadId !== this.#thread &&
        (method === "thread/tokenUsage/updated" ||
          method === "item/completed" ||
          (method === "item/started" &&
            isFields(params.item) &&
            params.item.type === "collabAgentToolCall"))) ||
      method === "serverRequest/resolved" ||
      method === "thread/closed" ||
      method === "thread/started" ||
      method === "item/fileChange/patchUpdated" ||
      ((method === "item/started" || method === "item/completed") &&
        isFields(params.item) &&
        params.item.type === "fileChange") ||
      ((method === "turn/started" || method === "turn/completed") &&
        params.threadId !== this.#thread)
    ) {
      this.#hold(method, params);
      return true;
    }
    return false;
  }

  notification(method: string, params: unknown): void {
    if (this.#pendingEnd && !(isFields(params) && params.threadId !== this.#thread)) return;
    try {
      if (isFields(params)) {
        if (this.holdRequestNotification(method, params)) return;
        if (
          (method === "turn/started" || method === "turn/completed") &&
          this.subagents.foreignRoot(params)
        )
          return;
        if (method === "turn/started" && this.subagents.repeated(params)) return;
        this.#sink.requests?.observe(method, params);
        this.subagents.observe(method, params);
        if (method === "turn/started" && this.subagents.repeated(params)) return;
      }
      this.#map(method, params);
    } catch {
      this.#sink.drop("a notification from Codex that could not be mapped");
    }
  }

  #map(method: string, params: unknown): void {
    switch (method) {
      case "turn/plan/updated":
      case "model/rerouted":
      case "thread/tokenUsage/updated":
        return this.#turnUpdate(method, params);
      case "item/fileChange/patchUpdated": {
        if (!isFields(params)) return;
        const id = boundedId(params.itemId);
        if (
          id &&
          typeof params.threadId === "string" &&
          typeof params.turnId === "string" &&
          this.#sink.requests?.active(params.threadId, params.turnId)
        ) {
          const read = readFileChanges(
            { changes: params.changes, status: "inProgress" },
            "started",
          );
          this.#sink.requests.edit(id, approvalEdit(read), params.threadId);
        }
        return;
      }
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
        countCodexDrop("method", method);
        if (unshownNotifications.has(method)) return;
        this.#sink.drop("a notification from Codex of an unknown type");
      }
    }
  }

  #reset(): void {
    this.#sink.requests?.end();
    this.#open.clear();
    this.#early.clear();
    this.#earlyLength = 0;
    this.#error = undefined;
    this.#limited = false;
    this.#captured = undefined;
    this.#used = null;
    this.#compaction = undefined;
    this.#finishedCompactions.clear();
    this.#waitingForReply = false;
    this.#pendingEnd = undefined;
  }

  #isCurrent(thread: string, turn: string, method: string, params: unknown): boolean {
    if (thread !== this.#thread) return false;
    if (this.#turn.state === "starting" && !this.#manual) this.#hold(method, params);
    return this.#turn.state === "running" && turn === this.#turn.id;
  }

  holdTurnUpdate(method: string, params: Fields): void {
    this.#hold(method, params);
  }

  #hold(method: string, params: unknown): void {
    const json = JSON.stringify(params);
    const editBytes =
      method === "item/fileChange/patchUpdated" ||
      (isFields(params) && isFields(params.item) && params.item.type === "fileChange")
        ? Buffer.byteLength(json)
        : 0;
    if (editBytes && this.#sink.requests && !this.#sink.requests.holdEdit(editBytes)) return;
    this.#early.add({ method, params: json, length: json.length, editBytes });
    this.#limit(json.length);
  }

  #limit(length: number): void {
    this.#earlyLength += length;
    for (const oldest of this.#early) {
      if (this.#early.size <= maxEarlyNotifications && this.#earlyLength <= maxEarlyLength) return;
      if ("id" in oldest || oldest.method === "serverRequest/resolved")
        return this.#sink.overflow?.();
      this.#sink.requests?.releaseEdit(oldest.editBytes);
      this.#early.delete(oldest);
      this.#earlyLength -= oldest.length;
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
    if (!this.#isCurrent(thread, turn, `item/${phase}`, params)) {
      if (thread === this.#thread && item.type === "subAgentActivity" && item.kind === "completed")
        return this.subagents.lateCompletion(item.agentThreadId, turn, id);
      if (item.type === "fileChange" && this.#sink.requests?.active(thread, turn)) {
        const edit = phase === "started" ? approvalEdit(readFileChanges(item, phase)) : undefined;
        this.#sink.requests.edit(id, edit, thread, phase === "started");
      }
      return;
    }
    const { type } = item;
    const key = itemKey(turn, id);
    if (type === "userMessage") {
      if (!item.clientId) {
        countCodexDrop("method", "item/" + phase);
        countCodexDrop("item", type);
      }
      const client = boundedId(item.clientId);
      if (client && !this.#open.has(key) && Array.isArray(item.content))
        this.#sink.receipt?.(client);
      return;
    }
    if (type === "subAgentActivity") return this.subagents.activity(item, id);
    if (phase === "started" && !(type === "collabAgentToolCall" && item.tool === "wait"))
      this.subagents.resumed();
    if (type === "contextCompaction") return this.#compact(key, phase);
    const reader = typeof type === "string" ? itemReaders.get(type) : undefined;
    if (typeof type !== "string" || reader === undefined) {
      countCodexDrop("method", "item/" + phase);
      countCodexDrop("item", typeof type === "string" ? type : "");
      if (typeof type === "string" && unshownItems.has(type)) return;
      return this.#sink.drop("an item from Codex of an unknown type");
    }
    const open = this.#open.get(key);
    const read = reader(item, phase, open ? open.model : this.#model, this.subagents);
    if (type === "fileChange" && this.#sink.requests) {
      if (phase === "started") {
        const edit = open || this.#open.size >= maxOpenItems ? null : approvalEdit(read);
        this.#sink.requests.edit(id, edit, thread, true);
      } else if (!open || open.type === type) this.#sink.requests.edit(id, undefined);
    }
    if (read === undefined)
      return this.#sink.drop("an item from Codex that does not match its schema");
    if (read === "nothing") return;
    if (
      type === "collabAgentToolCall" &&
      this.subagents.call(
        thread,
        turn,
        item,
        phase === "completed",
        this.#heldCall(key, phase, this.#fit(read.content)),
        !!open ||
          (!!this.#sink.historyChildren &&
            Array.isArray(item.receiverThreadIds) &&
            !item.receiverThreadIds.some((id) => this.#sink.historyChildren!.has(id))),
      )
    )
      return;
    if ((type === "agentMessage" || type === "reasoning") && !open) {
      this.#captured =
        this.#captured === undefined || this.#captured === this.#usageModel
          ? this.#usageModel
          : null;
    }
    if (
      type === "mcpToolCall" &&
      item.environmentId == null &&
      item.pluginId == null &&
      phase === "completed" &&
      read.content.kind === "tool" &&
      read.content.tool.kind === "other" &&
      isFields(item.result)
    ) {
      const app = this.#sink.mcpApp?.(
        String(item.server),
        String(item.tool),
        item.arguments,
        item.result,
      );
      if (app) read.content.tool.app = app;
    }
    if (phase === "started") this.#started(key, type, read);
    else this.#completed(key, type, read, !this.#sink.requests?.handled(id));
  }

  #heldCall(key: string, phase: ItemPhase, content: ItemContent) {
    return () => {
      if (phase === "started") this.#started(key, "collabAgentToolCall", { content });
      else this.#completed(key, "collabAgentToolCall", { content });
    };
  }

  #turnUpdate(method: string, params: unknown): void {
    if (!isFields(params)) return;
    const thread = boundedId(params.threadId);
    const turn = boundedId(params.turnId);
    if (!thread || !turn || !this.#isCurrent(thread, turn, method, params)) return;
    if (method === "turn/plan/updated") {
      const plan = codexPlan(params);
      return plan
        ? this.#sink.report(plan)
        : this.#sink.drop("a plan from Codex that cannot be read");
    }
    if (method === "model/rerouted") {
      this.#usageModel = this.#shownText(params.toModel) ?? null;
      const model = this.#usageModel && this.#sink.clean.line(this.#usageModel);
      if (model) {
        this.#model = model;
        this.#sink.rerouted?.(model);
      }
      return;
    }
    const usage = params.tokenUsage;
    const model = this.#captured === undefined ? this.#usageModel : this.#captured;
    const { total, last } = isFields(usage) ? usage : {};
    if (this.#usage.record(total, model, last) !== "duplicate") this.#captured = undefined;
    if (!isFields(usage) || !isFields(usage.last)) return countCodexDrop("method", method);
    const used = usage.last.totalTokens;
    const limit = usage.modelContextWindow;
    if (!isInteger(used) || used < 0 || !isInteger(limit) || limit < 1) return;
    this.#used = used;
    if (this.#compaction) {
      // Codex recomputes usage immediately before completing the compaction item.
      if (!this.#compaction.completed) this.#compaction.after = used;
      else this.#compaction.after ??= used;
    }
    this.#sink.report({ type: "context", used, limit });
  }

  #compact(key: string, phase: ItemPhase): void {
    if (this.#finishedCompactions.has(key)) return;
    if (this.#finishedCompactions.size >= maxOpenItems)
      return this.#sink.drop("too many compactions in one Codex turn");
    const open = this.#open.get(key);
    if (open && open.type !== "contextCompaction")
      return this.#sink.drop("a compaction from Codex with another item's id");
    if (this.#compaction && this.#compaction.key !== key) return;
    if (!this.#compaction) {
      if (this.#open.size >= maxOpenItems) return this.#sink.drop("too many open items from Codex");
      this.#compaction = { key, before: this.#used, after: null, completed: false };
      this.#started(key, "contextCompaction", { content: this.#compactContent("running") });
    }
    if (phase === "completed") {
      this.#compaction.completed = true;
      if (!this.#manual) this.#finishCompact();
    }
  }

  #compactContent(status: "running" | "done" | "failed"): ItemContent {
    return {
      kind: "compaction",
      trigger: this.#manual ? "manual" : "auto",
      status,
      tokensBefore: this.#compaction?.before ?? null,
      tokensAfter: status === "done" ? (this.#compaction?.after ?? null) : null,
    };
  }

  #finishCompact(): void {
    const compact = this.#compaction;
    if (!compact) return;
    this.#completed(compact.key, "contextCompaction", { content: this.#compactContent("done") });
    this.#finishedCompactions.add(compact.key);
    this.#used = compact.after;
    this.#compaction = undefined;
  }

  #failedCompaction(error: string): void {
    const content = {
      ...this.#compactContent("failed"),
      error: ownCopy(this.#sink.clean.line(error, maxCompactionErrorLength)),
    };
    this.#sink.report({
      type: this.#compaction ? "item-changed" : "item-added",
      key: this.#compaction?.key ?? randomUUID(),
      content,
    });
  }

  #started(key: string, type: string, read: ReadItem): void {
    if (this.#open.has(key)) return this.#sink.drop("an item from Codex that started twice");
    if (this.#open.size >= maxOpenItems) {
      return this.#sink.drop(`an item from Codex past the ${maxOpenItems} open at once`);
    }
    const content = this.#fit(read.content);
    const command = content.kind === "tool" && content.tool.kind === "command";
    const open: OpenItem = {
      type,
      hasText: false,
      model: this.#model,
      ...(command && { command: content }),
    };
    this.#open.set(key, open);
    if (content.kind === "agent") open.pendingMessage = { content, prefix: "" };
    else this.#sink.report({ type: "item-added", key, content });
  }

  #showMessage(key: string, open: OpenItem): void {
    if (!open.pendingMessage) return;
    const { content } = open.pendingMessage;
    delete open.pendingMessage;
    this.#sink.report({ type: "item-added", key, content });
  }

  #completed(key: string, type: string, read: ReadItem, unasked = false): void {
    const open = this.#open.get(key);
    if (open !== undefined && open.type !== type) {
      return this.#sink.drop("an item from Codex that completed as another type");
    }
    const { content } = read;
    if (content.kind !== "tool" || content.status !== "running") this.#open.delete(key);
    else if (open === undefined) return this.#started(key, type, read);
    if (content.kind === "agent") {
      const titles = codexMarks(content.text);
      if (titles) {
        if (open?.hasText)
          this.#sink.report({ type: "item-changed", key, content: { ...content, text: "" } });
        for (const [index, title] of titles.entries()) {
          const cleaned = this.#sink.clean.whole(title).trim();
          const step = statuslessTool("completed", {
            ...otherTool("Browser", null),
            summary: this.#sink.clean.line(cleaned, maxSummaryLength),
          });
          this.#sink.report({
            type: "item-added",
            fromMark: true,
            key: `${key}:${index}`,
            content: this.#fit(step.content),
          });
        }
        return;
      }
      if (open) this.#showMessage(key, open);
    }
    const keepOutput =
      open !== undefined &&
      content.kind === "tool" &&
      content.tool.kind === "command" &&
      content.tool.output === null;
    const refused =
      unasked &&
      content.kind === "tool" &&
      content.status === "declined" &&
      this.#sink.reviews?.() === true;
    this.#sink.report({
      type: open === undefined ? "item-added" : "item-changed",
      key,
      content: this.#fit(content),
      ...(keepOutput && { keepOutput }),
      ...(refused && { refusedByAgent: refused }),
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
    const delta = isFields(params) ? params.delta : undefined;
    if (typeof delta !== "string") {
      return this.#sink.drop("a delta from Codex that does not match its schema");
    }
    if (delta === "") return;
    let text = delta;
    const message = target.open.pendingMessage;
    if (message) {
      if (message.prefix === null) return;
      text = message.prefix + text;
      const start = text.trimStart();
      // Codex sends the entire text again on item/completed.
      if (start.startsWith("::")) {
        message.prefix = null;
        return;
      }
      if (start === "" || start === ":") {
        message.prefix = text.length > maxMessagePrefix ? null : text;
        return;
      }
      this.#showMessage(target.key, target.open);
    }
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
    const message = isFields(params.error) ? this.#shownText(params.error.message) : undefined;
    if (message === undefined) {
      return this.#sink.drop("an error from Codex that does not match its schema");
    }
    this.#error = message;
    this.#limited =
      params.willRetry === false &&
      isFields(params.error) &&
      usageLimits.has(params.error.codexErrorInfo);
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
    this.#sink.requests?.complete(end.outcome === "done");
    if (this.#waitingForReply) {
      this.#pendingEnd ??= end;
      return;
    }
    this.#finishTurn(end);
  }

  #finishTurn(end: ReportedTurnEnd): void {
    if (end.outcome !== "interrupted" && (this.#manual || this.#compaction)) {
      if (end.outcome === "done" && this.#compaction?.completed) this.#finishCompact();
      else {
        const error =
          end.outcome === "failed" && end.error !== unknownErrorText
            ? end.error
            : (this.#error ?? "Compaction failed");
        this.#failedCompaction(error);
        if (this.#manual) end = { ...end, outcome: "failed", error };
      }
    }
    if (end.outcome === "done") this.#leaveCommands();
    this.subagents.finish();
    if (end.outcome === "interrupted") this.subagents.close();
    this.#turn = { state: "none" };
    this.#usage.flush();
    this.#reset();
    this.#sink.report({ type: "turn-ended", ...end });
  }

  /** Codex ends a turn while its command goes on in the background: the call itself is over. */
  #leaveCommands(): void {
    for (const [key, { command }] of this.#open) {
      if (!command) continue;
      const content = { ...command, status: "done" } as const;
      this.#sink.report({ type: "item-changed", key, content, keepOutput: true });
    }
  }

  #endOf(turn: Fields): ReportedTurnEnd | undefined {
    if (turn.status === "completed") return { outcome: "done" };
    if (turn.status === "interrupted") return { outcome: "interrupted" };
    if (turn.status !== "failed") {
      if (typeof turn.status !== "string" || turn.status === "inProgress") return undefined;
      return { outcome: "failed", error: "Whaleshark could not tell how the Codex turn ended." };
    }
    const error = isFields(turn.error) ? turn.error : {};
    const parts = [this.#shownText(error.message), this.#shownText(error.additionalDetails)];
    const given = parts.filter((part) => part !== undefined).join("\n");
    const text = this.#sink.clean.cut(given || (this.#error ?? unknownErrorText));
    if (error.codexErrorInfo === "sandboxError")
      return { outcome: "failed", error: this.#sink.sandboxFailure?.(text) ?? text };
    const limited =
      usageLimits.has(error.codexErrorInfo) || (error.codexErrorInfo == null && this.#limited);
    return { outcome: "failed", error: text, ...(limited && { limit: { resetsAt: null } }) };
  }
}

/** V8 keeps the whole of a long string alive for as long as a piece cut from it is. */
function ownCopy<T>(value: T): T {
  return structuredClone(value);
}

function boundedId(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= maxIdLength
    ? value
    : undefined;
}

function itemKey(turn: string, item: string): string {
  return JSON.stringify([turn, item]);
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

function approvalEdit(read: ReadItem | "nothing" | undefined) {
  return read &&
    read !== "nothing" &&
    !read.unreadablePart &&
    read.content.kind === "tool" &&
    read.content.tool.kind === "edit"
    ? read.content.tool
    : null;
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

function readCollabCall(
  item: Fields,
  phase: ItemPhase,
  _model: string | null,
  subagents: CodexSubagents,
): ReadItem | undefined {
  const { tool } = item;
  const prompt = nullable(item.prompt, isString);
  const agents = nullable(item.agentsStates, isFields);
  if (typeof tool !== "string" || prompt === undefined || agents === undefined) return undefined;
  const messages: string[] = [];
  const { ids, scrub } = subagents.collaboration(item);
  for (const [id, agent] of Object.entries(agents ?? {})) {
    const message = isFields(agent) ? nullable(agent.message, isString) : undefined;
    if (message === undefined) return undefined;
    if (
      message !== null &&
      isFields(agent) &&
      agent.status === "completed" &&
      ids.has(id) &&
      !codexMarks(message)
    )
      messages.push(scrub(message));
  }
  const input = prompt === null ? null : scrub(prompt);
  return toolItem(item, phase, {
    ...otherTool(tool, input === null ? null : { prompt: input }),
    summary: input === null ? null : firstLine(input, subagents.clean),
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

function firstLine(text: string, clean: TextCleaner): string | null {
  const line = /\S[^\r\n]*/u.exec(text)?.[0];
  return line === undefined ? null : clean.cut(line.trimEnd(), maxSummaryLength);
}

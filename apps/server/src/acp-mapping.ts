import type { StopReason, ToolCallStatus } from "@agentclientprotocol/sdk";
import { maxItemBytes, maxNoticeLength, type FileChange, type Tool } from "@whaleshark/protocol";
import type { AdapterEvent, ReportedTurnEnd } from "./adapter.ts";
import { fileChange, ownString } from "./acp-diff.ts";
import type { AcpHooks, AcpToolCall } from "./acp-hooks.ts";
import { acpTexts } from "./acp-texts.ts";
import {
  cutString,
  fitContent,
  keepEnd,
  maxContentBytes,
  maxOtherStringLength,
} from "./item-size.ts";
import { quote } from "./log.ts";

export interface AcpMappingSink {
  report(event: AdapterEvent): void;
  /** Something unreadable: counted and logged by the server as a dropped event. */
  drop(reason: string): void;
  /** One line for the server's log, never holding the agent's text. */
  log(line: string): void;
}

/**
 * The most code units of the open message or thought that the mapping keeps, so that it can give
 * the whole text when the item is finished. Past it the text is let go and the item is left
 * streaming for the server to finish at the turn's end.
 */
export const maxOpenTextUnits = maxItemBytes;

/** The most tool calls the mapping holds at once in a turn. A tool call past it is dropped. */
export const maxToolCalls = 1000;

/** The most ids of finished tool calls kept in a turn, to ignore their late updates. The oldest go first. */
export const maxFinishedToolCalls = 2048;

/** The most file changes kept for one tool call. The rest are counted in `changesOmitted`. */
export const maxChangesPerToolCall = 100;

const maxIdLength = 256;

type Fields = Readonly<Record<string, unknown>>;
type Group = "agent" | "thinking";

interface OpenText {
  key: string;
  group: Group;
  messageId: string | null;
  /** Null once it passed `maxOpenTextUnits`. */
  text: string | null;
}

/** A tool call as the mapping holds it: what the hooks see, and what only the mapping needs. */
interface StoredCall {
  call: AcpToolCall;
  textCut: boolean;
  changesOmitted: number;
}

/** The fields one `tool_call` or `tool_call_update` carries, already cut. */
interface ToolFields {
  id: string;
  title?: string;
  name?: string | null;
  kind?: string | null;
  status?: ToolCallStatus;
  content?: { text: string | null; textCut: boolean; changes: FileChange[]; omitted: number };
  path?: string | null;
  input?: AcpToolCall["input"];
  output?: AcpToolCall["output"];
}

const silentTypes = new Set([
  "plan",
  "plan_update",
  "plan_removed",
  "available_commands_update",
  "current_mode_update",
  "config_option_update",
  "session_info_update",
  "usage_update",
  "compaction_update",
  "compaction_summary_chunk",
  "subagent_update",
  "session_message",
  "session_message_chunk",
  "user_message_chunk",
]);

const statuses = new Set<string>(["pending", "in_progress", "completed", "failed"]);

/**
 * Turns the `session/update` notifications of one ACP session into the adapter's events. It holds
 * the state of the running turn, runs no process and never throws.
 */
export class AcpMapping {
  readonly #hooks: Pick<AcpHooks, "name" | "tool">;
  readonly #sink: AcpMappingSink;
  #session: string | undefined;
  #turn = 0;
  #running = false;
  #late = 0;
  #open: OpenText | null = null;
  #texts = 0;
  #notices = 0;
  #tools = new Map<string, StoredCall>();
  #finished = new Set<string>();
  #capLogged = false;

  constructor(hooks: Pick<AcpHooks, "name" | "tool">, sink: AcpMappingSink) {
    this.#hooks = hooks;
    this.#sink = sink;
  }

  /** The ACP session whose updates are shown. Updates of any other session are ignored. */
  setSession(sessionId: string): void {
    this.#session = sessionId;
  }

  /** Starts the next turn. Call it just before each `session/prompt` is sent. */
  beginTurn(): void {
    this.#logLate();
    this.#turn++;
    this.#forgetTurn();
    this.#running = true;
  }

  /** Maps the params of one `session/update`. Never throws. */
  update(params: unknown): void {
    try {
      this.#update(params);
    } catch {
      this.#sink.drop("an update that could not be mapped");
    }
  }

  /** Adds a notice item to the running turn, which ends the current message. */
  notice(text: string): void {
    if (!this.#running) return;
    try {
      this.#addNotice(text);
    } catch {
      this.#sink.drop("a notice that could not be added");
    }
  }

  /**
   * Reports how the turn ended and forgets its state. The server finishes the turn's items itself,
   * so none is reported again. Does nothing when no turn runs.
   */
  endTurn(end: ReportedTurnEnd): void {
    if (!this.#running) return;
    this.#running = false;
    this.#forgetTurn();
    this.#sink.report({ type: "turn-ended", ...end });
  }

  /** Logs the count of updates that came after the last turn's end, if any. */
  close(): void {
    this.#logLate();
  }

  #logLate(): void {
    if (this.#late === 0) return;
    const count = this.#late;
    this.#late = 0;
    this.#sink.log(`${count} updates came after the turn ended and were dropped`);
  }

  #forgetTurn(): void {
    this.#open = null;
    this.#texts = 0;
    this.#notices = 0;
    this.#tools.clear();
    this.#finished.clear();
    this.#capLogged = false;
  }

  #update(params: unknown): void {
    if (!isObject(params)) return this.#sink.drop("a session update that is not an object");
    const { sessionId, update } = params;
    if (typeof sessionId !== "string") return this.#sink.drop("a session update without a session");
    if (sessionId !== this.#session) return;
    if (!this.#running) {
      this.#late++;
      return;
    }
    if (!isObject(update)) return this.#sink.drop("a session update without an update");
    const type = update.sessionUpdate;
    switch (type) {
      case "agent_message_chunk":
        return this.#chunk("agent", update);
      case "agent_thought_chunk":
        return this.#chunk("thinking", update);
      case "tool_call":
      case "tool_call_update":
        return this.#toolCall(update);
      case "notice":
        return this.#noticeUpdate(update);
      default:
        if (typeof type === "string" && silentTypes.has(type)) return;
        return this.#sink.drop("an update of an unknown type");
    }
  }

  #chunk(group: Group, update: Fields): void {
    const { content, messageId } = update;
    if (!isObject(content)) return this.#sink.drop("a chunk without content");
    if (messageId !== undefined && messageId !== null && typeof messageId !== "string") {
      return this.#sink.drop("a chunk with a message id that is not text");
    }
    const text = blockText(content);
    if (text === undefined) return this.#sink.drop("a content block that could not be read");
    if (text === "") return;
    const id = typeof messageId === "string" ? ownString(cutString(messageId, maxIdLength)) : null;
    const open = this.#open;
    if (open && open.group === group && open.messageId === id) {
      this.#sink.report({ type: "text-appended", key: open.key, text });
      if (open.text !== null) {
        open.text = open.text.length + text.length <= maxOpenTextUnits ? open.text + text : null;
      }
      return;
    }
    this.#finishText();
    const key = `${this.#turn}/text/${this.#texts++}`;
    this.#open = { key, group, messageId: id, text: text.length <= maxOpenTextUnits ? text : null };
    this.#sink.report({ type: "item-added", key, content: this.#textContent(group, text, true) });
  }

  #textContent(group: Group, text: string, streaming: boolean) {
    return group === "agent"
      ? { kind: "agent", author: this.#hooks.name, model: null, text, streaming }
      : { kind: "thinking", text, streaming };
  }

  /** Ends the open message or thought, so that the next chunk starts a new item. */
  #finishText(): void {
    const open = this.#open;
    this.#open = null;
    if (open === null || open.text === null) return;
    this.#sink.report({
      type: "item-changed",
      key: open.key,
      content: this.#textContent(open.group, open.text, false),
    });
  }

  #noticeUpdate(update: Fields): void {
    const { title, description } = update;
    if (
      typeof title !== "string" ||
      (description !== undefined && description !== null && typeof description !== "string")
    ) {
      return this.#sink.drop("a notice that does not match its schema");
    }
    this.#addNotice(
      typeof description === "string" && description !== "" ? `${title}\n${description}` : title,
    );
  }

  #addNotice(text: string): void {
    const cut = cutString(text, maxNoticeLength);
    if (cut === "") return this.#sink.drop("a notice without text");
    this.#finishText();
    this.#sink.report({
      type: "item-added",
      key: `${this.#turn}/notice/${this.#notices++}`,
      content: { kind: "notice", text: cut },
    });
  }

  #toolCall(update: Fields): void {
    const id = update.toolCallId;
    if (typeof id !== "string" || id.length === 0 || id.length > maxIdLength) {
      return this.#sink.drop("a tool call without a usable id");
    }
    if (this.#finished.has(id)) return;
    const existing = this.#tools.get(id);
    if (existing === undefined && this.#tools.size >= maxToolCalls) {
      if (!this.#capLogged) {
        this.#capLogged = true;
        this.#sink.log(
          `a turn has more than ${maxToolCalls} tool calls at once, and the rest are dropped`,
        );
      }
      return;
    }
    const fields = this.#parseTool(update, existing);
    if (fields === undefined) return;
    const stored = merge(existing, fields);
    this.#tools.set(id, stored);
    if (existing === undefined) this.#finishText();
    this.#sink.report({
      type: existing === undefined ? "item-added" : "item-changed",
      key: `${this.#turn}/tool/${id}`,
      content: this.#toolContent(stored),
    });
    if (stored.call.status === "completed" || stored.call.status === "failed") {
      this.#tools.delete(id);
      this.#remember(ownString(id));
    }
  }

  #remember(id: string): void {
    if (this.#finished.size >= maxFinishedToolCalls) {
      const [oldest] = this.#finished;
      if (oldest !== undefined) this.#finished.delete(oldest);
    }
    this.#finished.add(id);
  }

  #toolContent(stored: StoredCall) {
    let tool = genericTool(stored);
    try {
      tool = this.#hooks.tool?.(stored.call, tool) ?? tool;
    } catch {
      this.#sink.drop("a tool hook that failed");
    }
    const status = stored.call.status;
    const content = {
      kind: "tool",
      tool,
      status: status === "completed" ? "done" : status === "failed" ? "failed" : "running",
      duration: null,
    } as const;
    return fitContent(content).content;
  }

  #parseTool(update: Fields, existing: StoredCall | undefined): ToolFields | undefined {
    const { toolCallId, title, name, kind, status, content, locations, rawInput, rawOutput } =
      update;
    if (
      !isTextOrAbsent(title) ||
      !isTextOrAbsent(name) ||
      !isTextOrAbsent(kind) ||
      !(
        status === undefined ||
        status === null ||
        (typeof status === "string" && statuses.has(status))
      ) ||
      !isListOrAbsent(content) ||
      !isListOrAbsent(locations)
    ) {
      this.#sink.drop("a tool call that does not match its schema");
      return undefined;
    }
    const fields: ToolFields = { id: ownString(toolCallId as string) };
    if (typeof title === "string") fields.title = own(title);
    if (typeof name === "string") fields.name = own(name);
    if (typeof kind === "string") fields.kind = own(kind);
    if (typeof status === "string") fields.status = status as ToolCallStatus;
    if (Array.isArray(content)) {
      const effectiveKind = typeof kind === "string" ? kind : (existing?.call.kind ?? null);
      fields.content = this.#parseContent(content, effectiveKind);
    }
    if (Array.isArray(locations)) {
      const first: unknown = locations[0];
      fields.path = isObject(first) && typeof first.path === "string" ? own(first.path) : null;
    }
    if (rawInput !== undefined) fields.input = parseInput(rawInput);
    if (rawOutput !== undefined) fields.output = parseOutput(rawOutput);
    return fields;
  }

  #parseContent(
    content: readonly unknown[],
    kind: string | null,
  ): NonNullable<ToolFields["content"]> {
    const parts: string[] = [];
    const changes: FileChange[] = [];
    let omitted = 0;
    let unreadable = false;
    for (const part of content) {
      const type = isObject(part) ? part.type : undefined;
      if (type === "terminal" || type === "session") continue;
      if (isObject(part) && type === "content" && isObject(part.content)) {
        const text = blockText(part.content);
        if (text === undefined) unreadable = true;
        else parts.push(text);
      } else if (
        isObject(part) &&
        type === "diff" &&
        typeof part.path === "string" &&
        typeof part.newText === "string" &&
        (part.oldText === undefined || part.oldText === null || typeof part.oldText === "string")
      ) {
        if (changes.length < maxChangesPerToolCall) {
          changes.push(
            fileChange(part.path, part.oldText, part.newText, kind, (line) => this.#sink.log(line)),
          );
        } else {
          omitted++;
        }
      } else {
        unreadable = true;
      }
    }
    if (unreadable) this.#sink.drop("tool call content that could not be read");
    if (parts.length === 0) return { text: null, textCut: false, changes, omitted };
    const joined = parts.join("\n");
    const kept = keepEnd(joined, maxContentBytes);
    return { text: ownString(kept), textCut: kept.length < joined.length, changes, omitted };
  }
}

function isObject(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTextOrAbsent(value: unknown): boolean {
  return value === undefined || value === null || typeof value === "string";
}

function isListOrAbsent(value: unknown): boolean {
  return value === undefined || value === null || Array.isArray(value);
}

/** A copy of a string cut to the limit of a string in an item, holding no larger string alive. */
function own(text: string): string {
  return ownString(cutString(text, maxOtherStringLength));
}

/** The text a content block gives, or undefined when it is not one the mapping can read. */
function blockText(block: Fields): string | undefined {
  switch (block.type) {
    case "text":
      return typeof block.text === "string" ? block.text : undefined;
    case "image":
      return "[image]";
    case "audio":
      return "[audio]";
    case "resource_link":
      return typeof block.uri === "string" ? block.uri : undefined;
    case "resource":
      return isObject(block.resource) && typeof block.resource.uri === "string"
        ? block.resource.uri
        : undefined;
    default:
      return undefined;
  }
}

function parseInput(raw: unknown): AcpToolCall["input"] {
  const fields = isObject(raw) ? raw : {};
  const command = fields.command;
  const joined =
    typeof command === "string"
      ? command
      : Array.isArray(command) && command.every((part) => typeof part === "string")
        ? command.join(" ")
        : null;
  const query = typeof fields.query === "string" ? fields.query : fields.pattern;
  return {
    json: json(raw),
    command: joined === null ? null : own(joined),
    query: typeof query === "string" ? own(query) : null,
    url: typeof fields.url === "string" ? own(fields.url) : null,
  };
}

function parseOutput(raw: unknown): AcpToolCall["output"] {
  const fields = isObject(raw) ? raw : {};
  const code = fields.exitCode ?? fields.exit_code;
  return { json: json(raw), exitCode: Number.isSafeInteger(code) ? (code as number) : null };
}

function json(value: unknown): string | null {
  if (value === null) return null;
  const text = JSON.stringify(value);
  return text === undefined ? null : own(text);
}

function merge(existing: StoredCall | undefined, fields: ToolFields): StoredCall {
  const before = existing?.call;
  const content = fields.content;
  const call: AcpToolCall = {
    title: fields.title ?? before?.title ?? "",
    name: fields.name === undefined ? (before?.name ?? null) : fields.name,
    kind: fields.kind === undefined ? (before?.kind ?? null) : fields.kind,
    status: fields.status ?? before?.status ?? "pending",
    input: fields.input ?? before?.input ?? { json: null, command: null, query: null, url: null },
    output: fields.output ?? before?.output ?? { json: null, exitCode: null },
    text: content ? content.text : (before?.text ?? null),
    changes: content ? content.changes : (before?.changes ?? []),
    path: fields.path === undefined ? (before?.path ?? null) : fields.path,
  };
  return {
    call,
    textCut: content ? content.textCut : (existing?.textCut ?? false),
    changesOmitted: content ? content.omitted : (existing?.changesOmitted ?? 0),
  };
}

function genericTool({ call, textCut, changesOmitted }: StoredCall): Tool {
  const output = { output: call.text, outputTruncated: textCut };
  switch (call.kind) {
    case "execute":
      return {
        kind: "command",
        command: call.input.command ?? call.title,
        ...output,
        exitCode: call.output.exitCode,
      };
    case "edit":
    case "delete":
    case "move":
      return call.changes.length > 0
        ? { kind: "edit", changes: [...call.changes], changesOmitted }
        : otherTool(call, textCut);
    case "read":
      return call.path === null
        ? otherTool(call, textCut)
        : { kind: "read", path: call.path, lines: null };
    case "search":
      return {
        kind: "search",
        query: call.input.query ?? call.title,
        path: call.path,
        results: null,
        ...output,
      };
    case "fetch":
      return call.input.url === null
        ? otherTool(call, textCut)
        : { kind: "fetch", url: call.input.url, ...output };
    default:
      return otherTool(call, textCut);
  }
}

function otherTool(call: AcpToolCall, textCut: boolean): Tool {
  const named = call.name !== null && call.name !== "";
  return {
    kind: "other",
    name: named ? call.name! : call.title,
    summary: named && call.title !== "" ? call.title : null,
    input: call.input.json,
    output: call.text ?? call.output.json,
    outputTruncated: call.text !== null && textCut,
  };
}

/**
 * How a turn ended, from the answer to its `session/prompt`: the stop reason, or the agent's
 * error. A stop reason that is not one of ACP's is logged, cut to 64 characters.
 */
export function promptAnswerEnd(
  name: string,
  answer: { stopReason: unknown } | { error: { code: number; message: string } },
  log: (line: string) => void,
): ReportedTurnEnd {
  if ("error" in answer) {
    const { code, message } = answer.error;
    return {
      outcome: "failed",
      error: code === -32000 ? acpTexts.signedOutTurn(name) : cutString(message, 2000),
    };
  }
  const reason = answer.stopReason as StopReason;
  switch (reason) {
    case "end_turn":
      return { outcome: "done" };
    case "cancelled":
      return { outcome: "interrupted" };
    case "max_tokens":
      return { outcome: "failed", error: acpTexts.maxTokens(name) };
    case "max_turn_requests":
      return { outcome: "failed", error: acpTexts.maxTurnRequests(name) };
    case "refusal":
      return { outcome: "failed", error: acpTexts.refusal(name) };
    default:
      log(`the agent stopped a turn for a reason it did not name: ${quote(printable(reason), 64)}`);
      return { outcome: "failed", error: acpTexts.unknownStopReason(name) };
  }
}

function printable(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || value === null)
    return String(value);
  return typeof value;
}
